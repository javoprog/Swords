import { Quaternion, Vector3 } from 'three';
import { quatFromYX } from '../ik/TwoBoneIK.js';
import { clamp, lerp } from '../math/util.js';
import { JOINT } from '../physics/Ragdoll.js';
import { integrateQuaternion, rotationError } from '../physics/SwordBody.js';
import { Action } from '../warrior/CombatController.js';
import { barrelEdgeScale, verticalFov } from '../render/opticsMath.js';

/**
 * Vertical FOV to render with. Barrel distortion keeps the corners and squeezes the
 * midlines, so the render is widened until the requested horizontal FOV holds exactly
 * across the horizontal midline of the final, distorted image.
 */
export function renderFov(settings, aspect) {
  const hfov = settings ? settings.fov : 100;
  const k1 = settings ? settings.distortion : 0;
  const scale = barrelEdgeScale(aspect, k1, k1 * 0.45);
  const h = 2 * Math.atan(Math.tan(((hfov * Math.PI) / 180) / 2) / scale);
  return verticalFov((h * 180) / Math.PI, aspect);
}

export const FIRST_PERSON = Object.freeze({
  /**
   * Head mount, head-local: on the eye / visor line, a few centimetres in front of the
   * visor so the helm itself can never reach the near plane.
   */
  mount: new Vector3(0, 0.112, -0.14),
  /** Same mount relative to the ragdoll's head-centre particle. */
  ragdollMount: new Vector3(0, 0.002, -0.14),
  /**
   * The eyes rest on the opponent's chest rather than the face (as a fencer's do), which
   * tilts the lens down enough to keep your own hands, cross and blade in the frame.
   */
  pitchBias: -0.36,
  twistShare: [0.12, 0.35], // share of trunk twist (calm → agitated) that swings the lens
  posFreq: [14, 6.5], // Hz from shake 0 → 1: stiff mount → physical mount
  posDamp: 0.7,
  rotFreq: [12, 6],
  rotDamp: 0.66,
  calmRoll: 0.35, // share of the trunk's roll that leaks through a calm neck
  calmPitch: 0.15,
  rawPitch: 0.5,
  maxStep: 1 / 240,
  near: 0.03,
  maxFeedforward: 8, // m/s and rad/s
  /** Lying on the ground, the lens stays this far above it… */
  groundClearance: 0.16,
  /** …and a face-down head looks at most this far (sine) below the horizon, not into the dirt. */
  downedGaze: -0.34,
});

const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(0, 0, -1);
const X = new Vector3(1, 0, 0);

const _tPos = new Vector3();
const _tQuat = new Quaternion();
const _qHead = new Quaternion();
const _qChest = new Quaternion();
const _q = new Quaternion();
const _f = new Vector3();
const _u = new Vector3();
const _upP = new Vector3();
const _uP = new Vector3();
const _tmp = new Vector3();
const _err = new Vector3();
const _right = new Vector3();
const _noise = new Quaternion();
const _euler = new Vector3();

/**
 * First-person camera mounted in the head (eye / visor line). The mount drives the lens
 * through two springs (position and rotation) with target feed-forward, so steady motion
 * is followed without lag while impulses — footfalls, clashes, blows — ring through it
 * physically.
 *
 * The neck stabilises the view: calm, only part of the trunk's roll and pitch reaches the
 * lens (the horizon tilts with a lean but mostly stays level); under heavy momentum or
 * impact the stabilisation breaks down into the trunk's raw tilt. When the fighter goes
 * down, the lens rides the ragdoll's head.
 *
 * Presentation only: it reads the interpolated pose and never touches the simulation.
 */
export class FirstPersonRig {
  constructor(camera, settings, { ground = () => 0 } = {}) {
    this.camera = camera;
    this.settings = settings;
    this.ground = ground;
    this.position = new Vector3();
    this.velocity = new Vector3();
    this.quaternion = new Quaternion();
    this.angularVelocity = new Vector3();
    this._prevTarget = new Vector3();
    this._prevTargetQuat = new Quaternion();
    this._targetVel = new Vector3();
    this._targetAngVel = new Vector3();
    this.trauma = 0;
    this.agitation = 0;
    this.time = 0;
    this.initialised = false;
    this.horizonRoll = 0; // last applied roll (for tests / telemetry)
  }

  get shakeScale() {
    return this.settings ? this.settings.shake : 1;
  }

  reset() {
    this.initialised = false;
    this.velocity.set(0, 0, 0);
    this.angularVelocity.set(0, 0, 0);
    this.trauma = 0;
    this.agitation = 0;
  }

