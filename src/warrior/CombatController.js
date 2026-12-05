import { Quaternion, Vector2, Vector3 } from 'three';
import { quatFromYX } from '../ik/TwoBoneIK.js';
import { clamp, clampToDisc, damp, lerp, smoothstep, wrapAngle } from '../math/util.js';

/**
 * Combat state machine. It never moves the sword directly: each tick it produces a
 * *target* sword pose (relative to the shoulders, in the body's yaw frame) plus posture
 * targets and muscle gains. The physical sword body then chases that target, so every
 * action inherits momentum, lag and overshoot from the physics.
 *
 *   GUARD ──hold attack──▶ CHAMBER ──release──▶ STRIKE ──▶ RECOVER ──▶ GUARD
 *     │                       │                   │  ▲        │
 *     │                     feint       feint (early)│ deflected / landed:
 *     │                       ▼                   ▼  │ attack chains from the
 *     └──thrust──▶ THRUST ──▶ FEINT ◀─────────────┘  │ follow-through side
 *                                                    │
 *   any ──hit / posture broken──▶ STAGGER ───────────┘
 */

export const Action = Object.freeze({
  GUARD: 'guard',
  CHAMBER: 'chamber',
  STRIKE: 'strike',
  RECOVER: 'recover',
  FEINT: 'feint',
  THRUST: 'thrust',
  STAGGER: 'stagger',
});

/** Muscle profiles per action (frequency Hz, damping ratio, force N, torque N·m). */
export const GAINS = Object.freeze({
  guard: { linFreq: 3.2, linDamp: 0.95, angFreq: 3.0, angDamp: 0.95, maxForce: 380, maxTorque: 42 },
  chamber: { linFreq: 3.4, linDamp: 0.95, angFreq: 3.2, angDamp: 0.95, maxForce: 400, maxTorque: 40 },
  strike: { linFreq: 5.0, linDamp: 0.7, angFreq: 5.2, angDamp: 0.65, maxForce: 560, maxTorque: 72 },
  recover: { linFreq: 2.8, linDamp: 1.0, angFreq: 2.6, angDamp: 1.0, maxForce: 340, maxTorque: 38 },
  feint: { linFreq: 5.0, linDamp: 0.85, angFreq: 4.8, angDamp: 0.85, maxForce: 560, maxTorque: 75 },
  thrust: { linFreq: 6.2, linDamp: 0.7, angFreq: 4.8, angDamp: 0.9, maxForce: 720, maxTorque: 60 },
  stagger: { linFreq: 2.0, linDamp: 0.8, angFreq: 1.8, angDamp: 0.8, maxForce: 200, maxTorque: 20 },
});

export const TIMING = Object.freeze({
  chargeTime: 0.6, // s to a full windup
  chamberBlend: 0.32, // s to draw the sword from the guard into the chamber
  chamberTurnRate: 10, // rad/s the windup can swing around the body
  strikeLight: 0.5, // s for the sweep of a barely charged cut
  strikeHeavy: 0.4, // s for the sweep of a fully charged cut
  feintWindow: 0.45, // fraction of the sweep before the cut is committed
  activeFrom: 0.08, // fraction of the sweep after which the blade can wound
  followHold: 0.1,
  recoverTime: 0.34,
  feintTime: 0.22,
  comboDelay: 0.06,
  thrustOut: 0.16,
  thrustHoldMax: 0.45,
  thrustBack: 0.26,
  staggerBlend: 0.18,
});

/** Stamina paid for each decision (balance and breath). */
export const COSTS = Object.freeze({
  chamber: 2,
  strikeBase: 5,
  strikeCharge: 8,
  thrust: 7,
  feint: 5,
});

const UP = new Vector3(0, 1, 0);
const DEFAULT_CHAMBER = new Vector2(0.62, 0.55).normalize(); // above the right shoulder
/**
 * Ready guard (rest position): a raised middle guard, hands forward at lower-chest height,
 * point on the opponent's face — readable from the head-mounted first-person camera.
 */
