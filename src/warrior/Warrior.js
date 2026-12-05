import { Quaternion, Vector3 } from 'three';
import { Hitboxes } from '../combat/Hitboxes.js';
import { closestSegmentSegment, createClosest } from '../physics/collision.js';
import { Vitals } from '../combat/Vitals.js';
import { JointSpring, Spring } from '../math/springs.js';
import { clamp, wrapAngle } from '../math/util.js';
import { Ragdoll, createJoints, poseRigFromRagdoll, sampleJoints } from '../physics/Ragdoll.js';
import { SwordBody } from '../physics/SwordBody.js';
import { Action, CombatController } from './CombatController.js';
import { Footwork } from './Footwork.js';
import { Longsword, SWORD_PHYSICS, SWORD_POINTS } from './Longsword.js';
import { PoseState } from './PoseState.js';
import { ARM_REACH, WarriorRig } from './WarriorRig.js';
import { FLAT_TERRAIN, clampToPlayable, terrainSlopeAlong } from '../world/terrain.js';

const UP = new Vector3(0, 1, 0);
const HAND_REACH = ARM_REACH * 0.985 + 0.03; // includes a little shoulder protraction
const MIN_HANDS_AHEAD = 0.14; // grip centre must stay this far in front of the shoulder line
const GROUND_CLEARANCE = 0.025;
const GROUND_POINTS = [SWORD_POINTS.tip, SWORD_POINTS.pommel, SWORD_POINTS.guardLeft, SWORD_POINTS.guardRight];
const OUT_OF_RANGE = 3.2; // m between fighters: safe to breathe

export const LOCOMOTION = Object.freeze({
  forward: 1.7,
  back: 1.25,
  strafe: 1.35,
  sprint: 4.3, // m/s flat out (Shift), guard carried, no attacks
  sprintCost: 7.5, // stamina per second while running
  sprintStart: 18, // stamina needed to break into a run…
  sprintStop: 5, // …and the level at which the legs give up
  accel: 7.0, // m/s²
  sprintAccel: 4.5,
  lungeSpeed: 2.4, // m/s burst when attacking while stepping in (one committed step)
  lungeAccel: 18,
  lungeTime: 0.26,
  lungeCost: 4,
});

/** Body turn per guard unit the hands are pushed past the edge of the guard disc. */
export const TURN_PER_GUARD = 0.9;
/** Soft focus: how the body leans its facing toward a focused foe (never a lock). */
export const FOCUS_PULL = Object.freeze({
  gain: 3.5, // 1/s: proportional pull on the facing error
  rate: 1.8, // rad/s: the most it ever turns you
  yield: 0.25, // share of the pull left while you are turning yourself
});
export const BODY_RADIUS = 0.3; // m: footprint against solid scenery
const HEAD_LOOK_RANGE = 4.5; // m: a free fighter's eyes settle on a foe this close in front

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
const _r = new Vector3();

/**
 * One fighter: rig + sword body + combat controller + footwork + spring-damped posture,
 * plus vitals, hit volumes and a ragdoll for when they go down.
 *
 * tick(dt, intent) advances the simulation at the fixed rate — including the full IK pose,
 * so hit volumes are exact and deterministic; present(alpha) poses the visible model by
 * interpolating the last two simulation states.
 */
