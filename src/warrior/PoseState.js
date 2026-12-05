import { Quaternion, Vector3 } from 'three';
import { lerp, lerpAngle } from '../math/util.js';

const SCALARS = [
  'crouch',
  'leanSide',
  'leanFwd',
  'twist',
  'shiftFwd',
  'bob',
  'breath',
  'headYaw',
  'headPitch',
];

function createFoot() {
  return { pos: new Vector3(), yaw: 0, lift: 0, pitch: 0, roll: 0 };
}

/**
 * Everything needed to pose a warrior, as plain numbers. The simulation writes one of
 * these per tick; rendering interpolates between the previous and current snapshot.
 * It is also the natural unit for network snapshots later on.
 */
export class PoseState {
  constructor() {
    this.rootPos = new Vector3();
    this.yaw = 0;
    for (const key of SCALARS) this[key] = 0;
    this.feet = [createFoot(), createFoot()];
    this.swordPos = new Vector3();
    this.swordQuat = new Quaternion();
  }

  copy(src) {
    this.rootPos.copy(src.rootPos);
    this.yaw = src.yaw;
    for (const key of SCALARS) this[key] = src[key];
    for (let i = 0; i < 2; i++) {
      const a = this.feet[i];
      const b = src.feet[i];
      a.pos.copy(b.pos);
      a.yaw = b.yaw;
      a.lift = b.lift;
      a.pitch = b.pitch;
      a.roll = b.roll;
    }
    this.swordPos.copy(src.swordPos);
    this.swordQuat.copy(src.swordQuat);
    return this;
  }

  /** this = interpolate(a, b, t) */
  interpolate(a, b, t) {
    this.rootPos.lerpVectors(a.rootPos, b.rootPos, t);
    this.yaw = lerpAngle(a.yaw, b.yaw, t);
    for (const key of SCALARS) this[key] = lerp(a[key], b[key], t);
    for (let i = 0; i < 2; i++) {
      const o = this.feet[i];
      const fa = a.feet[i];
      const fb = b.feet[i];
      o.pos.lerpVectors(fa.pos, fb.pos, t);
      o.yaw = lerpAngle(fa.yaw, fb.yaw, t);
      o.lift = lerp(fa.lift, fb.lift, t);
      o.pitch = lerp(fa.pitch, fb.pitch, t);
      o.roll = lerp(fa.roll, fb.roll, t);
    }
    this.swordPos.lerpVectors(a.swordPos, b.swordPos, t);
    this.swordQuat.slerpQuaternions(a.swordQuat, b.swordQuat, t);
    return this;
  }
}
