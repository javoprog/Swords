import { Quaternion, Vector3 } from 'three';
import { JointSpring, Spring } from '../math/springs.js';
import { clamp, wrapAngle } from '../math/util.js';
import { SwordBody } from '../physics/SwordBody.js';
import { Action, CombatController } from './CombatController.js';
import { Footwork } from './Footwork.js';
import { Longsword, SWORD_PHYSICS, SWORD_POINTS } from './Longsword.js';
import { PoseState } from './PoseState.js';
import { ARM_REACH, WarriorRig } from './WarriorRig.js';

const UP = new Vector3(0, 1, 0);
const HAND_REACH = ARM_REACH * 0.985 + 0.03; // includes a little shoulder protraction
const MIN_HANDS_AHEAD = 0.14; // grip centre must stay this far in front of the shoulder line
const GROUND_CLEARANCE = 0.025;
const GROUND_POINTS = [SWORD_POINTS.tip, SWORD_POINTS.pommel, SWORD_POINTS.guardLeft, SWORD_POINTS.guardRight];

const LOCOMOTION = Object.freeze({
  forward: 1.7,
  back: 1.25,
  strafe: 1.35,
  accel: 7.0, // m/s²
});

const _desired = new Vector3();
const _dv = new Vector3();
const _accel = new Vector3();
const _prevVel = new Vector3();
const _targetPos = new Vector3();
const _targetQuat = new Quaternion();
const _shoulderL = new Vector3();
const _shoulderR = new Vector3();
const _grip = new Vector3();
const _delta = new Vector3();
const _fwd = new Vector3();
const _tipVel = new Vector3();

/**
 * One fighter: rig + sword body + combat controller + footwork + spring-damped posture.
 *
 * tick(dt, intent) advances the simulation at the fixed rate; present(alpha) poses the
 * visible model by interpolating the last two simulation states.
 */
export class Warrior {
  constructor({ name = 'Warrior', accent = 0x8e2a22, position = new Vector3(), yaw = 0 } = {}) {
    this.name = name;
    this.rig = new WarriorRig({ accent, name });
    this.sword = new Longsword();
    this.body = new SwordBody(SWORD_PHYSICS);
    this.controller = new CombatController();
    this.footwork = new Footwork();

    this.prev = new PoseState();
    this.curr = new PoseState();
    this.view = new PoseState();

    this.velocity = new Vector3();
    this.anchor = new Vector3(); // shoulder-centre, world space
    this.yaw = new Spring(yaw, 1.6, 1.0);
    this.posture = {
      crouch: new JointSpring({ frequency: 3.2, damping: 1.0, min: 0, max: 1 }),
      leanSide: new JointSpring({ frequency: 3.0, damping: 0.75, min: -0.6, max: 0.6 }),
      leanFwd: new JointSpring({ frequency: 3.4, damping: 0.8, min: -0.45, max: 0.9 }),
      twist: new JointSpring({ frequency: 3.8, damping: 0.7, min: -1.1, max: 1.1 }),
      shiftFwd: new JointSpring({ frequency: 3.0, damping: 0.9, min: -0.12, max: 0.22 }),
      headYaw: new JointSpring({ frequency: 3.0, damping: 0.9, min: -1.3, max: 1.3 }),
      headPitch: new JointSpring({ frequency: 3.0, damping: 0.9, min: -0.7, max: 0.6 }),
    };

    this.opponent = null;
    this.arenaRadius = 8.2;
    this.tipSpeed = 0;
    this.peakTipSpeed = 0;
    this.spawn(position, yaw);
  }

  addTo(scene) {
    scene.add(this.rig.root, this.sword.object);
  }