export const READY_GUARD = Object.freeze(new Vector2(0.08, 0.1));
export const READY_EXTENSION = 0.6;
/** Guard height of a relaxed Pflug: lower than this, cuts start to travel on a low line. */
const LOW_LINE_FROM = -0.4;
/** Guard height above which cuts start to travel on a high line. */
const HIGH_LINE_FROM = 0.2;
const GUARD_CENTRE = new Vector2(0.06, -0.15);
const THETA_END = -1.25; // blade angle at the end of the follow-through
const LINE_PITCH = 0.2; // rad the cutting plane tilts up for a high line

const _dir = new Vector3();
const _edge = new Vector3();
const _aim = new Vector3();
const _fwd = new Vector3();
const _side = new Vector3();
const _impact = new Vector3();
const _end = new Vector3();
const _p1 = new Vector3();
const _yawQ = new Quaternion();
const _v2 = new Vector2();
const _drop = new Vector2();
const _barrier = new Vector3();
const _edgeB = new Vector3();

export function createSwordPose() {
  return { pos: new Vector3(), quat: new Quaternion(), twist: 0, leanFwd: 0, shiftFwd: 0 };
}

function copyPose(dst, src) {
  dst.pos.copy(src.pos);
  dst.quat.copy(src.quat);
  dst.twist = src.twist;
  dst.leanFwd = src.leanFwd;
  dst.shiftFwd = src.shiftFwd;
  return dst;
}

function blendPoses(a, b, t, out) {
  out.pos.lerpVectors(a.pos, b.pos, t);
  out.quat.slerpQuaternions(a.quat, b.quat, t);
  out.twist = lerp(a.twist, b.twist, t);
  out.leanFwd = lerp(a.leanFwd, b.leanFwd, t);
  out.shiftFwd = lerp(a.shiftFwd, b.shiftFwd, t);
  return out;
}

/**
 * The cutting plane for a cut coming from `dir` on a given line (−1 low … +1 high):
 * `forward` points at the target, `side` (orthogonal) toward the side the cut comes from.
 */
export function cutFrame(dir, line, forward, side) {
  const pitch = line * LINE_PITCH;
  forward.set(0, Math.sin(pitch), -Math.cos(pitch));
  side.set(dir.x, dir.y + 0.12, 0);
  side.addScaledVector(forward, -side.dot(forward)).normalize();
}

/** Blade direction at angle θ in the cutting plane. */
function bladeInPlane(theta, forward, side, out) {
  return out.copy(forward).multiplyScalar(Math.cos(theta)).addScaledVector(side, Math.sin(theta));
}

/** Where the blade sweeps to as θ decreases — the true edge leads the cut. */
function edgeInPlane(theta, forward, side, out) {
  return out.copy(forward).multiplyScalar(Math.sin(theta)).addScaledVector(side, -Math.cos(theta));
}

const chamberAngle = (depth) => lerp(1.75, 2.35, depth);
const chamberDepth = (charge) => 0.45 + 0.55 * smoothstep(charge);

/** Full sweep of a maximal cut, chamber to follow-through, in radians. */
const FULL_ARC = 2.35 - THETA_END;

/**
 * Guard: hands placed by the analog guard vector, point threatening the opponent's face.
 * Very low hands drop the point toward the ground (Alber); high hands angle it down (Ochs);
 * hands carried far to one side lay the blade across the line, which is how a guard
 * becomes a displacement (parry).
 */
