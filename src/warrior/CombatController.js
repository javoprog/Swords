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
 *     │                       │                   │           │
 *     │                     feint            feint (early)   attack: chain from the
 *     │                       ▼                   ▼           follow-through side
 *     └──thrust──▶ THRUST ──▶ FEINT ◀─────────────┘
 */

export const Action = Object.freeze({
  GUARD: 'guard',
  CHAMBER: 'chamber',
  STRIKE: 'strike',
  RECOVER: 'recover',
  FEINT: 'feint',
  THRUST: 'thrust',
});

/** Muscle profiles per action (frequency Hz, damping ratio, force N, torque N·m). */
export const GAINS = Object.freeze({
  guard: { linFreq: 3.2, linDamp: 0.95, angFreq: 3.0, angDamp: 0.95, maxForce: 380, maxTorque: 42 },
  chamber: { linFreq: 3.4, linDamp: 0.95, angFreq: 3.2, angDamp: 0.95, maxForce: 400, maxTorque: 40 },
  strike: { linFreq: 5.0, linDamp: 0.7, angFreq: 5.2, angDamp: 0.65, maxForce: 560, maxTorque: 72 },
  recover: { linFreq: 2.8, linDamp: 1.0, angFreq: 2.6, angDamp: 1.0, maxForce: 340, maxTorque: 38 },
  feint: { linFreq: 5.0, linDamp: 0.85, angFreq: 4.8, angDamp: 0.85, maxForce: 560, maxTorque: 75 },
  thrust: { linFreq: 5.2, linDamp: 0.75, angFreq: 4.6, angDamp: 0.9, maxForce: 620, maxTorque: 60 },
});

export const TIMING = Object.freeze({
  chargeTime: 0.6, // s to a full windup
  chamberBlend: 0.32, // s to draw the sword from the guard into the chamber
  chamberTurnRate: 10, // rad/s the windup can swing around the body
  strikeLight: 0.5, // s for the sweep of a barely charged cut
  strikeHeavy: 0.4, // s for the sweep of a fully charged cut
  feintWindow: 0.45, // fraction of the sweep before the cut is committed
  followHold: 0.1,
  recoverTime: 0.34,
  feintTime: 0.22,
  comboDelay: 0.06,
  thrustOut: 0.2,
  thrustHoldMax: 0.45,
  thrustBack: 0.26,
});

const FORWARD = new Vector3(0, 0, -1);
const UP = new Vector3(0, 1, 0);
const DEFAULT_CHAMBER = new Vector2(0.62, 0.55).normalize(); // above the right shoulder
const NEUTRAL_GUARD = new Vector2(0.15, -0.4); // relaxed Pflug
const GUARD_CENTRE = new Vector2(0.06, -0.15);
const THETA_END = -1.25; // blade angle at the end of the follow-through

const _dir = new Vector3();
const _edge = new Vector3();
const _aim = new Vector3();
const _side = new Vector3();
const _impact = new Vector3();
const _end = new Vector3();
const _p1 = new Vector3();
const _yawQ = new Quaternion();
const _v2 = new Vector2();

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

/** Blade direction at angle θ in the plane spanned by "forward" and the cut side. */
function bladeInPlane(theta, side, out) {
  return out.copy(FORWARD).multiplyScalar(Math.cos(theta)).addScaledVector(side, Math.sin(theta));
}

/** Where the blade sweeps to as θ decreases — the true edge leads the cut. */
function edgeInPlane(theta, side, out) {
  return out.copy(FORWARD).multiplyScalar(Math.sin(theta)).addScaledVector(side, -Math.cos(theta));
}

const chamberAngle = (depth) => lerp(1.75, 2.35, depth);
const chamberDepth = (charge) => 0.45 + 0.55 * smoothstep(charge);

/**
 * Guard: hands placed by the analog guard vector, point threatening the opponent's face.
 * Very low hands drop the point toward the ground (Alber); high hands angle it down (Ochs).
 */
