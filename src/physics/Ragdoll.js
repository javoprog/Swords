import { Quaternion, Vector3 } from 'three';
import { quatFromYX, quatFromYZ, setWorldQuaternion } from '../ik/TwoBoneIK.js';
import { BODY } from '../warrior/WarriorRig.js';
import { SWORD_POINTS } from '../warrior/Longsword.js';

/** Skeleton joints sampled every tick and used as ragdoll particles. */
export const JOINT = Object.freeze({
  PELVIS: 0,
  CHEST: 1, // shoulder centre
  HEAD: 2,
  SHOULDER_L: 3,
  SHOULDER_R: 4,
  ELBOW_L: 5,
  ELBOW_R: 6,
  WRIST_L: 7,
  WRIST_R: 8,
  HIP_L: 9,
  HIP_R: 10,
  KNEE_L: 11,
  KNEE_R: 12,
  ANKLE_L: 13,
  ANKLE_R: 14,
});
export const JOINT_COUNT = 15;

const J = JOINT;
// Collision radius of each particle against the ground.
const RADIUS = [0.13, 0.14, 0.12, 0.08, 0.08, 0.055, 0.055, 0.05, 0.05, 0.09, 0.09, 0.065, 0.065, 0.06, 0.06];
// Inverse masses: the trunk is heavy, the extremities light.
const INV_MASS = [0.4, 0.4, 1, 0.8, 0.8, 1.2, 1.2, 1.5, 1.5, 0.7, 0.7, 1, 1, 1.3, 1.3];

/** Distance constraints [a, b, stiffness]. Cross-braces keep the trunk rigid. */
const STICKS = [
  [J.PELVIS, J.CHEST, 1],
  [J.PELVIS, J.HIP_L, 1],
  [J.PELVIS, J.HIP_R, 1],
  [J.HIP_L, J.HIP_R, 1],
  [J.CHEST, J.SHOULDER_L, 1],
  [J.CHEST, J.SHOULDER_R, 1],
  [J.SHOULDER_L, J.SHOULDER_R, 1],
  [J.SHOULDER_L, J.HIP_L, 1],
  [J.SHOULDER_R, J.HIP_R, 1],
  [J.SHOULDER_L, J.HIP_R, 1],
  [J.SHOULDER_R, J.HIP_L, 1],
  [J.CHEST, J.HEAD, 1],
  [J.HEAD, J.SHOULDER_L, 0.35],
  [J.HEAD, J.SHOULDER_R, 0.35],
  [J.SHOULDER_L, J.ELBOW_L, 1],
  [J.ELBOW_L, J.WRIST_L, 1],
  [J.SHOULDER_R, J.ELBOW_R, 1],
  [J.ELBOW_R, J.WRIST_R, 1],
  [J.HIP_L, J.KNEE_L, 1],
  [J.KNEE_L, J.ANKLE_L, 1],
  [J.HIP_R, J.KNEE_R, 1],
  [J.KNEE_R, J.ANKLE_R, 1],
];

/** Minimum distances [a, b, min]: limbs may fold, but not through themselves. */
const MIN_DIST = [
  [J.HIP_L, J.ANKLE_L, 0.36],
  [J.HIP_R, J.ANKLE_R, 0.36],
  [J.SHOULDER_L, J.WRIST_L, 0.16],
  [J.SHOULDER_R, J.WRIST_R, 0.16],
  [J.PELVIS, J.KNEE_L, 0.22],
  [J.PELVIS, J.KNEE_R, 0.22],
];

const GRAVITY = -9.81;
const ITERATIONS = 10;

const _v = new Vector3();
const _d = new Vector3();
const _fwd = new Vector3();
const _right = new Vector3();
const _up = new Vector3();
const _mid = new Vector3();
const _axis = new Vector3();
const _x = new Vector3();

export function createJoints() {
  return Array.from({ length: JOINT_COUNT }, () => new Vector3());
}

