import { Matrix4, Quaternion, Vector3 } from 'three';

const _dir = new Vector3();
const _bend = new Vector3();
const _x = new Vector3();
const _y = new Vector3();
const _z = new Vector3();
const _basis = new Matrix4();
const _parentQuat = new Quaternion();

export function createIKResult() {
  return {
    mid: new Vector3(), // elbow / knee
    end: new Vector3(), // wrist / ankle (equals the target when reachable)
    bendNormal: new Vector3(), // unit vector the middle joint pokes toward
    reached: false,
    distance: 0,
  };
}

/**
 * Analytical two-bone IK (law of cosines) in a single shared space.
 *
 * root   – position of the first joint (shoulder / hip)
 * target – desired end-effector position
 * pole   – a point the middle joint should bend toward
 * len1/2 – bone lengths
 *
 * Bone lengths are always preserved exactly. Out-of-range targets are clamped to the
 * reachable shell, and a pole that is colinear with the limb falls back to a stable
 * perpendicular so the solver never produces NaNs.
 */
export function solveTwoBone(root, target, pole, len1, len2, out) {
  _dir.subVectors(target, root);
  let dist = _dir.length();
  const maxReach = len1 + len2;
  const minReach = Math.abs(len1 - len2);

  out.distance = dist;
  out.reached = dist <= maxReach + 1e-9 && dist >= minReach - 1e-9;

  if (dist < 1e-9) {
    _dir.set(0, -1, 0);
    dist = 0;
  } else {
    _dir.multiplyScalar(1 / dist);
  }

  const eps = 1e-5 * maxReach;
  const d = Math.min(Math.max(dist, minReach + eps), maxReach - eps);

  // Bend direction: the part of (pole − root) perpendicular to the limb axis.
  _bend.subVectors(pole, root);
  _bend.addScaledVector(_dir, -_bend.dot(_dir));
  if (_bend.lengthSq() < 1e-12) {
    _bend.set(0, 0, 1).addScaledVector(_dir, -_dir.z);
    if (_bend.lengthSq() < 1e-12) _bend.set(1, 0, 0).addScaledVector(_dir, -_dir.x);
  }
  _bend.normalize();

  let cosA = (len1 * len1 + d * d - len2 * len2) / (2 * len1 * d);
  cosA = Math.min(1, Math.max(-1, cosA));
  const sinA = Math.sqrt(1 - cosA * cosA);

  out.mid.copy(root).addScaledVector(_dir, len1 * cosA).addScaledVector(_bend, len1 * sinA);
  out.end.copy(root).addScaledVector(_dir, d);
  out.bendNormal.copy(_bend);
  return out;
}

/**
 * World rotation whose local +Y points along `axis` and whose local +Z leans toward
 * `ref` (made orthogonal). Bones in this project point down their own +Y axis.
 */
export function quatFromYZ(axis, ref, out) {
  _y.copy(axis).normalize();
  _z.copy(ref).addScaledVector(_y, -ref.dot(_y));
  if (_z.lengthSq() < 1e-12) {
    _z.set(0, 0, 1).addScaledVector(_y, -_y.z);
    if (_z.lengthSq() < 1e-12) _z.set(1, 0, 0).addScaledVector(_y, -_y.x);
  }
  _z.normalize();
  _x.crossVectors(_y, _z);
  _basis.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_basis);
}

/**
 * World rotation whose local +Y points along `axis` and whose local +X leans toward
 * `ref`. Used for the sword: +Y runs down the blade, +X is the true (long) edge.
 */
export function quatFromYX(axis, ref, out) {
  _y.copy(axis).normalize();
  _x.copy(ref).addScaledVector(_y, -ref.dot(_y));
  if (_x.lengthSq() < 1e-12) {
    _x.set(1, 0, 0).addScaledVector(_y, -_y.x);
    if (_x.lengthSq() < 1e-12) _x.set(0, 0, 1).addScaledVector(_y, -_y.z);
  }
  _x.normalize();
  _z.crossVectors(_x, _y);
  _basis.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_basis);
}

/** Give `object` the world rotation `worldQuat`, accounting for its parent chain. */
export function setWorldQuaternion(object, worldQuat) {
  if (object.parent) {
    object.parent.getWorldQuaternion(_parentQuat);
    object.quaternion.copy(_parentQuat.invert().multiply(worldQuat));
  } else {
    object.quaternion.copy(worldQuat);
  }
}