  /**
   * Inject an impulse. rotation: camera-local angular velocity (rad/s; x pitch up,
   * y yaw left, z roll counter-clockwise); translation: world velocity (m/s); trauma 0..1.
   */
  kick({ rotation, translation, trauma = 0 } = {}) {
    const k = this.shakeScale;
    if (rotation) this.angularVelocity.add(_tmp.copy(rotation).multiplyScalar(k).applyQuaternion(this.quaternion));
    if (translation) this.velocity.addScaledVector(translation, k);
    this.trauma = Math.min(1, this.trauma + trauma * Math.min(1.2, k));
  }

  /** A foot lands: the mount drops a little and rolls toward that foot. */
  footfall(foot, speed) {
    const s = 0.4 + Math.min(2, speed) * 0.6;
    this.kick({
      rotation: _euler.set(-0.12 * s, 0, (foot === 0 ? 1 : -1) * 0.22 * s),
      translation: _tmp.set(0, -0.11 * s, 0).clone(),
    });
  }

  /** Target pose of the lens from the warrior's (interpolated) body. */
  computeTarget(warrior, outPos, outQuat) {
    const s = clamp(this.shakeScale, 0, 1);
    if (warrior.down) {
      // The head goes wherever the falling body takes it.
      const p = warrior._viewJoints;
      _u.subVectors(p[JOINT.HEAD], p[JOINT.CHEST]);
      _right.subVectors(p[JOINT.SHOULDER_R], p[JOINT.SHOULDER_L]);
      quatFromYX(_u, _right, outQuat);
      outPos.copy(FIRST_PERSON.ragdollMount).applyQuaternion(outQuat).add(p[JOINT.HEAD]);
      // Face down in the grass the eyes would see nothing but dirt: lift the gaze to just
      // below the horizon (about the lens's own horizontal axis) and keep it above the slope.
      _f.copy(FORWARD).applyQuaternion(outQuat);
      if (_f.y < FIRST_PERSON.downedGaze) {
        _tmp.crossVectors(_f, UP);
        if (_tmp.lengthSq() < 1e-6) _tmp.copy(X).applyQuaternion(outQuat);
        _tmp.normalize();
        _q.setFromAxisAngle(_tmp, Math.asin(FIRST_PERSON.downedGaze) - Math.asin(clamp(_f.y, -1, 1)));
        outQuat.premultiply(_q);
      }
      outPos.y = Math.max(outPos.y, this.ground(outPos.x, outPos.z) + FIRST_PERSON.groundClearance);
      this.horizonRoll = 0;
      return;
    }
    const rig = warrior.rig;
    rig.head.updateWorldMatrix(true, false);
    outPos.copy(FIRST_PERSON.mount).applyMatrix4(rig.head.matrixWorld);
    rig.head.getWorldQuaternion(_qHead);
    rig.chest.getWorldQuaternion(_qChest);

    // Trunk roll about the line of sight, and trunk pitch.
    _f.copy(FORWARD).applyQuaternion(_qHead);
    _u.copy(UP).applyQuaternion(_qChest);
    _upP.copy(UP).addScaledVector(_f, -UP.dot(_f));
    _uP.copy(_u).addScaledVector(_f, -_u.dot(_f));
    const roll = Math.atan2(_f.dot(_tmp.crossVectors(_upP, _uP)), _upP.dot(_uP));
    const chestFwdY = _tmp.copy(FORWARD).applyQuaternion(_qChest).y;
    const pitchDev = Math.asin(clamp(chestFwdY, -1, 1));

    const a = this.agitation;
    const coupling = Math.min(1, s * 1.2);
    const rollShare = lerp(FIRST_PERSON.calmRoll, 1, a) * coupling;
    const pitchShare = lerp(FIRST_PERSON.calmPitch, FIRST_PERSON.rawPitch, a) * coupling;
    const twistShare = lerp(FIRST_PERSON.twistShare[0], FIRST_PERSON.twistShare[1], a) * coupling;
    // The trunk's twist about the vertical swings the lens with each cut.
    _q.setFromAxisAngle(UP, warrior.view.twist * twistShare);
    outQuat.copy(_q).multiply(_qHead);
    _q.setFromAxisAngle(X, FIRST_PERSON.pitchBias + pitchDev * pitchShare);
    outQuat.multiply(_q);
    _q.setFromAxisAngle(_f, roll * rollShare);
    outQuat.premultiply(_q);
    this.horizonRoll = roll * rollShare;
  }

  /** How shaken the body is (0 calm … 1 violent): drives how much raw tilt gets through. */
  _agitate(dt, warrior) {
    const P = warrior.posture;
    let target = this.trauma * 1.4;
    if (warrior.down) target = 1;
    else {
      target += Math.abs(P.twist.velocity) * 0.12 + (Math.abs(P.leanSide.velocity) + Math.abs(P.leanFwd.velocity)) * 0.25;
      if (warrior.controller.action === Action.STAGGER) target += 0.6;
    }
    target = clamp(target, 0, 1);
    const rate = target > this.agitation ? 14 : 2.2;
    this.agitation += (target - this.agitation) * (1 - Math.exp(-rate * dt));
  }