/** Read joint positions from a posed rig whose world matrices are up to date. */
export function sampleJoints(rig, out) {
  out[J.PELVIS].setFromMatrixPosition(rig.pelvis.matrixWorld);
  out[J.CHEST].set(0, BODY.shoulderY, 0).applyMatrix4(rig.chest.matrixWorld);
  out[J.HEAD].set(0, 0.11, 0).applyMatrix4(rig.head.matrixWorld);
  out[J.SHOULDER_L].setFromMatrixPosition(rig.arms[0].upper.matrixWorld);
  out[J.SHOULDER_R].setFromMatrixPosition(rig.arms[1].upper.matrixWorld);
  out[J.ELBOW_L].setFromMatrixPosition(rig.arms[0].fore.matrixWorld);
  out[J.ELBOW_R].setFromMatrixPosition(rig.arms[1].fore.matrixWorld);
  out[J.WRIST_L].setFromMatrixPosition(rig.arms[0].hand.matrixWorld);
  out[J.WRIST_R].setFromMatrixPosition(rig.arms[1].hand.matrixWorld);
  out[J.HIP_L].setFromMatrixPosition(rig.legs[0].thigh.matrixWorld);
  out[J.HIP_R].setFromMatrixPosition(rig.legs[1].thigh.matrixWorld);
  out[J.KNEE_L].setFromMatrixPosition(rig.legs[0].shin.matrixWorld);
  out[J.KNEE_R].setFromMatrixPosition(rig.legs[1].shin.matrixWorld);
  out[J.ANKLE_L].setFromMatrixPosition(rig.legs[0].foot.matrixWorld);
  out[J.ANKLE_R].setFromMatrixPosition(rig.legs[1].foot.matrixWorld);
  return out;
}

/** Trunk frame from particles: forward (out of the chest), right, up. */
export function trunkFrame(p, fwd, right, up) {
  right.subVectors(p[J.HIP_R], p[J.HIP_L]).add(_d.subVectors(p[J.SHOULDER_R], p[J.SHOULDER_L])).normalize();
  up.subVectors(p[J.CHEST], p[J.PELVIS]).normalize();
  fwd.crossVectors(up, right).normalize();
}

/**
 * Verlet particle ragdoll for collapses: 15 joint particles with rigid distance
 * constraints (cross-braced trunk), soft neck, fold limits, knees that only bend forward,
 * ground contact with friction, and the dropped sword as a two-particle stick. It starts
 * from the fighter's exact pose and velocity at the moment of the blow, plus the blow.
 */
export class Ragdoll {
  constructor() {
    this.pos = createJoints();
    this.prev = createJoints();
    this.last = createJoints(); // previous tick, for render interpolation
    this.rest = new Float32Array(STICKS.length);
    this.sword = {
      pos: [new Vector3(), new Vector3()], // grip centre, tip
      prev: [new Vector3(), new Vector3()],
      last: [new Vector3(), new Vector3()],
      length: SWORD_POINTS.tip.y,
      xAxis: new Vector3(1, 0, 0),
      quat: new Quaternion(),
      lastQuat: new Quaternion(),
    };
    this.time = 0;
    this.impacts = []; // ground impacts this tick: { point, speed }
    this.arenaRadius = 9.1;
  }

  /**
   * jointsNow / jointsBefore: joint positions this tick and last tick (gives velocity).
   * blow: { point, direction, speed } — the hit that dropped the fighter.
   */
  start(jointsNow, jointsBefore, blow, swordBody) {
    for (let i = 0; i < JOINT_COUNT; i++) {
      this.pos[i].copy(jointsNow[i]);
      this.prev[i].copy(jointsBefore[i]);
      this.last[i].copy(jointsNow[i]);
    }
    STICKS.forEach(([a, b], k) => {
      this.rest[k] = this.pos[a].distanceTo(this.pos[b]);
    });

    // The legs give way: hips drop and knees buckle forward.
    trunkFrame(this.pos, _fwd, _right, _up);
    const dt = 1 / 120;
    this.prev[J.PELVIS].y += 0.7 * dt;
    this.prev[J.CHEST].y += 0.4 * dt;
    for (const k of [J.KNEE_L, J.KNEE_R]) this.prev[k].addScaledVector(_fwd, -0.9 * dt);

    // The blow itself, strongest where it landed.
    if (blow) {
      const push = Math.min(3.2, Math.max(0.8, blow.speed * 0.16));
      for (let i = 0; i < JOINT_COUNT; i++) {
        const d2 = this.pos[i].distanceToSquared(blow.point);
        const w = Math.exp(-d2 / 0.09) + 0.2;
        this.prev[i].addScaledVector(blow.direction, -push * w * dt);
      }
    }

    // The sword leaves the hands with the velocity it had.
    const s = this.sword;
    swordBody.pointWorld(new Vector3(0, 0, 0), s.pos[0]);
    swordBody.pointWorld(SWORD_POINTS.tip, s.pos[1]);
    for (let i = 0; i < 2; i++) {
      swordBody.pointVelocity(i === 0 ? new Vector3() : SWORD_POINTS.tip, _v);
      s.prev[i].copy(s.pos[i]).addScaledVector(_v, -dt);
      s.last[i].copy(s.pos[i]);
    }
    s.xAxis.set(1, 0, 0).applyQuaternion(swordBody.quaternion);
    s.quat.copy(swordBody.quaternion);
    s.lastQuat.copy(swordBody.quaternion);
    this.time = 0;
  }