export class Warrior {
  constructor({ name = 'Warrior', accent = 0x8e2a22, position = new Vector3(), yaw = 0, terrain = FLAT_TERRAIN, seed = 1 } = {}) {
    this.name = name;
    /** The ground under this fighter: { height(x, z), normal(x, z, out), playable }. */
    this.terrain = terrain;
    this.rig = new WarriorRig({ accent, name });
    this.sword = new Longsword();
    this.body = new SwordBody(SWORD_PHYSICS);
    this.controller = new CombatController();
    this.footwork = new Footwork(terrain);
    this.hitboxes = new Hitboxes(this.rig);
    this.vitals = new Vitals();
    this.ragdoll = new Ragdoll(terrain, seed);
    this.joints = createJoints();
    this.prevJoints = createJoints();
    this._viewJoints = createJoints();
    /** Simulation events (hits taken, posture broken, down…) drained by the match. */
    this.events = [];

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
      shiftFwd: new JointSpring({ frequency: 3.0, damping: 0.9, min: -0.14, max: 0.22 }),
      headYaw: new JointSpring({ frequency: 3.0, damping: 0.9, min: -1.3, max: 1.3 }),
      headPitch: new JointSpring({ frequency: 3.0, damping: 0.9, min: -0.7, max: 0.6 }),
    };