export function guardPose(guard, extension, out) {
  const gx = guard.x;
  const gy = guard.y;
  out.pos.set(0.06 + gx * 0.3, -0.22 + gy * (gy >= 0 ? 0.42 : 0.34), -(0.3 + extension * 0.22));
  const aimY = 0.2 - Math.max(0, -gy - 0.5) * 2.6 - Math.max(0, gy - 0.4) * 0.5;
  _aim.set(-gx * 0.25, aimY, -2.4);
  _dir.subVectors(_aim, out.pos);
  _edge.set(-gx * 0.35, -1, 0.1);
  quatFromYX(_dir, _edge, out.quat);
  out.twist = -0.14 + gx * 0.12;
  out.leanFwd = 0.1 + extension * 0.08;
  out.shiftFwd = extension * 0.03;
  return out;
}

/** Windup: hands drawn to the chamber side, blade laid back along it, torso coiled. */
export function chamberPose(dir, depth, out) {
  const cx = dir.x;
  const cy = dir.y;
  out.pos.set(0.06 + cx * 0.27 * depth, -0.08 + cy * 0.25 * depth, -(0.24 - 0.05 * depth));
  _side.set(cx, cy + 0.12, 0).normalize();
  const theta = chamberAngle(depth);
  bladeInPlane(theta, _side, _dir);
  edgeInPlane(theta, _side, _edge);
  quatFromYX(_dir, _edge, out.quat);
  out.twist = -cx * (0.18 + 0.32 * depth) - 0.06;
  out.leanFwd = 0.06 - cy * 0.05 * depth;
  out.shiftFwd = -0.03 * depth;
  return out;
}

/** Unit vector of the cutting plane's side axis for a cut coming from `dir`. */
function cutSide(dir, out) {
  return out.set(dir.x, dir.y + 0.12, 0).normalize();
}

/** Full sweep of a maximal cut, chamber to follow-through, in radians. */
const FULL_ARC = 2.35 - THETA_END;

/**
 * Strike at eased progress e ∈ [0, 1]. It starts exactly where the windup had got to
 * (`strike.start`, `strike.theta0`), so a quick release is a short snap and a full
 * windup is a big committed arc. The hands follow a quadratic Bézier through the impact
 * point (arms extended on the centre line, at e = 0.5) to the follow-through on the
 * opposite side, while the blade sweeps through its cutting plane, true edge leading.
 */
