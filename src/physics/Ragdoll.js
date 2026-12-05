import { Quaternion, Vector3 } from 'three';
import { quatFromYX, quatFromYZ, setWorldQuaternion } from '../ik/TwoBoneIK.js';
import { createRng } from '../math/util.js';
import { BODY } from '../warrior/WarriorRig.js';
import { SWORD_POINTS } from '../warrior/Longsword.js';
import { FLAT_TERRAIN, clampToPlayable } from '../world/terrain.js';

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

/**
 * Distance constraints [a, b, stiffness]. The pelvis and shoulder girdles are rigid; the
 * braces between them are soft (the spine bends and twists, within SPINE_RANGE).
 */
const STICKS = [
  [J.PELVIS, J.CHEST, 1],
  [J.PELVIS, J.HIP_L, 1],
  [J.PELVIS, J.HIP_R, 1],
  [J.HIP_L, J.HIP_R, 1],
  [J.CHEST, J.SHOULDER_L, 1],
  [J.CHEST, J.SHOULDER_R, 1],
  [J.SHOULDER_L, J.SHOULDER_R, 1],
  [J.SHOULDER_L, J.HIP_L, 0.08],
  [J.SHOULDER_R, J.HIP_R, 0.08],
  [J.SHOULDER_L, J.HIP_R, 0.08],
  [J.SHOULDER_R, J.HIP_L, 0.08],
  [J.CHEST, J.HEAD, 1],
  [J.HEAD, J.SHOULDER_L, 0.2],
  [J.HEAD, J.SHOULDER_R, 0.2],
  [J.SHOULDER_L, J.ELBOW_L, 1],
  [J.ELBOW_L, J.WRIST_L, 1],
  [J.SHOULDER_R, J.ELBOW_R, 1],
  [J.ELBOW_R, J.WRIST_R, 1],
  [J.HIP_L, J.KNEE_L, 1],
  [J.KNEE_L, J.ANKLE_L, 1],
  [J.HIP_R, J.KNEE_R, 1],
  [J.KNEE_R, J.ANKLE_R, 1],
];
/** Soft trunk / neck braces stay within this share of their rest length (joint range). */
const SPINE_RANGE = [0.86, 1.07];

/** Minimum distances [a, b, min]: limbs may fold, but not through themselves. */
const MIN_DIST = [
  [J.HIP_L, J.ANKLE_L, 0.36],
  [J.HIP_R, J.ANKLE_R, 0.36],
  [J.SHOULDER_L, J.WRIST_L, 0.16],
  [J.SHOULDER_R, J.WRIST_R, 0.16],
  [J.PELVIS, J.KNEE_L, 0.22],
  [J.PELVIS, J.KNEE_R, 0.22],
  [J.PELVIS, J.HEAD, 0.5], // the spine can't fold the head into the hips
  [J.KNEE_L, J.KNEE_R, 0.1],
  [J.ANKLE_L, J.ANKLE_R, 0.08],
  [J.WRIST_L, J.HEAD, 0.14],
  [J.WRIST_R, J.HEAD, 0.14],
];

/**
 * Muscle tone: soft springs holding the pose the fighter died in (knee, elbow, hip,
 * shoulder and spine angles, as distances across each joint). Their strength decays over
 * a few hundred milliseconds — each limb at its own, randomised rate — so the body
 * buckles progressively instead of dropping like a stick. [a, b, group]
 */
const TONE = [
  [J.HIP_L, J.ANKLE_L, 0],
  [J.HIP_R, J.ANKLE_R, 1],
  [J.PELVIS, J.KNEE_L, 0],
  [J.PELVIS, J.KNEE_R, 1],
  [J.SHOULDER_L, J.WRIST_L, 2],
  [J.SHOULDER_R, J.WRIST_R, 3],
  [J.CHEST, J.ELBOW_L, 2],
  [J.CHEST, J.ELBOW_R, 3],
  [J.PELVIS, J.HEAD, 4],
  [J.HIP_L, J.HEAD, 4],
  [J.HIP_R, J.HEAD, 4],
];
const TONE_GROUPS = 5; // left leg, right leg, left arm, right arm, spine
const ARMS = [
  [J.SHOULDER_L, J.ELBOW_L, J.WRIST_L],
  [J.SHOULDER_R, J.ELBOW_R, J.WRIST_R],
];
const LEGS = [
  [J.HIP_L, J.KNEE_L, J.ANKLE_L],
  [J.HIP_R, J.KNEE_R, J.ANKLE_R],
];

