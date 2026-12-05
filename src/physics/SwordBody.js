import { Quaternion, Vector3 } from 'three';
import { damp } from '../math/util.js';

const GRAVITY = 9.81;

const _qa = new Quaternion();
const _qb = new Quaternion();
const _err = new Vector3();
const _force = new Vector3();
const _alpha = new Vector3();
const _local = new Vector3();
const _r = new Vector3();
const _tau = new Vector3();
const _tmp = new Vector3();
const _axis = new Vector3();

/**
 * Rotation vector (axis · angle, world frame) that rotates `from` onto `to` along the
 * shortest arc: q_err = to · from⁻¹.
 */
export function rotationError(from, to, out) {
  _qa.copy(from).invert();
  _qb.copy(to).multiply(_qa);
  if (_qb.w < 0) {
    _qb.x = -_qb.x;
    _qb.y = -_qb.y;
    _qb.z = -_qb.z;
    _qb.w = -_qb.w;
  }
  const s = Math.hypot(_qb.x, _qb.y, _qb.z);
  if (s < 1e-9) return out.set(2 * _qb.x, 2 * _qb.y, 2 * _qb.z);
  const angle = 2 * Math.atan2(s, _qb.w);
  return out.set(_qb.x, _qb.y, _qb.z).multiplyScalar(angle / s);
}

/** Exact integration of a world-frame angular velocity over dt. */
export function integrateQuaternion(q, omega, dt) {
  const w = omega.length();
  const angle = w * dt;
  if (angle > 1e-12) {
    _axis.copy(omega).multiplyScalar(1 / w);
    _qa.setFromAxisAngle(_axis, angle);
    q.premultiply(_qa).normalize();
  }
  return q;
}

export const DEFAULT_GAINS = Object.freeze({
  linFreq: 3.2,
  linDamp: 0.95,
  angFreq: 3.0,
  angDamp: 0.95,
  maxForce: 380,
  maxTorque: 42,
});

/**
 * The sword (plus the share of hands and forearms that move with it) as a rigid body,
 * driven toward a target pose by a torque- and force-limited PD controller standing in
 * for the arm muscles.
 *
 * Because the muscle budget is finite the blade carries real momentum: heavy cuts lag
 * the intent, overshoot into the follow-through and cannot reverse instantly, which is
 * where the weight in the animation comes from. Gravity acts on the blade's centre of
 * mass; the arms only compensate part of it, so a relaxed guard settles slightly.
 *
 * Frame convention: origin at the grip centre, +Y toward the tip, +X the true edge.
 */
export class SwordBody {
  constructor({
    mass = 3,
    inertia = new Vector3(0.3, 0.006, 0.3),
    com = new Vector3(0, 0.2, 0),
    gravityCompensation = 0.85,
    gains = DEFAULT_GAINS,
  } = {}) {
    this.mass = mass;
    this.inertia = inertia.clone(); // diagonal, local frame
    this.com = com.clone(); // local frame
    this.gravityCompensation = gravityCompensation;

    this.position = new Vector3();
    this.quaternion = new Quaternion();
    this.velocity = new Vector3();
    this.angularVelocity = new Vector3();
    this.acceleration = new Vector3();
    this.angularAcceleration = new Vector3();

    this.target = {
      position: new Vector3(),
      quaternion: new Quaternion(),
      velocity: new Vector3(),
      angularVelocity: new Vector3(),
    };
    this._prevTargetPos = new Vector3();
    this._prevTargetQuat = new Quaternion();
    this._hasPrevTarget = false;

    this.gains = { ...gains };
    this.gainsTarget = { ...gains };
    this.gainBlendRate = 18;
    this.maxFeedforwardLinear = 12; // m/s
    this.maxFeedforwardAngular = 32; // rad/s

    /** Force utilisation 0..1 of the last step (how hard the arms are working). */
    this.effort = 0;
  }

  teleport(position, quaternion) {
    this.position.copy(position);
    this.quaternion.copy(quaternion).normalize();
    this.velocity.set(0, 0, 0);
    this.angularVelocity.set(0, 0, 0);
    this.target.position.copy(position);
    this.target.quaternion.copy(this.quaternion);
    this.target.velocity.set(0, 0, 0);
    this.target.angularVelocity.set(0, 0, 0);
    this._prevTargetPos.copy(position);
    this._prevTargetQuat.copy(this.quaternion);
    this._hasPrevTarget = true;
  }