export function strikePose(strike, e, out) {
  const { dir, charge, start, theta0 } = strike;
  const cx = dir.x;
  const cy = dir.y;
  _impact.set(0.03 - cx * 0.02, -0.14 + cy * 0.07, -(0.5 + 0.06 * charge));
  _end.set(0.06 - cx * 0.3, -0.2 - cy * 0.26, -0.32);
  _p1.copy(_impact).multiplyScalar(2).addScaledVector(start.pos, -0.5).addScaledVector(_end, -0.5);
  const a = (1 - e) * (1 - e);
  const b = 2 * (1 - e) * e;
  const c = e * e;
  out.pos.copy(start.pos).multiplyScalar(a).addScaledVector(_p1, b).addScaledVector(_end, c);

  const theta = e < 0.5 ? lerp(theta0, 0, e / 0.5) : lerp(0, THETA_END, (e - 0.5) / 0.5);
  cutSide(dir, _side);
  bladeInPlane(theta, _side, _dir);
  edgeInPlane(theta, _side, _edge);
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
    this.strike = { dir: new Vector2(), charge: 0, start: createSwordPose(), theta0: 0, duration: 0.4, u: 0 };
    this.reset();
  }

  reset() {
    this.action = Action.GUARD;
    this.stateTime = 0;
    this.guard.copy(NEUTRAL_GUARD);
    this.extension = 0.35;
    this.chamberVec.copy(DEFAULT_CHAMBER);
    this.chamberDir.copy(DEFAULT_CHAMBER);
    this.charge = 0;
    this.strike.u = 0;
    this.prevAttack = false;
    this.holdTime = TIMING.followHold;
    this.retractTime = TIMING.recoverTime;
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

  update(dt, intent) {
    this.stateTime += dt;
    const attackPressed = intent.attack && !this.prevAttack;
    this.prevAttack = intent.attack;

    if (this.action !== Action.CHAMBER) this._applyGuardInput(dt, intent);

    switch (this.action) {
      case Action.GUARD:
        if (attackPressed) this._startChamber(this._guardOffset(_v2));
        else if (intent.thrust) this._startThrust();
        break;

      case Action.CHAMBER:
        this._steerChamber(dt, intent);
        this.charge = Math.min(1, this.charge + dt / TIMING.chargeTime);
        if (intent.feint) this._startFeint();
        else if (!intent.attack) this._startStrike();
        break;

      case Action.STRIKE:
        this.strike.u = Math.min(1, this.strike.u + dt / this.strike.duration);
        if (intent.feint && this.strike.u < TIMING.feintWindow) this._startFeint();
        else if (this.strike.u >= 1) this._startRecover(TIMING.followHold, TIMING.recoverTime);
        break;

      case Action.RECOVER:
        if (this.stateTime > TIMING.comboDelay && attackPressed) this._startChamber(this._handsDirection(_v2));
        else if (this.stateTime > TIMING.comboDelay && intent.thrust) this._startThrust();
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
    else this.guard.add(intent.guardDelta);
    clampToDisc(this.guard);
    this.extension = clamp(this.extension + intent.extendDelta, 0, 1);
  }

  _steerChamber(dt, intent) {
    if (intent.guardAbsActive) {
      if (intent.guardAbs.length() > 0.35) this.chamberVec.copy(intent.guardAbs);
    } else {
      this.chamberVec.addScaledVector(intent.guardDelta, 1.3);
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
   * Guard displacement from the relaxed Pflug. A windup starts on the side the hands have
   * been moved to; from a neutral guard it starts over the right shoulder.
   */
  _guardOffset(out) {
    return out.subVectors(this.guard, NEUTRAL_GUARD);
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
  }

  _startStrike() {
    this._capture();
    const s = this.strike;
    s.dir.copy(this.chamberDir);
    s.charge = this.charge;
    // The cut begins where the sword physically is — its momentum included — so a barely
    // wound-up release is a short snap and a full windup a long arc.
    copyPose(s.start, this.target);
    s.start.pos.copy(this.actual.pos);
    cutSide(s.dir, _side);
    _dir.set(0, 1, 0).applyQuaternion(this.actual.quat);
    s.theta0 = clamp(Math.atan2(_dir.dot(_side), _dir.dot(FORWARD)), 0.25, 2.6);
    const arc = (s.theta0 - THETA_END) / FULL_ARC;
    s.duration = lerp(TIMING.strikeLight, TIMING.strikeHeavy, this.charge) * clamp(Math.sqrt(arc), 0.65, 1);
    s.u = 0;
    this._enter(Action.STRIKE);
  }

  _startFeint() {
    this._capture();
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
        chamberPose(this.chamberDir, chamberDepth(this.charge), goal);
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
        return `Winding · ${cutName(this.chamberDir)}`;
      case Action.STRIKE:
        return cutName(this.strike.dir);
      case Action.RECOVER:
        return 'Recovering';
      case Action.FEINT:
        return 'Feint';
      case Action.THRUST:
        return 'Stich (thrust)';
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

/** Oberhau / Mittelhau / Unterhau and the side the cut comes from. */
export function cutName(dir) {
  const height = dir.y > 0.45 ? 'Oberhau' : dir.y < -0.45 ? 'Unterhau' : 'Mittelhau';
  const side = dir.x > 0.3 ? ' from the right' : dir.x < -0.3 ? ' from the left' : '';
  return height + side;
}