    /** Who this fighter is fighting right now (AI target, or the foe nearest the player). */
    this.opponent = null;
    /** Square up to `opponent` automatically (AI). Off for a free-moving player. */
    this.autoFace = true;
    /** Soft focus (Tab): a foe the body turns toward gently, without locking anything. */
    this.focus = null;
    this.sprinting = false;
    this.tipSpeed = 0;
    this.peakTipSpeed = 0;
    this.spawn(position, yaw);
  }

  /** Holding a sword and on their feet. */
  get armed() {
    return !this.down;
  }

  addTo(scene) {
    scene.add(this.rig.root, this.sword.object);
  }

  removeFrom(scene) {
    scene.remove(this.rig.root, this.sword.object);
  }

  spawn(position, yaw) {
    const p = this.curr;
    p.rootPos.set(position.x, this.terrain.height(position.x, position.z), position.z);
    p.yaw = yaw;
    this.yaw.reset(yaw);
    this.velocity.set(0, 0, 0);
    for (const s of Object.values(this.posture)) s.reset(0);
    this.posture.crouch.reset(0.12);
    this.posture.leanFwd.reset(0.12);
    this.posture.twist.reset(-0.12);
    this.controller.reset();
    this.vitals.reset();
    this.down = false;
    this.downTime = 0;
    this.lunge = 0;
    this.sprinting = false;
    this.focus = null;
    this._lastSwingId = this.controller.swingId;
    this.events.length = 0;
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
    this._poseForSimulation(true);
    this.tipSpeed = 0;
    this.peakTipSpeed = 0;
  }

  tick(dt, intent, time) {
    if (this.down) {
      this.downTime += dt;
      this.ragdoll.step(dt);
      for (const impact of this.ragdoll.impacts) this.events.push({ type: 'thud', who: this, ...impact });
      return;
    }

    const p = this.curr;
    this.prev.copy(p);
    const ctl = this.controller;
    ctl.exhausted = this.vitals.broken;
    ctl.strength = this.vitals.strength;
    this.body.strength = this.vitals.strength;
    ctl.update(dt, intent);
    this.spendStamina(ctl.takeSpent());

    // A strike or thrust launched while stepping in becomes a lunge.
    if (ctl.swingId !== this._lastSwingId) {
      this._lastSwingId = ctl.swingId;
      if (intent.move.y > 0.45) {
        this.lunge = LOCOMOTION.lungeTime;
        this.spendStamina(LOCOMOTION.lungeCost);
      }
    }
    this.lunge = Math.max(0, this.lunge - dt);

    // ---- Footwork: acceleration-limited, slower while crouched or mid-attack ------------
    const busy = ctl.action === Action.CHAMBER || ctl.action === Action.STRIKE || ctl.action === Action.THRUST;
    const staggered = ctl.action === Action.STAGGER;
    // Running: Shift + forward, guard carried — it costs stamina and stops for any attack.
    const canRun =
      intent.sprint &&
      intent.move.y > 0.35 &&
      !busy &&
      !staggered &&
      !this.vitals.broken &&
      this.posture.crouch.value < 0.5 &&
      this.vitals.stamina > (this.sprinting ? LOCOMOTION.sprintStop : LOCOMOTION.sprintStart);
    this.sprinting = !!canRun;
    if (this.sprinting) this.vitals.spend(LOCOMOTION.sprintCost * dt);
    const speedScale = (1 - 0.45 * this.posture.crouch.value) * (busy ? 0.6 : 1) * (staggered ? 0.4 : 1);
    const fwdSpeed = this.sprinting ? LOCOMOTION.sprint : intent.move.y >= 0 ? LOCOMOTION.forward : LOCOMOTION.back;
    _desired
      .set(intent.move.x * LOCOMOTION.strafe * (this.sprinting ? 0.6 : 1), 0, -intent.move.y * fwdSpeed)
      .multiplyScalar(speedScale);
    let accel = this.sprinting ? LOCOMOTION.sprintAccel : LOCOMOTION.accel;
    if (this.lunge > 0) {
      _desired.z = Math.min(_desired.z, -LOCOMOTION.lungeSpeed * Math.max(0.6, intent.move.y));
      accel = LOCOMOTION.lungeAccel;
    }
    _desired.applyAxisAngle(UP, p.yaw);
    // Hills: uphill is slow going (a steep bank stops you), downhill a little quicker.
    const want = Math.hypot(_desired.x, _desired.z);
    if (want > 1e-4) {
      const g = terrainSlopeAlong(this.terrain, p.rootPos.x, p.rootPos.z, _desired.x / want, _desired.z / want);
      _desired.multiplyScalar(g > 0 ? clamp(1 - 1.15 * g, 0.15, 1) : 1 + Math.min(0.12, -g * 0.3));
    }
    _prevVel.copy(this.velocity);
    _dv.subVectors(_desired, this.velocity);
    const maxDv = accel * dt;
    if (_dv.length() > maxDv) _dv.setLength(maxDv);
    this.velocity.add(_dv);
    p.rootPos.addScaledVector(this.velocity, dt);
    this._keepInBounds(p);
    p.rootPos.y = this.terrain.height(p.rootPos.x, p.rootPos.z);

    // ---- Facing ------------------------------------------------------------------------
    // AI squares up to its opponent through a spring. A free fighter turns by pushing the
    // hands past the edge of the guard (or with the stick / arrow keys); a soft focus adds a
    // gentle, rate-limited pull toward the focused foe that any deliberate turn overrides —
    // it never locks the turn.
    const turn = -(ctl.turnOverflow * TURN_PER_GUARD + (intent.turn || 0));
    if (this.autoFace) {
      const face = this.opponent;
      if (face && !face.down) {
        const o = face.curr.rootPos;
        const dx = o.x - p.rootPos.x;
        const dz = o.z - p.rootPos.z;
        if (dx * dx + dz * dz > 1e-6) {
          const desiredYaw = Math.atan2(-dx, -dz);
          this.yaw.target = this.yaw.value + wrapAngle(desiredYaw - this.yaw.value);
        }
      }
      this.yaw.value += turn;
      p.yaw = this.yaw.step(dt);
    } else {
      let pull = 0;
      const f = this.focus;
      if (f && !f.down) {
        const o = f.curr.rootPos;
        const dx = o.x - p.rootPos.x;
        const dz = o.z - p.rootPos.z;
        if (dx * dx + dz * dz > 1e-6) {
          const err = wrapAngle(Math.atan2(-dx, -dz) - this.yaw.value);
          pull = clamp(err * FOCUS_PULL.gain, -FOCUS_PULL.rate, FOCUS_PULL.rate) * dt;
          if (turn !== 0) pull *= FOCUS_PULL.yield;
        }
      }
      this.yaw.value += turn + pull;
      this.yaw.target = this.yaw.value;
      this.yaw.velocity = 0;
      p.yaw = this.yaw.value;
    }

    // ---- Posture: every degree of freedom is a spring-damped joint ---------------------
    _accel.subVectors(this.velocity, _prevVel).multiplyScalar(1 / dt);
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    const accSide = _accel.x * c - _accel.z * s;
    const accFwd = -(_accel.x * s + _accel.z * c);

    const P = this.posture;
    P.crouch.target = intent.crouch;
    P.leanSide.target = intent.lean.x * 0.42 + clamp(accSide * 0.02, -0.12, 0.12);
    // Leaning back is a void: the trunk tips back and the hips sit onto the rear leg.
    const leanBack = Math.min(0, intent.lean.y);
    P.leanFwd.target =
      ctl.target.leanFwd +
      Math.max(0, intent.lean.y) * 0.45 +
      leanBack * 0.6 +
      P.crouch.value * 0.2 * (1 + leanBack) +
      clamp(accFwd * 0.025, -0.12, 0.12);
    P.twist.target = ctl.target.twist;
    P.shiftFwd.target =
      ctl.target.shiftFwd * (1 + leanBack) + Math.max(0, intent.lean.y) * 0.05 + leanBack * 0.14 + (this.lunge > 0 ? 0.08 : 0);
    this._aimHead(p);
    for (const spring of Object.values(P)) spring.step(dt);
    this._writePosture(p, time);

    // ---- Feet ------------------------------------------------------------------------
    this.footwork.update(dt, p.rootPos, p.yaw, this.velocity, p.crouch);
    this.footwork.writeTo(p);
    for (const foot of this.footwork.landed) {
      this.events.push({ type: 'step', who: this, foot, speed: Math.hypot(this.velocity.x, this.velocity.z) });
    }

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
    this.syncSword();

    // ---- Full pose (IK) for exact hit volumes; breath --------------------------------
    this._poseForSimulation(false);
    const distance = this.opponent && !this.opponent.down ? this.distanceTo(this.opponent) : Infinity;
    if (!this.sprinting) {
      this.vitals.update(dt, {
        idle: (ctl.action === Action.GUARD || ctl.action === Action.RECOVER) && this.velocity.length() < 0.6,
        outOfRange: distance > OUT_OF_RANGE,
      });
    } else if (this.vitals.broken) this.vitals.update(dt);

    body.pointVelocity(SWORD_POINTS.tip, _tipVel);
    this.tipSpeed = _tipVel.length();
    this.peakTipSpeed = Math.max(this.tipSpeed, this.peakTipSpeed - dt * 6);
  }

  /** Write the (possibly collision-corrected) sword body into the pose and controller. */
  syncSword() {
    const p = this.curr;
    p.swordPos.copy(this.body.position);
    p.swordQuat.copy(this.body.quaternion);
    this.controller.observe(this.anchor, p.yaw, this.body.position, this.body.quaternion);
  }

  /** Hitstop: hold the current pose without interpolating toward it. */
  freeze() {
    if (this.down) this.ragdoll.freeze();
    else this.prev.copy(this.curr);
  }

  present(alpha) {
    if (this.down) {
      this.ragdoll.interpolate(alpha, this._viewJoints, this.sword.object.position, this.sword.object.quaternion);
      poseRigFromRagdoll(this.rig, this._viewJoints);
      return;
    }
    this.view.interpolate(this.prev, this.curr, alpha);
    this.rig.applyFullPose(this.view);
    this.sword.object.position.copy(this.view.swordPos);
    this.sword.object.quaternion.copy(this.view.swordQuat);
  }

  distanceTo(other) {
    const a = this.curr.rootPos;
    const b = other.curr.rootPos;
    return Math.hypot(b.x - a.x, b.z - a.z);
  }

  /** Spend stamina; running dry breaks posture. */
  spendStamina(amount) {
    if (this.down || amount <= 0) return;
    if (this.vitals.spend(amount)) {
      this.controller.stagger(this.vitals.brokenTimer);
      this.events.push({ type: 'broken', who: this });
    }
  }

  /**
   * A blow landed on this fighter. The momentum goes into the posture springs (the trunk
   * twists away from the cut, the head snaps, the weight is knocked back), the body takes
   * damage and stamina, and a lethal blow — or any clean hit while posture is broken —
   * drops them into the ragdoll.
   *
   * hit: { point, direction (unit), speed, damage, zone, lethal }
   */
  receiveHit(hit) {
    if (this.down) return;
    const p = this.curr;
    const P = this.posture;
    const severity = clamp(hit.damage / 45, 0.12, 1.6);
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    const d = hit.direction;
    const dSide = d.x * c - d.z * s;
    const dFwd = -(d.x * s + d.z * c);
    const height = clamp((hit.point.y - 0.8) / 0.8, 0.25, 1);

    // Twist from the blow's moment about the spine.
    _r.subVectors(hit.point, this.anchor);
    const lever = Math.max(0.12, Math.hypot(_r.x, _r.z));
    const torqueY = (_r.z * d.x - _r.x * d.z) / lever;
    P.twist.impulse(torqueY * severity * 5);
    P.leanSide.impulse(dSide * severity * 3.5 * height);
    P.leanFwd.impulse(dFwd * severity * 3.5 * height);
    P.shiftFwd.impulse(dFwd * severity * 0.8);
    if (hit.zone === 'head' || hit.zone === 'neck') {
      P.headYaw.impulse(-dSide * severity * 9);
      P.headPitch.impulse(dFwd * severity * 6);
    }
    this.velocity.x += d.x * severity * 0.9;
    this.velocity.z += d.z * severity * 0.9;

    const wasBroken = this.vitals.broken;
    this.vitals.damage(hit.damage);
    this.spendStamina(6 + hit.damage * 0.4);
    this.events.push({ type: 'wounded', who: this, zone: hit.zone, damage: hit.damage });

    if (hit.lethal || this.vitals.health <= 0 || (wasBroken && hit.damage > 3)) {
      this.collapse(hit);
    } else if (severity > 0.3) {
      this.controller.stagger(0.25 + 0.35 * severity);
    }
  }

  /** Go down: hand the body over to the ragdoll, starting from this exact pose and motion. */
  collapse(blow) {
    if (this.down) return;
    this.down = true;
    this.downTime = 0;
    this.velocity.set(0, 0, 0);
    this.ragdoll.start(this.joints, this.prevJoints, blow, this.body);
    this.events.push({ type: 'down', who: this });
  }

  /** Torso shudder from steel meeting steel (twist away from the push). */
  kickTorso(amount) {
    if (this.down) return;
    this.posture.twist.impulse(amount);
  }

  _poseForSimulation(reset) {
    this.rig.applyFullPose(this.curr);
    this.rig.root.updateMatrixWorld(true);
    this.hitboxes.capture(reset);
    if (!reset) {
      for (let i = 0; i < this.joints.length; i++) this.prevJoints[i].copy(this.joints[i]);
    }
    sampleJoints(this.rig, this.joints);
    if (reset) for (let i = 0; i < this.joints.length; i++) this.prevJoints[i].copy(this.joints[i]);
  }

  /** Stay inside the valley (the steep rim is a wall) and out of ruins, rocks and trees. */
  _keepInBounds(p) {
    this.terrain.collide?.(p.rootPos, BODY_RADIUS, this.velocity);
    const limit = this.terrain.playable;
    const x = p.rootPos.x;
    const z = p.rootPos.z;
    if (!clampToPlayable(p.rootPos, limit)) return;
    if (p.rootPos.x !== x) this.velocity.x = 0;
    if (p.rootPos.z !== z) this.velocity.z = 0;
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
    // Breathing deepens with effort and fatigue.
    const tired = 1 - this.vitals.stamina / 100;
    p.breath = Math.sin(time * (1.7 + tired * 1.6)) * (0.012 + this.body.effort * 0.01 + tired * 0.012);
  }

  /**
   * Eyes on the foe being fought (AI) or focused (player). A free player looks where the
   * body faces — only the gaze's height settles on a foe close in front, or follows the
   * slope of the ground ahead — so the view is never dragged around.
   */
  _aimHead(p) {
    const P = this.posture;
    const look = this.autoFace ? this.opponent : this.focus;
    if (look && !look.down) {
      const o = look.anchor;
      const dx = o.x - this.anchor.x;
      const dz = o.z - this.anchor.z;
      const dy = o.y - this.anchor.y;
      const yawTo = Math.atan2(-dx, -dz);
      P.headYaw.target = wrapAngle(yawTo - p.yaw);
      P.headPitch.target = Math.atan2(dy, Math.hypot(dx, dz)) - p.leanFwd * 0.2;
      return;
    }
    P.headYaw.target = 0;
    const fx = -Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    const near = this.opponent;
    if (near && !near.down) {
      const o = near.anchor;
      const dx = o.x - this.anchor.x;
      const dz = o.z - this.anchor.z;
      const d = Math.hypot(dx, dz);
      if (d < HEAD_LOOK_RANGE && dx * fx + dz * fz > d * 0.8) {
        P.headPitch.target = Math.atan2(o.y - this.anchor.y, d) - p.leanFwd * 0.2;
        return;
      }
    }
    const g = terrainSlopeAlong(this.terrain, p.rootPos.x + fx * 2.5, p.rootPos.z + fz * 2.5, fx, fz);
    P.headPitch.target = clamp(g * 0.6, -0.35, 0.35) - p.leanFwd * 0.2;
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
        const floor = this.terrain.height(_grip.x, _grip.z) + GROUND_CLEARANCE;
        if (_grip.y < floor) body.applyCorrection(_delta.set(0, floor - _grip.y, 0));
      }

      // Your own blade does not pass through your own body.
      for (const box of this.hitboxes.boxes) if (SELF_ZONES.has(box.zone)) this._keepBladeOut(box);
    }
  }

  _reach(gripLocal, shoulder) {
    this.body.pointWorld(gripLocal, _grip);
    _delta.subVectors(_grip, shoulder);
    const len = _delta.length();
    if (len > HAND_REACH) this.body.applyCorrection(_delta.multiplyScalar((HAND_REACH - len) / len));
  }
}