export function guardPose(guard, extension, out) {
  const gx = guard.x;
  const gy = guard.y;
  out.pos.set(0.06 + gx * 0.3, -0.22 + gy * (gy >= 0 ? 0.42 : 0.34), -(0.3 + extension * 0.22));
  const aimY = 0.2 - Math.max(0, -gy - 0.5) * 2.6 - Math.max(0, gy - 0.4) * 0.5;
  _aim.set(-gx * 0.25, aimY, -2.4);
  _dir.subVectors(_aim, out.pos).normalize();
  _edge.set(-gx * 0.35, -1, 0.1);
  // Hands carried far to a side turn the guard into a displacement: the blade stands up
  // above the hands (or hangs below them for a low guard), slightly forward and inward, so
  // a cut arriving from that side meets the forte before it can reach the arms.
  const cross = clamp((Math.abs(gx) - 0.35) / 0.4, 0, 1);
  if (cross > 0) {
    const up = gy >= -0.2 ? 1 : -1;
    _barrier.set(-Math.sign(gx) * 0.28, up * 0.9, -0.38).normalize();
    _dir.lerp(_barrier, cross).normalize();
    _edgeB.set(Math.sign(gx), 0, -0.6);
    _edge.lerp(_edgeB, cross);
  }
  quatFromYX(_dir, _edge, out.quat);
  out.twist = -0.14 + gx * 0.12;
  out.leanFwd = 0.1 + extension * 0.08;
  out.shiftFwd = extension * 0.03;
  return out;
}

/** Windup: hands drawn to the chamber side, blade laid back along it, torso coiled. */
export function chamberPose(dir, depth, out, line = 0) {
  const cx = dir.x;
  const cy = dir.y;
  out.pos.set(0.06 + cx * 0.27 * depth, -0.08 + cy * 0.25 * depth + Math.max(0, line) * 0.1, -(0.24 - 0.05 * depth));
  cutFrame(dir, line, _fwd, _side);
  const theta = chamberAngle(depth);
  bladeInPlane(theta, _fwd, _side, _dir);
  edgeInPlane(theta, _fwd, _side, _edge);
  quatFromYX(_dir, _edge, out.quat);
  out.twist = -cx * (0.18 + 0.32 * depth) - 0.06;
  out.leanFwd = 0.06 - cy * 0.05 * depth;
  out.shiftFwd = -0.03 * depth;
  return out;
}

/**
 * Strike at eased progress e ∈ [0, 1]. It starts exactly where the windup had got to
 * (`strike.start`, `strike.theta0`), so a quick release is a short snap and a full
 * windup is a big committed arc. The hands follow a quadratic Bézier through the impact
 * point (arms extended on the centre line, at e = 0.5) to the follow-through on the
 * opposite side, while the blade sweeps through its cutting plane, true edge leading.
 * A high line raises the hands and tilts the plane up (a head-high horizontal cut).
 */
export function strikePose(strike, e, out) {
  const { dir, charge, start, theta0, line } = strike;
  const cx = dir.x;
  const cy = dir.y;
  _impact.set(0.03 - cx * 0.02, -0.14 + cy * 0.07 + line * 0.22, -(0.5 + 0.06 * charge));
  _end.set(0.06 - cx * 0.3, -0.2 - cy * 0.26, -0.32);
  _p1.copy(_impact).multiplyScalar(2).addScaledVector(start.pos, -0.5).addScaledVector(_end, -0.5);
  const a = (1 - e) * (1 - e);
  const b = 2 * (1 - e) * e;
  const c = e * e;
  out.pos.copy(start.pos).multiplyScalar(a).addScaledVector(_p1, b).addScaledVector(_end, c);

  const theta = e < 0.5 ? lerp(theta0, 0, e / 0.5) : lerp(0, THETA_END, (e - 0.5) / 0.5);
  cutFrame(dir, line, _fwd, _side);
  bladeInPlane(theta, _fwd, _side, _dir);
  edgeInPlane(theta, _fwd, _side, _edge);
  quatFromYX(_dir, _edge, out.quat);

  const k = smoothstep(Math.min(1, e * 1.4));
  out.twist = lerp(start.twist, cx * 0.42 + 0.05, smoothstep(e));
  out.leanFwd = lerp(start.leanFwd, 0.22 + 0.12 * charge, k);
  out.shiftFwd = lerp(start.shiftFwd, 0.05 + 0.07 * charge, k);
  return out;
}