export const RAGDOLL = Object.freeze({
  gravity: -9.81,
  iterations: 10,
  friction: 0.35, // share of sliding speed scrubbed per contact tick
  staticSpeed: 0.3, // m/s: slower contacts stick (bodies come to rest on slopes)
  staticSlope: 0.78, // normal.y above which static friction holds (≈ 39°)
  contactSlop: 0.004, // m: a joint this close to the ground counts as touching it
  reflexTime: [0.06, 0.55], // s: the arms reach out to break the fall
  reflexAccel: 11, // m/s²
  sleepSpeed: 0.04, // m/s: below this for sleepTicks, the body is at rest
  sleepTicks: 60,
});

const _v = new Vector3();
const _d = new Vector3();
const _n = new Vector3();
const _fwd = new Vector3();
const _right = new Vector3();
const _up = new Vector3();
const _mid = new Vector3();
const _axis = new Vector3();
const _x = new Vector3();
const _fall = new Vector3();
const _reach = new Vector3();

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
 * Physics-driven collapse: a verlet particle body (15 joints) with rigid limb bones, a
 * spine that bends and twists within its range, hinge limits (knees and elbows only fold
 * one way, hips and neck don't hyperextend), decaying muscle tone, protective reflexes
 * (the arms reach out toward the ground the body is falling to) and terrain contact with
 * static and sliding friction, so a body slumps, rolls and settles onto the slope it fell
 * on. It starts from the fighter's exact pose and velocity at the moment of the killing
 * blow, and the blow's momentum is transferred into it where it landed. Randomness (which
 * leg gives first, how hard each arm reaches) comes from a seeded generator, so every
 * collapse is different yet deterministic.
 */
export class Ragdoll {
  constructor(terrain = FLAT_TERRAIN, seed = 1) {
    this.terrain = terrain;
    this.rng = createRng((seed * 2654435761) ^ 0x5bd1e995);
    this.pos = createJoints();
    this.prev = createJoints();
    this.last = createJoints(); // previous tick, for render interpolation
    this.rest = new Float32Array(STICKS.length);
    this.toneRest = new Float32Array(TONE.length);
    this.toneTau = new Float32Array(TONE_GROUPS); // s: how long each group keeps its tone
    this.reflex = new Float32Array(2); // how hard each arm reaches out
    this.fall = new Vector3(); // horizontal direction the body is going down toward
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
    this.still = 0; // consecutive ticks with every joint nearly at rest
    this.asleep = false;
    this.impacts = []; // ground impacts this tick: { point, speed }
  }

  /**
   * jointsNow / jointsBefore: joint positions this tick and last tick (gives velocity).
   * blow: { point, direction, speed } — the hit that dropped the fighter.
   */
  start(jointsNow, jointsBefore, blow, swordBody) {
    const rng = this.rng;
    for (let i = 0; i < JOINT_COUNT; i++) {
      this.pos[i].copy(jointsNow[i]);
      this.prev[i].copy(jointsBefore[i]);
      this.last[i].copy(jointsNow[i]);
    }
    STICKS.forEach(([a, b], k) => {
      this.rest[k] = this.pos[a].distanceTo(this.pos[b]);
    });
    TONE.forEach(([a, b], k) => {
      this.toneRest[k] = this.pos[a].distanceTo(this.pos[b]);
    });

    // Which way the body goes: the blow's push, plus whatever momentum it already had.
    trunkFrame(this.pos, _fwd, _right, _up);
    const dt = 1 / 120;
    _v.subVectors(this.pos[J.PELVIS], this.prev[J.PELVIS]).multiplyScalar(120);
    _fall.set(_v.x, 0, _v.z);
    if (blow) _fall.addScaledVector(_d.set(blow.direction.x, 0, blow.direction.z), Math.max(0.6, blow.speed * 0.08));
    if (_fall.lengthSq() < 1e-4) _fall.set(-_fwd.x, 0, -_fwd.z);
    if (_fall.lengthSq() < 1e-6) _fall.set(0, 0, 1);
    this.fall.copy(_fall.normalize());

    // Muscle tone gives out unevenly: one leg goes first, the spine holds a moment longer.
    const firstLeg = rng() < 0.5 ? 0 : 1;
    this.toneTau[firstLeg] = 0.08 + rng() * 0.08;
    this.toneTau[1 - firstLeg] = 0.2 + rng() * 0.25;
    this.toneTau[2] = 0.15 + rng() * 0.35;
    this.toneTau[3] = 0.15 + rng() * 0.35;
    this.toneTau[4] = 0.25 + rng() * 0.3;
    this.reflex[0] = 0.35 + rng() * 0.65;
    this.reflex[1] = 0.35 + rng() * 0.65;

    // The legs give way: hips drop and the first knee buckles forward.
    this.prev[J.PELVIS].y += 0.7 * dt;
    this.prev[J.CHEST].y += 0.35 * dt;
    const knee = firstLeg === 0 ? J.KNEE_L : J.KNEE_R;
    this.prev[knee].addScaledVector(_fwd, -(1.1 + rng() * 0.6) * dt);
    this.prev[J.KNEE_L + J.KNEE_R - knee].addScaledVector(_fwd, -0.4 * dt);

    // The blow itself, strongest where it landed: off-centre blows spin the body.
    if (blow) {
      const push = Math.min(3.6, Math.max(0.9, blow.speed * 0.18));
      for (let i = 0; i < JOINT_COUNT; i++) {
        const d2 = this.pos[i].distanceToSquared(blow.point);
        const w = 1 / (1 + d2 / 0.06) + 0.18;
        this.prev[i].addScaledVector(blow.direction, -push * w * dt);
      }
    }
    // The upper body topples over the feet in the falling direction.
    const topple = 0.5 + rng() * 0.5;
    this.prev[J.CHEST].addScaledVector(this.fall, -topple * dt);
    this.prev[J.HEAD].addScaledVector(this.fall, -topple * 1.2 * dt);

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
    this.still = 0;
    this.asleep = false;
  }