  spawn(position, yaw) {
    const p = this.curr;
    p.rootPos.set(position.x, 0, position.z);
    p.yaw = yaw;
    this.yaw.reset(yaw);
    this.velocity.set(0, 0, 0);
    for (const s of Object.values(this.posture)) s.reset(0);
    this.posture.crouch.reset(0.12);
    this.posture.leanFwd.reset(0.12);
    this.posture.twist.reset(-0.12);
    this.controller.reset();
    this._writePosture(p, 0);
    this.footwork.reset(p.rootPos, yaw, p.crouch);
    this.footwork.writeTo(p);

    this.rig.applyTorso(p);
    this.rig.getAnchor(this.anchor);
    this.controller.computeWorldTarget(this.anchor, yaw, _targetPos, _targetQuat);
    this.body.teleport(_targetPos, _targetQuat);
    this.controller.observe(this.anchor, yaw, this.body.position, this.body.quaternion);
    p.swordPos.copy(this.body.position);
    p.swordQuat.copy(this.body.quaternion);
    this.prev.copy(p);
    this.view.copy(p);
    this.tipSpeed = 0;
    this.peakTipSpeed = 0;
  }

  tick(dt, intent, time) {
    const p = this.curr;
    this.prev.copy(p);
    const ctl = this.controller;
    ctl.update(dt, intent);

    // ---- Footwork: acceleration-limited, slower while crouched or mid-attack ------------
    const busy = ctl.action === Action.CHAMBER || ctl.action === Action.STRIKE || ctl.action === Action.THRUST;
    const speedScale = (1 - 0.45 * this.posture.crouch.value) * (busy ? 0.6 : 1);
    const fwdSpeed = intent.move.y >= 0 ? LOCOMOTION.forward : LOCOMOTION.back;
    _desired
      .set(intent.move.x * LOCOMOTION.strafe, 0, -intent.move.y * fwdSpeed)
      .multiplyScalar(speedScale)
      .applyAxisAngle(UP, p.yaw);
    _prevVel.copy(this.velocity);
    _dv.subVectors(_desired, this.velocity);
    const maxDv = LOCOMOTION.accel * dt;
    if (_dv.length() > maxDv) _dv.setLength(maxDv);
    this.velocity.add(_dv);
    p.rootPos.addScaledVector(this.velocity, dt);

    const r = Math.hypot(p.rootPos.x, p.rootPos.z);
    if (r > this.arenaRadius) {
      const k = this.arenaRadius / r;
      p.rootPos.x *= k;
      p.rootPos.z *= k;
      const nx = p.rootPos.x / this.arenaRadius;
      const nz = p.rootPos.z / this.arenaRadius;
      const vn = this.velocity.x * nx + this.velocity.z * nz;
      if (vn > 0) {
        this.velocity.x -= vn * nx;
        this.velocity.z -= vn * nz;
      }
    }

    // ---- Facing: always square up to the opponent, through a spring --------------------
    if (this.opponent) {
      const o = this.opponent.curr.rootPos;
      const dx = o.x - p.rootPos.x;
      const dz = o.z - p.rootPos.z;
      if (dx * dx + dz * dz > 1e-6) {
        const desiredYaw = Math.atan2(-dx, -dz);
        this.yaw.target = this.yaw.value + wrapAngle(desiredYaw - this.yaw.value);
      }
    }
    p.yaw = this.yaw.step(dt);

    // ---- Posture: every degree of freedom is a spring-damped joint ---------------------
    _accel.subVectors(this.velocity, _prevVel).multiplyScalar(1 / dt);
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    const accSide = _accel.x * c - _accel.z * s;
    const accFwd = -(_accel.x * s + _accel.z * c);

    const P = this.posture;
    P.crouch.target = intent.crouch;
    P.leanSide.target = intent.lean.x * 0.42 + clamp(accSide * 0.02, -0.12, 0.12);
    P.leanFwd.target =
      ctl.target.leanFwd + intent.lean.y * 0.45 + P.crouch.value * 0.2 + clamp(accFwd * 0.025, -0.12, 0.12);
    P.twist.target = ctl.target.twist;
    P.shiftFwd.target = ctl.target.shiftFwd + intent.lean.y * 0.05;
    this._aimHead(p);
    for (const spring of Object.values(P)) spring.step(dt);
    this._writePosture(p, time);

    // ---- Feet ------------------------------------------------------------------------
    this.footwork.update(dt, p.rootPos, p.yaw, this.velocity, p.crouch);
    this.footwork.writeTo(p);

    // ---- Sword: torso FK → shoulder anchor → target → muscles → constraints -----------
    this.rig.applyTorso(p);
    this.rig.getAnchor(this.anchor);
    this.rig.getShoulder(0, _shoulderL);
    this.rig.getShoulder(1, _shoulderR);

    ctl.computeWorldTarget(this.anchor, p.yaw, _targetPos, _targetQuat);
    const body = this.body;
    body.setTarget(_targetPos, _targetQuat, dt);
    body.setGainsTarget(ctl.gains);
    body.step(dt);
    this._constrainSword(p.yaw);
    ctl.observe(this.anchor, p.yaw, body.position, body.quaternion);

    p.swordPos.copy(body.position);
    p.swordQuat.copy(body.quaternion);

    body.pointVelocity(SWORD_POINTS.tip, _tipVel);
    this.tipSpeed = _tipVel.length();
    this.peakTipSpeed = Math.max(this.tipSpeed, this.peakTipSpeed - dt * 6);
  }