/** Thrust: arms driven out along the centre line, point at the opponent's chest. */
export function thrustPose(guard, out) {
  out.pos.set(0.03 + guard.x * 0.08, -0.13 + guard.y * 0.1, -0.56);
  _aim.set(0, guard.y * 0.15, -2.6);
  _dir.subVectors(_aim, out.pos);
  _edge.set(0, -1, 0);
  quatFromYX(_dir, _edge, out.quat);
  out.twist = 0.28;
  out.leanFwd = 0.3;
  out.shiftFwd = 0.12;
  return out;
}

/** The part of v.x that lies outside the unit disc (what clampToDisc is about to cut off). */
function overflowX(v) {
  const len = Math.hypot(v.x, v.y);
  return len > 1 ? v.x * (1 - 1 / len) : 0;
}

export class CombatController {
  constructor() {
    this.target = createSwordPose();
    /** Where the physical sword actually is (same frame as `target`), fed back each tick. */
    this.actual = createSwordPose();
    this.from = createSwordPose();
    this._scratch = createSwordPose();
    this.gains = { ...GAINS.guard };
    this.guard = new Vector2();
    this.chamberVec = new Vector2();
    this.chamberDir = new Vector2();
    this.strike = {
      dir: new Vector2(),
      charge: 0,
      line: 0,
      start: createSwordPose(),
      theta0: 0,
      duration: 0.4,
      u: 0,
    };
    this.reset();
  }

  reset() {
    this.action = Action.GUARD;
    this.stateTime = 0;
    this.guard.copy(READY_GUARD);
    this.extension = READY_EXTENSION;
    this.chamberVec.copy(DEFAULT_CHAMBER);
    this.chamberDir.copy(DEFAULT_CHAMBER);
    this.charge = 0;
    this.line = 0;
    this.strike.u = 0;
    this.strike.line = 0;
    this.prevAttack = false;
    this.holdTime = TIMING.followHold;
    this.retractTime = TIMING.recoverTime;
    this.staggerTime = 0;
    /** Increments with every strike or thrust: one swing can wound at most once. */
    this.swingId = 0;
    /** Set while posture is broken: no new attacks. */
    this.exhausted = false;
    /** Fatigue multiplier on muscle force/torque. */
    this.strength = 1;
    this.deflected = false;
    this._spent = 0;
    /** Horizontal hand motion pushed past the edge of the guard disc this tick (turns the body). */
    this.turnOverflow = 0;
    guardPose(this.guard, this.extension, this.target);
    copyPose(this.from, this.target);
    copyPose(this.actual, this.target);
    Object.assign(this.gains, GAINS.guard);
  }

  /** Feedback from the physics: the real sword pose relative to the shoulders. */
  observe(anchor, yaw, worldPos, worldQuat) {
    _yawQ.setFromAxisAngle(UP, -yaw);
    this.actual.pos.subVectors(worldPos, anchor).applyQuaternion(_yawQ);
    this.actual.quat.copy(_yawQ).multiply(worldQuat);
  }

  /** True once a strike has passed the point where it can still be feinted. */
  get committed() {
    return this.action === Action.STRIKE && this.strike.u >= TIMING.feintWindow;
  }

  /** The blade can wound: a strike past its first instants, or an extended thrust. */
  get attackActive() {
    if (this.action === Action.STRIKE) return this.strike.u >= TIMING.activeFrom;
    return this.action === Action.THRUST;
  }

  /** Stamina spent on decisions since the last call. */
  takeSpent() {
    const s = this._spent;
    this._spent = 0;
    return s;
  }

  // ---- Interrupts from the combat system ------------------------------------------------