  update(dt, warrior, aspect) {
    this.time += dt;
    this._agitate(dt, warrior);
    this.computeTarget(warrior, _tPos, _tQuat);

    if (!this.initialised) {
      this.position.copy(_tPos);
      this.quaternion.copy(_tQuat);
      this._prevTarget.copy(_tPos);
      this._prevTargetQuat.copy(_tQuat);
      this._targetVel.set(0, 0, 0);
      this._targetAngVel.set(0, 0, 0);
      this.velocity.set(0, 0, 0);
      this.angularVelocity.set(0, 0, 0);
      this.initialised = true;
    } else if (dt > 0) {
      // Feed-forward: follow steady motion without lag; the springs answer only to jolts.
      this._targetVel.subVectors(_tPos, this._prevTarget).multiplyScalar(1 / dt);
      if (this._targetVel.length() > FIRST_PERSON.maxFeedforward) this._targetVel.setLength(FIRST_PERSON.maxFeedforward);
      rotationError(this._prevTargetQuat, _tQuat, this._targetAngVel).multiplyScalar(1 / dt);
      if (this._targetAngVel.length() > FIRST_PERSON.maxFeedforward) this._targetAngVel.setLength(FIRST_PERSON.maxFeedforward);
      this._prevTarget.copy(_tPos);
      this._prevTargetQuat.copy(_tQuat);
      this.step(dt, _tPos, _tQuat);
    }

    this.trauma = Math.max(0, this.trauma - dt * 1.4);
    this._apply(warrior, aspect);
  }

  /** Integrate both springs toward a target (sub-stepped: stable for any frame time). */
  step(dt, targetPos, targetQuat) {
    const s = clamp(this.shakeScale, 0, 1);
    const wp = 2 * Math.PI * lerp(FIRST_PERSON.posFreq[0], FIRST_PERSON.posFreq[1], s);
    const wr = 2 * Math.PI * lerp(FIRST_PERSON.rotFreq[0], FIRST_PERSON.rotFreq[1], s);
    const n = Math.min(256, Math.max(1, Math.ceil(dt / FIRST_PERSON.maxStep)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      // Position: a = ω²(x* − x) + 2ζω(v* − v)
      _tmp.subVectors(targetPos, this.position).multiplyScalar(wp * wp);
      _err.subVectors(this._targetVel, this.velocity).multiplyScalar(2 * FIRST_PERSON.posDamp * wp);
      this.velocity.addScaledVector(_tmp.add(_err), h);
      this.position.addScaledVector(this.velocity, h);
      // Rotation: α = ω² e + 2ζω(ω* − ω)
      rotationError(this.quaternion, targetQuat, _err).multiplyScalar(wr * wr);
      _tmp.subVectors(this._targetAngVel, this.angularVelocity).multiplyScalar(2 * FIRST_PERSON.rotDamp * wr);
      this.angularVelocity.addScaledVector(_err.add(_tmp), h);
      integrateQuaternion(this.quaternion, this.angularVelocity, h);
    }
  }

  /** Write the lens: spring pose + trauma shake + breathing sway, FOV, near plane. */
  _apply(warrior, aspect) {
    const cam = this.camera;
    const k = this.shakeScale;
    const tr = this.trauma * this.trauma * k;
    const t = this.time;
    const fatigue = warrior ? 1 - warrior.vitals.stamina / 100 : 0;
    const sway = (0.0025 + fatigue * 0.01) * k;
    const breath = t * (1.7 + fatigue * 1.6);
    const pitch = 0.035 * tr * (Math.sin(t * 41.3) + 0.5 * Math.sin(t * 77.1)) + Math.sin(breath) * sway;
    const yaw = 0.03 * tr * (Math.sin(t * 37.7 + 1.3) + 0.5 * Math.sin(t * 69.4));
    const roll = 0.045 * tr * Math.sin(t * 29.9 + 2.1) + Math.sin(breath * 0.5 + 0.7) * sway * 0.5;
    _noise.setFromAxisAngle(_tmp.set(pitch, yaw, roll).normalize(), Math.hypot(pitch, yaw, roll));
    cam.quaternion.copy(this.quaternion).multiply(_noise);
    cam.position.copy(this.position);
    cam.position.x += 0.012 * tr * Math.sin(t * 33.1);
    cam.position.y += 0.01 * tr * Math.sin(t * 47.9 + 0.4);
    // The springs may overshoot a landing: the lens itself never dips into the hillside.
    cam.position.y = Math.max(cam.position.y, this.ground(cam.position.x, cam.position.z) + FIRST_PERSON.groundClearance * 0.6);

    const fov = renderFov(this.settings, aspect);
    if (Math.abs(cam.fov - fov) > 1e-3 || cam.near !== FIRST_PERSON.near) {
      cam.fov = fov;
      cam.near = FIRST_PERSON.near;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }
}