  /** Freeze in place (hitstop): render shows the current state without interpolation. */
  freeze() {
    for (let i = 0; i < JOINT_COUNT; i++) this.last[i].copy(this.pos[i]);
    this.sword.last[0].copy(this.sword.pos[0]);
    this.sword.last[1].copy(this.sword.pos[1]);
    this.sword.lastQuat.copy(this.sword.quat);
  }

  step(dt) {
    this.time += dt;
    this.impacts.length = 0;
    const damping = this.time < 1.6 ? 0.996 : 0.95; // settle once down
    const g = GRAVITY * dt * dt;

    for (let i = 0; i < JOINT_COUNT; i++) {
      const p = this.pos[i];
      const q = this.prev[i];
      this.last[i].copy(p);
      _v.subVectors(p, q).multiplyScalar(damping);
      q.copy(p);
      p.add(_v);
      p.y += g;
    }
    this._integrateSword(dt, damping, g);

    for (let it = 0; it < ITERATIONS; it++) {
      this._solveSticks();
      this._solveLimits();
      this._solveGround(it === ITERATIONS - 1);
    }
    this._solveSword();
  }

  _solveSticks() {
    const p = this.pos;
    STICKS.forEach(([a, b, stiffness], k) => {
      _d.subVectors(p[b], p[a]);
      const len = _d.length();
      if (len < 1e-9) return;
      const wa = INV_MASS[a];
      const wb = INV_MASS[b];
      const diff = ((len - this.rest[k]) / (len * (wa + wb))) * stiffness;
      p[a].addScaledVector(_d, diff * wa);
      p[b].addScaledVector(_d, -diff * wb);
    });
  }

  _solveLimits() {
    const p = this.pos;
    for (const [a, b, min] of MIN_DIST) {
      _d.subVectors(p[b], p[a]);
      const len = _d.length();
      if (len >= min || len < 1e-9) continue;
      const wa = INV_MASS[a];
      const wb = INV_MASS[b];
      const diff = (len - min) / (len * (wa + wb));
      p[a].addScaledVector(_d, diff * wa);
      p[b].addScaledVector(_d, -diff * wb);
    }
    // Knees only bend forward.
    trunkFrame(p, _fwd, _right, _up);
    for (const [hip, knee, ankle] of [
      [J.HIP_L, J.KNEE_L, J.ANKLE_L],
      [J.HIP_R, J.KNEE_R, J.ANKLE_R],
    ]) {
      _mid.addVectors(p[hip], p[ankle]).multiplyScalar(0.5);
      const ahead = _d.subVectors(p[knee], _mid).dot(_fwd);
      if (ahead < 0.02) p[knee].addScaledVector(_fwd, 0.02 - ahead);
    }
  }

  _solveGround(final) {
    for (let i = 0; i < JOINT_COUNT; i++) {
      const p = this.pos[i];
      const r = RADIUS[i];
      if (p.y < r) {
        if (final) {
          const vy = (this.prev[i].y - p.y) * 120;
          if (vy > 1.2 && (i === J.PELVIS || i === J.CHEST || i === J.HEAD)) {
            this.impacts.push({ point: p.clone().setY(0), speed: vy });
          }
          // Ground friction: scrub horizontal velocity.
          this.prev[i].x += (p.x - this.prev[i].x) * 0.35;
          this.prev[i].z += (p.z - this.prev[i].z) * 0.35;
        }
        p.y = r;
      }
      const d = Math.hypot(p.x, p.z);
      if (d > this.arenaRadius) {
        p.x *= this.arenaRadius / d;
        p.z *= this.arenaRadius / d;
      }
    }
  }

  _integrateSword(dt, damping, g) {
    const s = this.sword;
    s.lastQuat.copy(s.quat);
    for (let i = 0; i < 2; i++) {
      s.last[i].copy(s.pos[i]);
      _v.subVectors(s.pos[i], s.prev[i]).multiplyScalar(damping);
      s.prev[i].copy(s.pos[i]);
      s.pos[i].add(_v);
      s.pos[i].y += g;
    }
  }