  /** Freeze in place (hitstop): render shows the current state without interpolation. */
  freeze() {
    for (let i = 0; i < JOINT_COUNT; i++) this.last[i].copy(this.pos[i]);
    this.sword.last[0].copy(this.sword.pos[0]);
    this.sword.last[1].copy(this.sword.pos[1]);
    this.sword.lastQuat.copy(this.sword.quat);
  }

  /** Remaining muscle tone of a group (1 at the moment of death → 0). */
  tone(group) {
    const x = this.time / this.toneTau[group];
    return 1 / (1 + x * x * x);
  }

  step(dt) {
    this.time += dt;
    this.impacts.length = 0;
    if (this.asleep) {
      this.freeze();
      return;
    }
    const damping = this.time < 1.6 ? 0.996 : 0.97; // settle once down
    const g = RAGDOLL.gravity * dt * dt;

    for (let i = 0; i < JOINT_COUNT; i++) {
      const p = this.pos[i];
      const q = this.prev[i];
      this.last[i].copy(p);
      _v.subVectors(p, q).multiplyScalar(damping);
      q.copy(p);
      p.add(_v);
      p.y += g;
    }
    this._reflexes(dt);
    this._integrateSword(dt, damping, g);

    for (let it = 0; it < RAGDOLL.iterations; it++) {
      this._solveSticks();
      this._solveTone();
      this._solveLimits();
      this._solveGround(it === RAGDOLL.iterations - 1);
    }
    this._solveSword();
    this._sleep(dt);
  }

  /** Protective reflex: while still falling, each arm reaches toward where the body will land. */
  _reflexes(dt) {
    const [t0, t1] = RAGDOLL.reflexTime;
    if (this.time < t0 || this.time > t1) return;
    const fade = 1 - (this.time - t0) / (t1 - t0);
    for (let k = 0; k < 2; k++) {
      const [shoulder, elbow, wrist] = ARMS[k];
      const ground = this.terrain.height(this.pos[wrist].x, this.pos[wrist].z);
      if (this.pos[wrist].y - ground < RADIUS[wrist] * 1.5) continue; // already braced
      // Toward a point ahead of the shoulder, down at the ground in the falling direction.
      _reach.copy(this.pos[shoulder]).addScaledVector(this.fall, 0.45);
      _reach.y = ground + 0.05;
      _d.subVectors(_reach, this.pos[wrist]);
      const len = _d.length();
      if (len < 1e-4) continue;
      const a = RAGDOLL.reflexAccel * this.reflex[k] * fade * dt * dt;
      this.pos[wrist].addScaledVector(_d, a / len);
      this.pos[elbow].addScaledVector(_d, (a * 0.5) / len);
    }
  }

  _solveSticks() {
    const p = this.pos;
    STICKS.forEach(([a, b, stiffness], k) => {
      _d.subVectors(p[b], p[a]);
      const len = _d.length();
      if (len < 1e-9) return;
      const rest = this.rest[k];
      let target = rest;
      let s = stiffness;
      if (stiffness < 1) {
        // Soft brace: springy toward rest, hard at the ends of the joint's range.
        const lo = rest * SPINE_RANGE[0];
        const hi = rest * SPINE_RANGE[1];
        if (len < lo) (target = lo), (s = 1);
        else if (len > hi) (target = hi), (s = 1);
      }
      const wa = INV_MASS[a];
      const wb = INV_MASS[b];
      const diff = ((len - target) / (len * (wa + wb))) * s;
      p[a].addScaledVector(_d, diff * wa);
      p[b].addScaledVector(_d, -diff * wb);
    });
  }