  /** Blade met steel hard: the attack stops and recovers (longer when out-levered). */
  deflect(severity) {
    if (this.action !== Action.STRIKE && this.action !== Action.THRUST) return false;
    this.deflected = true;
    this._startRecover(0.1 + 0.25 * clamp(severity, 0, 1.2), TIMING.recoverTime + 0.1);
    return true;
  }

  /** The blade landed on a body: no follow-through through the target. */
  onHitLanded() {
    if (this.action === Action.STRIKE || this.action === Action.THRUST) this._startRecover(0.12, TIMING.recoverTime);
  }

  /** Knocked off balance (hit, or posture broken): hands drop, no attacks for a moment. */
  stagger(duration) {
    if (this.action === Action.STAGGER) {
      this.staggerTime = Math.max(this.staggerTime, this.stateTime + duration);
      return;
    }
    this._capture();
    this._enter(Action.STAGGER);
    this.staggerTime = duration;
  }

  update(dt, intent) {
    this.stateTime += dt;
    this.turnOverflow = 0;
    const attackPressed = intent.attack && !this.prevAttack && !this.exhausted;
    this.prevAttack = intent.attack;
    const thrust = intent.thrust && !this.exhausted;

    if (this.action !== Action.CHAMBER) this._applyGuardInput(dt, intent);

    switch (this.action) {
      case Action.GUARD:
        if (attackPressed) this._startChamber(this._guardOffset(_v2));
        else if (thrust) this._startThrust();
        break;

      case Action.CHAMBER:
        this._steerChamber(dt, intent);
        this.charge = Math.min(1, this.charge + dt / TIMING.chargeTime);
        if (intent.feint) this._startFeint();
        else if (!intent.attack) this._startStrike();
        else if (this.exhausted) this._startFeint();
        break;

      case Action.STRIKE:
        this.strike.u = Math.min(1, this.strike.u + dt / this.strike.duration);
        if (intent.feint && this.strike.u < TIMING.feintWindow) this._startFeint();
        else if (this.strike.u >= 1) this._startRecover(TIMING.followHold, TIMING.recoverTime);
        break;

      case Action.RECOVER:
        if (this.stateTime > TIMING.comboDelay && attackPressed) this._startChamber(this._handsDirection(_v2));
        else if (this.stateTime > TIMING.comboDelay && thrust) this._startThrust();
        else if (this.stateTime >= this.holdTime + this.retractTime) this._enter(Action.GUARD);
        break;

      case Action.FEINT:
        if (attackPressed) this._startChamber(this._guardOffset(_v2));
        else if (this.stateTime >= TIMING.feintTime) this._enter(Action.GUARD);
        break;

      case Action.THRUST: {
        const out = TIMING.thrustOut;
        if (intent.feint && this.stateTime < out) this._startFeint();
        else if (this.stateTime >= out && (!intent.thrustHeld || this.stateTime >= out + TIMING.thrustHoldMax)) {
          this._startRecover(0, TIMING.thrustBack);
        }
        break;
      }

      case Action.STAGGER:
        if (this.stateTime >= this.staggerTime) this._startRecover(0, 0.3);
        break;
    }

    this._computeTarget();
    this._updateGains();
  }

  /** World-space sword target from the shoulder anchor and body yaw. */
  computeWorldTarget(anchor, yaw, outPos, outQuat) {
    _yawQ.setFromAxisAngle(UP, yaw);
    outPos.copy(this.target.pos).applyQuaternion(_yawQ).add(anchor);
    outQuat.copy(_yawQ).multiply(this.target.quat);
  }

  // ---------------------------------------------------------------------------------------

  _applyGuardInput(dt, intent) {
    if (intent.guardAbsActive) this.guard.lerp(intent.guardAbs, damp(12, dt));
    else {
      this.guard.add(intent.guardDelta);
      this.turnOverflow = overflowX(this.guard);
    }
    clampToDisc(this.guard);
    this.extension = clamp(this.extension + intent.extendDelta, 0, 1);
  }