  _solveSword() {
    const s = this.sword;
    const radii = [0.03, 0.012];
    for (let it = 0; it < 6; it++) {
      _d.subVectors(s.pos[1], s.pos[0]);
      const len = _d.length();
      if (len > 1e-9) {
        const diff = (len - s.length) / (len * 2);
        s.pos[0].addScaledVector(_d, diff);
        s.pos[1].addScaledVector(_d, -diff);
      }
      for (let i = 0; i < 2; i++) {
        if (s.pos[i].y < radii[i]) {
          s.pos[i].y = radii[i];
          if (it === 5) {
            s.prev[i].x += (s.pos[i].x - s.prev[i].x) * 0.5;
            s.prev[i].z += (s.pos[i].z - s.prev[i].z) * 0.5;
          }
        }
      }
    }
    // Orientation follows the stick; roll is carried along from the previous frame.
    _axis.subVectors(s.pos[1], s.pos[0]);
    quatFromYX(_axis, s.xAxis, s.quat);
    s.xAxis.set(1, 0, 0).applyQuaternion(s.quat);
  }

  /** Interpolated joints (and sword pose) between the last two ticks. */
  interpolate(alpha, outJoints, outSwordPos, outSwordQuat) {
    for (let i = 0; i < JOINT_COUNT; i++) outJoints[i].lerpVectors(this.last[i], this.pos[i], alpha);
    const s = this.sword;
    outSwordPos.lerpVectors(s.last[0], s.pos[0], alpha);
    outSwordQuat.slerpQuaternions(s.lastQuat, s.quat, alpha);
  }

  /** Where the body ended up (for the camera). */
  centre(out) {
    return out.copy(this.pos[J.PELVIS]);
  }
}

// Foot relative to shin when standing: shin +Y points down, so the foot is the shin
// frame turned half a turn about X.
const FOOT_FROM_SHIN = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI);
const _q = new Quaternion();
const _qh = new Quaternion();
const _qc = new Quaternion();
const _s = new Vector3();
const _e = new Vector3();
const _ref = new Vector3();
const _fallback = new Vector3();

function poseLimb(upper, lower, mid, end, fallback) {
  upper.getWorldPosition(_s);
  _ref.subVectors(mid, _mid.addVectors(_s, end).multiplyScalar(0.5));
  if (_ref.lengthSq() < 1e-6) _ref.copy(fallback);
  quatFromYZ(_axis.subVectors(mid, _s), _ref, _q);
  setWorldQuaternion(upper, _q);
  lower.getWorldPosition(_e);
  quatFromYZ(_axis.subVectors(end, _e), _ref, _q);
  setWorldQuaternion(lower, _q);
}

/** Drive the rig's bones from ragdoll particles (world space). */
export function poseRigFromRagdoll(rig, p) {
  rig.root.position.set(0, 0, 0);
  rig.root.rotation.set(0, 0, 0);
  rig.root.updateMatrixWorld();

  trunkFrame(p, _fwd, _right, _up);
  rig.pelvis.position.copy(p[J.PELVIS]);
  quatFromYX(_up, _x.subVectors(p[J.HIP_R], p[J.HIP_L]), _q);
  rig.pelvis.quaternion.copy(_q);
  rig.spine.quaternion.identity();
  rig.pelvis.updateMatrixWorld(true);

  quatFromYX(_up, _x.subVectors(p[J.SHOULDER_R], p[J.SHOULDER_L]), _qc);
  setWorldQuaternion(rig.chest, _qc);
  rig.chest.updateMatrixWorld(true);

  quatFromYX(_d.subVectors(p[J.HEAD], p[J.CHEST]), _x, _qh);
  _q.slerpQuaternions(_qc, _qh, 0.5);
  setWorldQuaternion(rig.neck, _q);
  setWorldQuaternion(rig.head, _qh);

  _fallback.copy(_fwd).negate(); // elbows hang back when straight
  for (let i = 0; i < 2; i++) {
    const arm = rig.arms[i];
    arm.upper.position.copy(arm.rest);
    arm.upper.updateMatrixWorld();
    poseLimb(arm.upper, arm.fore, p[i === 0 ? J.ELBOW_L : J.ELBOW_R], p[i === 0 ? J.WRIST_L : J.WRIST_R], _fallback);
    arm.hand.quaternion.identity();
  }
  for (let i = 0; i < 2; i++) {
    const leg = rig.legs[i];
    poseLimb(leg.thigh, leg.shin, p[i === 0 ? J.KNEE_L : J.KNEE_R], p[i === 0 ? J.ANKLE_L : J.ANKLE_R], _fwd);
    leg.foot.quaternion.copy(FOOT_FROM_SHIN);
  }
  rig.updateTabard();
  rig.root.updateMatrixWorld(true);
}