const SELF_ZONES = new Set(['head', 'neck', 'torso', 'abdomen', 'pelvis', 'thigh', 'shin']);
const SELF_MARGIN = 0.016; // blade half-width plus a little air
const BLADE_START = new Vector3(0, 0.135, 0);
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _arm = new Vector3();
const _closest = createClosest();

/**
 * Push the blade out of one of its owner's own capsules. Contacts out along the blade
 * turn the sword about the hands (as a wrist would); contacts near the hilt move it.
 */
Warrior.prototype._keepBladeOut = function keepBladeOut(box) {
  const body = this.body;
  body.pointWorld(BLADE_START, _a);
  body.pointWorld(SWORD_POINTS.tip, _b);
  const d2 = closestSegmentSegment(_a, _b, box.currA, box.currB, _closest);
  const reach = box.r + SELF_MARGIN;
  if (d2 >= reach * reach) return;
  const d = Math.sqrt(d2);
  if (d > 1e-6) _c.subVectors(_closest.c1, _closest.c2).multiplyScalar(1 / d);
  else _c.subVectors(body.position, _closest.c2).normalize();
  const pen = reach - d;
  _arm.subVectors(_closest.c1, body.position);
  const lever = _arm.length();
  if (lever > 0.2) {
    _delta.crossVectors(_arm, _c);
    const len = _delta.length();
    if (len > 1e-6) {
      body.applyRotationCorrection(_delta.multiplyScalar(1 / len), pen / lever);
      return;
    }
  }
  body.applyCorrection(_delta.copy(_c).multiplyScalar(pen));
};