  _steerChamber(dt, intent) {
    if (intent.guardAbsActive) {
      if (intent.guardAbs.length() > 0.35) this.chamberVec.copy(intent.guardAbs);
    } else {
      this.chamberVec.addScaledVector(intent.guardDelta, 1.3);
      this.turnOverflow = overflowX(this.chamberVec) / 1.3;
      clampToDisc(this.chamberVec);
    }
    if (this.chamberVec.length() < 0.15) return;
    // The windup swings around the body at a limited rate instead of teleporting.
    const current = Math.atan2(this.chamberDir.y, this.chamberDir.x);
    const wanted = Math.atan2(this.chamberVec.y, this.chamberVec.x);
    const maxTurn = TIMING.chamberTurnRate * dt;
    const angle = current + clamp(wrapAngle(wanted - current), -maxTurn, maxTurn);
    this.chamberDir.set(Math.cos(angle), Math.sin(angle));
  }

  /** Where the hands sit relative to the follow-through centre (for chained cuts). */
  _handsDirection(out) {
    out.set(this.target.pos.x - GUARD_CENTRE.x, this.target.pos.y - GUARD_CENTRE.y);
    return out;
  }

  /**
   * Guard displacement from the ready guard. A windup starts on the side the hands have
   * been moved to; from the ready guard itself it starts over the right shoulder.
   */
  _guardOffset(out) {
    return out.subVectors(this.guard, READY_GUARD);
  }

  _enter(action) {
    this.action = action;
    this.stateTime = 0;
  }

  _capture() {
    copyPose(this.from, this.target);
  }

  _startChamber(from) {
    this._capture();
    this._enter(Action.CHAMBER);
    if (from.length() > 0.35) this.chamberVec.copy(from).normalize();
    else this.chamberVec.copy(DEFAULT_CHAMBER);
    this.chamberVec.multiplyScalar(0.85);
    this.chamberDir.copy(this.chamberVec).normalize();
    this.charge = 0;
    // Hands raised before the windup → the cut travels on a high line (and vice versa).
    this.line = cutLine(this.guard.y);
    this.deflected = false;
    this._spent += COSTS.chamber;
  }

  _startStrike() {
    this._capture();
    const s = this.strike;
    s.dir.copy(this.chamberDir);
    s.charge = this.charge;
    s.line = this.line;
    // The cut begins where the sword physically is — its momentum included — so a barely
    // wound-up release is a short snap and a full windup a long arc.
    copyPose(s.start, this.target);
    s.start.pos.copy(this.actual.pos);
    cutFrame(s.dir, s.line, _fwd, _side);
    _dir.set(0, 1, 0).applyQuaternion(this.actual.quat);
    s.theta0 = clamp(Math.atan2(_dir.dot(_side), _dir.dot(_fwd)), 0.25, 2.6);
    const arc = (s.theta0 - THETA_END) / FULL_ARC;
    s.duration = lerp(TIMING.strikeLight, TIMING.strikeHeavy, this.charge) * clamp(Math.sqrt(arc), 0.65, 1);
    s.u = 0;
    this.swingId++;
    this._spent += COSTS.strikeBase + COSTS.strikeCharge * this.charge;
    this._enter(Action.STRIKE);
  }

  _startFeint() {
    this._capture();
    this._spent += COSTS.feint;
    this._enter(Action.FEINT);
  }

  _startRecover(hold, retract) {
    this._capture();
    this.holdTime = hold;
    this.retractTime = retract;
    this._enter(Action.RECOVER);
  }

  _startThrust() {
    this._capture();
    this.swingId++;
    this.deflected = false;
    this._spent += COSTS.thrust;
    this._enter(Action.THRUST);
  }