  present(alpha) {
    this.view.interpolate(this.prev, this.curr, alpha);
    this.rig.applyFullPose(this.view);
    this.sword.object.position.copy(this.view.swordPos);
    this.sword.object.quaternion.copy(this.view.swordQuat);
  }

  _writePosture(p, time) {
    const P = this.posture;
    p.crouch = P.crouch.value;
    p.leanSide = P.leanSide.value;
    p.leanFwd = P.leanFwd.value;
    p.twist = P.twist.value;
    p.shiftFwd = P.shiftFwd.value;
    p.headYaw = P.headYaw.value;
    p.headPitch = P.headPitch.value;
    // Breathing deepens with effort.
    p.breath = Math.sin(time * 1.7) * (0.012 + this.body.effort * 0.01);
  }

  /** Eyes on the opponent's head. */
  _aimHead(p) {
    if (!this.opponent) return;
    const o = this.opponent.anchor;
    const dx = o.x - this.anchor.x;
    const dz = o.z - this.anchor.z;
    const dy = o.y - this.anchor.y;
    const yawTo = Math.atan2(-dx, -dz);
    this.posture.headYaw.target = wrapAngle(yawTo - p.yaw);
    this.posture.headPitch.target = Math.atan2(dy, Math.hypot(dx, dz)) - p.leanFwd * 0.2;
  }

  /**
   * Position-based constraints that keep the simulated sword physically plausible:
   * both grips within arm's reach of their shoulders, hands in front of the chest,
   * and no part of the sword under the ground.
   */
  _constrainSword(yaw) {
    const body = this.body;
    _fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    for (let iter = 0; iter < 3; iter++) {
      this._reach(SWORD_POINTS.rightGrip, _shoulderR);
      this._reach(SWORD_POINTS.leftGrip, _shoulderL);

      const ahead = _delta.subVectors(body.position, this.anchor).dot(_fwd);
      if (ahead < MIN_HANDS_AHEAD) body.applyCorrection(_delta.copy(_fwd).multiplyScalar(MIN_HANDS_AHEAD - ahead));

      for (const point of GROUND_POINTS) {
        body.pointWorld(point, _grip);
        if (_grip.y < GROUND_CLEARANCE) body.applyCorrection(_delta.set(0, GROUND_CLEARANCE - _grip.y, 0));
      }
    }
  }

  _reach(gripLocal, shoulder) {
    this.body.pointWorld(gripLocal, _grip);
    _delta.subVectors(_grip, shoulder);
    const len = _delta.length();
    if (len > HAND_REACH) this.body.applyCorrection(_delta.multiplyScalar((HAND_REACH - len) / len));
  }
}