  /** Set the pose the muscles aim for; target velocities are derived by differencing. */
  setTarget(position, quaternion, dt) {
    const t = this.target;
    t.position.copy(position);
    t.quaternion.copy(quaternion);
    if (this._hasPrevTarget && dt > 0) {
      _tmp.subVectors(position, this._prevTargetPos).multiplyScalar(1 / dt);
      if (_tmp.length() > this.maxFeedforwardLinear) _tmp.setLength(this.maxFeedforwardLinear);
      t.velocity.lerp(_tmp, 0.5);
      rotationError(this._prevTargetQuat, quaternion, _tmp).multiplyScalar(1 / dt);
      if (_tmp.length() > this.maxFeedforwardAngular) _tmp.setLength(this.maxFeedforwardAngular);
      t.angularVelocity.lerp(_tmp, 0.5);
    }
    this._prevTargetPos.copy(position);
    this._prevTargetQuat.copy(quaternion);
    this._hasPrevTarget = true;
  }

  setGainsTarget(gains) {
    Object.assign(this.gainsTarget, gains);
  }

  step(dt) {
    const g = this.gains;
    const gt = this.gainsTarget;
    const blend = damp(this.gainBlendRate, dt);
    for (const key in gt) g[key] += (gt[key] - g[key]) * blend;

    const m = this.mass;
    const t = this.target;

    // ---- Linear: F = k(x* − x) + c(v* − v), muscles carry part of the weight. ----
    const wl = 2 * Math.PI * g.linFreq;
    const kl = m * wl * wl;
    const cl = 2 * g.linDamp * m * wl;
    _force.subVectors(t.position, this.position).multiplyScalar(kl);
    _tmp.subVectors(t.velocity, this.velocity).multiplyScalar(cl);
    _force.add(_tmp);
    _force.y += m * GRAVITY * this.gravityCompensation;
    const fLen = _force.length();
    this.effort = Math.min(1, fLen / g.maxForce);
    if (fLen > g.maxForce) _force.multiplyScalar(g.maxForce / fLen);

    this.acceleration.copy(_force).multiplyScalar(1 / m);
    this.acceleration.y -= GRAVITY;
    this.velocity.addScaledVector(this.acceleration, dt);
    this.position.addScaledVector(this.velocity, dt);

    // ---- Angular: desired acceleration, then limited by the torque the arms can make. ----
    const wa = 2 * Math.PI * g.angFreq;
    rotationError(this.quaternion, t.quaternion, _err);
    _alpha.copy(_err).multiplyScalar(wa * wa);
    _tmp.subVectors(t.angularVelocity, this.angularVelocity).multiplyScalar(2 * g.angDamp * wa);
    _alpha.add(_tmp);

    // τ = R · (I ⊙ (Rᵀ · α)); a long blade is cheap to roll and expensive to swing.
    _qa.copy(this.quaternion).invert();
    _local.copy(_alpha).applyQuaternion(_qa).multiply(this.inertia);
    const tauLen = _local.length();
    if (tauLen > g.maxTorque) _alpha.multiplyScalar(g.maxTorque / tauLen);

    // Uncompensated share of the blade's weight acting about the grip.
    _r.copy(this.com).applyQuaternion(this.quaternion);
    _tmp.set(0, -m * GRAVITY * (1 - this.gravityCompensation), 0);
    _tau.crossVectors(_r, _tmp);
    _local.copy(_tau).applyQuaternion(_qa).divide(this.inertia).applyQuaternion(this.quaternion);
    _alpha.add(_local);

    this.angularAcceleration.copy(_alpha);
    this.angularVelocity.addScaledVector(_alpha, dt);
    integrateQuaternion(this.quaternion, this.angularVelocity, dt);
  }

  /**
   * Position-based constraint correction: shift the body by `delta` and remove any
   * velocity that points back into the constraint.
   */
  applyCorrection(delta) {
    this.position.add(delta);
    const len = delta.length();
    if (len > 1e-9) {
      _tmp.copy(delta).multiplyScalar(1 / len);
      const vn = this.velocity.dot(_tmp);
      if (vn < 0) this.velocity.addScaledVector(_tmp, -vn);
    }
  }

  pointWorld(localPoint, out) {
    return out.copy(localPoint).applyQuaternion(this.quaternion).add(this.position);
  }

  pointVelocity(localPoint, out) {
    _r.copy(localPoint).applyQuaternion(this.quaternion);
    return out.crossVectors(this.angularVelocity, _r).add(this.velocity);
  }
}