  _solveTone() {
    const p = this.pos;
    TONE.forEach(([a, b, group], k) => {
      const tone = this.tone(group) * 0.22;
      if (tone < 1e-3) return;
      _d.subVectors(p[b], p[a]);
      const len = _d.length();
      if (len < 1e-9) return;
      const wa = INV_MASS[a];
      const wb = INV_MASS[b];
      const diff = ((len - this.toneRest[k]) / (len * (wa + wb))) * tone;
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
    trunkFrame(p, _fwd, _right, _up);
    for (const [hip, knee, ankle] of LEGS) {
      // Knees only bend forward…
      _mid.addVectors(p[hip], p[ankle]).multiplyScalar(0.5);
      const ahead = _d.subVectors(p[knee], _mid).dot(_fwd);
      if (ahead < 0.02) p[knee].addScaledVector(_fwd, 0.02 - ahead);
      // …and the hip doesn't swing the thigh far behind the body.
      const behind = _d.subVectors(p[knee], p[hip]).dot(_fwd);
      if (behind < -0.16) p[knee].addScaledVector(_fwd, (-0.16 - behind) * 0.5);
    }
    for (const [shoulder, elbow, wrist] of ARMS) {
      // Elbows don't hyperextend: the joint never pokes out in front of the arm line.
      _mid.addVectors(p[shoulder], p[wrist]).multiplyScalar(0.5);
      const ahead = _d.subVectors(p[elbow], _mid).dot(_fwd);
      if (ahead > 0.05) p[elbow].addScaledVector(_fwd, 0.05 - ahead);
    }
    // The neck doesn't snap back.
    const back = _d.subVectors(p[J.HEAD], p[J.CHEST]).dot(_fwd);
    if (back < -0.07) p[J.HEAD].addScaledVector(_fwd, -0.07 - back);
  }

  _solveGround(final) {
    const terrain = this.terrain;
    for (let i = 0; i < JOINT_COUNT; i++) {
      const p = this.pos[i];
      const r = RADIUS[i];
      const pen = terrain.height(p.x, p.z) + r - p.y;
      if (pen > 0) {
        terrain.normal(p.x, p.z, _n);
        // Out along the surface normal (exact for a planar patch of the heightfield).
        p.addScaledVector(_n, pen * _n.y);
      }
      // Friction for every joint touching the ground — including one an earlier iteration
      // already set exactly on the surface (otherwise resting limbs slide as if on ice).
      if (final && pen > -RAGDOLL.contactSlop) {
        if (pen <= 0) terrain.normal(p.x, p.z, _n);
        this._contact(i, p, this.prev[i], _n, i === J.PELVIS || i === J.CHEST || i === J.HEAD);
      }
      clampToPlayable(p, terrain.playable);
    }
  }

  /** Inelastic contact with Coulomb-style friction: slow contacts stick, fast ones slide. */
  _contact(i, p, prev, n, report) {
    _v.subVectors(p, prev); // displacement this tick
    const vn = _v.dot(n);
    const approach = -vn * 120;
    if (report && approach > 1.2) {
      const point = p.clone();
      point.y = this.terrain.height(p.x, p.z);
      this.impacts.push({ point, speed: approach });
    }
    _v.addScaledVector(n, -vn); // tangential part
    const slide = _v.length() * 120;
    if (slide < RAGDOLL.staticSpeed && n.y > RAGDOLL.staticSlope) {
      // Static friction holds. Undo this tick's slip along the ground too (position-level
      // friction), or a body lying on a slope creeps downhill under its own joint constraints
      // and never comes to rest.
      p.sub(_v);
      prev.copy(p);
      if (vn > 0) prev.addScaledVector(n, -vn); // leaving the ground: keep it
      return;
    }
    _v.multiplyScalar(1 - RAGDOLL.friction);
    if (vn > 0) _v.addScaledVector(n, vn); // leaving the ground: keep it
    prev.subVectors(p, _v);
  }

  /** Once every joint has been nearly still for a while, the body is at rest for good. */
  _sleep(dt) {
    if (this.time < 1.2) return;
    const limit = RAGDOLL.sleepSpeed * dt;
    let moving = false;
    for (let i = 0; i < JOINT_COUNT && !moving; i++) moving = this.pos[i].distanceToSquared(this.last[i]) > limit * limit;
    this.still = moving ? 0 : this.still + 1;
    if (this.still >= RAGDOLL.sleepTicks) this.asleep = true;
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
        const p = s.pos[i];
        const pen = this.terrain.height(p.x, p.z) + radii[i] - p.y;
        if (pen > 0) {
          this.terrain.normal(p.x, p.z, _n);
          p.addScaledVector(_n, pen * _n.y);
          if (it === 5) {
            _v.subVectors(p, s.prev[i]);
            const vn = _v.dot(_n);
            _v.addScaledVector(_n, -vn).multiplyScalar(0.5);
            if (vn > 0) _v.addScaledVector(_n, vn);
            s.prev[i].subVectors(p, _v);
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