  _computeTarget() {
    const t = this.stateTime;
    const goal = this._scratch;
    switch (this.action) {
      case Action.GUARD:
        guardPose(this.guard, this.extension, this.target);
        break;
      case Action.CHAMBER:
        chamberPose(this.chamberDir, chamberDepth(this.charge), goal, this.line);
        blendPoses(this.from, goal, smoothstep(t / TIMING.chamberBlend), this.target);
        break;
      case Action.STRIKE:
        // Smoothstep progress: the blade accelerates out of the windup, peaks at impact,
        // and decelerates into the follow-through. The short blend absorbs the part of
        // the windup orientation that lies outside the cutting plane.
        strikePose(this.strike, smoothstep(this.strike.u), goal);
        blendPoses(this.from, goal, smoothstep(this.strike.u / 0.15), this.target);
        break;
      case Action.RECOVER:
        guardPose(this.guard, this.extension, goal);
        blendPoses(this.from, goal, smoothstep((t - this.holdTime) / this.retractTime), this.target);
        break;
      case Action.FEINT:
        guardPose(this.guard, this.extension, goal);
        blendPoses(this.from, goal, smoothstep(t / TIMING.feintTime), this.target);
        break;
      case Action.THRUST:
        thrustPose(this.guard, goal);
        blendPoses(this.from, goal, smoothstep(t / TIMING.thrustOut), this.target);
        break;
      case Action.STAGGER:
        // Hands sag, point drops: the guard is open until balance returns.
        guardPose(_drop.set(this.guard.x * 0.5, -0.72), 0.3, goal);
        goal.leanFwd = -0.05;
        blendPoses(this.from, goal, smoothstep(t / TIMING.staggerBlend), this.target);
        break;
    }
  }

  _updateGains() {
    Object.assign(this.gains, GAINS[this.action]);
    if (this.action === Action.STRIKE) {
      // A full windup recruits more of the body: more force, more torque.
      const k = 0.6 + 0.5 * this.strike.charge;
      this.gains.maxForce *= k;
      this.gains.maxTorque *= k;
    }
  }

  /** Name of the current guard or action, after the German longsword tradition. */
  get stanceName() {
    switch (this.action) {
      case Action.CHAMBER:
        return `Winding · ${cutName(this.chamberDir, this.line)}`;
      case Action.STRIKE:
        return cutName(this.strike.dir, this.strike.line);
      case Action.RECOVER:
        return this.deflected ? 'Deflected' : 'Recovering';
      case Action.FEINT:
        return 'Feint';
      case Action.THRUST:
        return 'Stich (thrust)';
      case Action.STAGGER:
        return 'Staggered';
      default:
        break;
    }
    const { y } = this.guard;
    if (y > 0.45) return 'Ochs';
    if (y < -0.7) return 'Alber';
    if (this.extension > 0.75) return 'Langort';
    if (y < -0.2) return 'Pflug';
    return 'Mittelhut';
  }
}

/** Oberhau / Mittelhau / Unterhau, the side the cut comes from, and a high line. */
export function cutName(dir, line = 0) {
  const height = dir.y > 0.45 ? 'Oberhau' : dir.y < -0.45 ? 'Unterhau' : 'Mittelhau';
  const side = dir.x > 0.3 ? ' from the right' : dir.x < -0.3 ? ' from the left' : '';
  const high = line > 0.5 && height === 'Mittelhau' ? 'High ' : '';
  return high + height + side;
}

/**
 * The line a cut travels on, from where the hands were when the windup began: hands
 * clearly raised (above the ready guard) → high line, up to head height; hands dropped
 * below a relaxed Pflug → low line; anything in between → the middle line.
 */
export function cutLine(guardY) {
  if (guardY > HIGH_LINE_FROM) return clamp((guardY - HIGH_LINE_FROM) / 0.45, 0, 1);
  if (guardY < LOW_LINE_FROM) return clamp((guardY - LOW_LINE_FROM) / 0.9, -0.6, 0);
  return 0;
}
