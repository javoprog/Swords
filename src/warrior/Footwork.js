import { Vector3 } from 'three';
import { clamp, lerpAngle, smoothstep, wrapAngle } from '../math/util.js';
import { FLAT_TERRAIN } from '../world/terrain.js';

/**
 * Bladed fencing stance in body space (x = right, z = back, metres; yaw = toe-out in
 * radians, positive turns the toes left). Left foot leads, right foot trails turned out.
 */
export const STANCE = Object.freeze([
  { x: -0.14, z: -0.22, yaw: 0.15 },
  { x: 0.16, z: 0.25, yaw: -0.6 },
]);

const _home = new Vector3();
const _lead = new Vector3();
const _n = new Vector3();

/** sin(atan(g)): a slope (rise per metre) as a tilt angle, without trig (deterministic). */
const tilt = (g) => g / Math.sqrt(1 + g * g);

function createFoot() {
  return {
    pos: new Vector3(),
    yaw: 0,
    lift: 0,
    pitch: 0,
    roll: 0,
    stepping: false,
    t: 0,
    duration: 0.25,
    height: 0.07,
    from: new Vector3(),
    to: new Vector3(),
    fromYaw: 0,
    toYaw: 0,
  };
}

/**
 * Procedural foot planting on the terrain. Feet stay locked to the ground until the body
 * has moved or turned far enough away from where a foot belongs, then that foot steps —
 * one at a time, with a short overlap at speed (and a quicker cadence when running) — to
 * a landing spot predicted from the current velocity. Every foot sits on the terrain
 * height under it and is pitched and rolled to the slope.
 */
export class Footwork {
  constructor(terrain = FLAT_TERRAIN) {
    this.terrain = terrain;
    this.feet = [createFoot(), createFoot()];
    this.bob = 0;
    /** Feet that touched down during the last update (for footfall effects). */
    this.landed = [];
  }

  /** World-space home of foot `i`; returns the home yaw. */
  home(i, rootPos, yaw, crouch, lead, out) {
    const s = STANCE[i];
    const x = s.x * (1 + 0.35 * crouch);
    const z = s.z * (1 + 0.3 * crouch);
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    out.set(rootPos.x + x * c + z * sn, 0, rootPos.z - x * sn + z * c);
    if (lead) out.add(lead);
    out.y = this.terrain.height(out.x, out.z);
    return yaw + s.yaw;
  }

  reset(rootPos, yaw, crouch = 0) {
    this.feet.forEach((f, i) => {
      f.yaw = this.home(i, rootPos, yaw, crouch, null, f.pos);
      f.stepping = false;
      f.lift = 0;
      f.t = 0;
      this._settle(f, 0);
    });
    this.bob = 0;
  }

  /** Pitch and roll a foot to the ground under it (plus the step's own heel-toe pitch). */
  _settle(f, stepPitch) {
    this.terrain.normal(f.pos.x, f.pos.z, _n);
    const c = Math.cos(f.yaw);
    const s = Math.sin(f.yaw);
    const ny = Math.max(_n.y, 0.2);
    // Height gradient = (-nx, -nz) / ny; along the toes (-sin, -cos) and to the right (cos, -sin).
    const along = (_n.x * s + _n.z * c) / ny;
    const across = (-_n.x * c + _n.z * s) / ny;
    f.pitch = stepPitch + tilt(along);
    f.roll = tilt(across);
  }

  update(dt, rootPos, yaw, velocity, crouch) {
    const speed = Math.hypot(velocity.x, velocity.z);
    // Quicker cadence with speed: a walk takes ~0.22 s steps, a run ~0.13 s.
    const duration = clamp(0.32 - speed * 0.06, 0.13, 0.3);
    _lead.set(velocity.x, 0, velocity.z).multiplyScalar(duration * 0.9);

    // Advance steps in flight. Their landing spot keeps tracking the body.
    this.bob = 0;
    this.landed.length = 0;
    this.feet.forEach((f, i) => {
      if (!f.stepping) return;
      f.toYaw = this.home(i, rootPos, yaw, crouch, _lead, f.to);
      f.t += dt / f.duration;
      const t = Math.min(f.t, 1);
      const e = smoothstep(t);
      f.pos.lerpVectors(f.from, f.to, e);
      // Over a crest the straight line would dip into the hill: ride the ground.
      f.pos.y = Math.max(f.pos.y, this.terrain.height(f.pos.x, f.pos.z));
      f.yaw = lerpAngle(f.fromYaw, f.toYaw, e);
      f.lift = Math.sin(Math.PI * t) * f.height;
      // Heel peels off first, then the foot lands heel-down.
      this._settle(f, -Math.sin(2 * Math.PI * t) * 0.28);
      this.bob -= Math.sin(Math.PI * t) * (0.014 + Math.min(speed, 4.5) * 0.004);
      if (f.t >= 1) {
        this.landed.push(i);
        f.stepping = false;
        f.pos.copy(f.to);
        f.yaw = f.toYaw;
        f.lift = 0;
        this._settle(f, 0);
      }
    });

    // Pick the planted foot that is furthest from home and step it if it is too far.
    let best = -1;
    let bestError = 0;
    this.feet.forEach((f, i) => {
      if (f.stepping) return;
      const homeYaw = this.home(i, rootPos, yaw, crouch, _lead, _home);
      const error = Math.hypot(f.pos.x - _home.x, f.pos.z - _home.z) + Math.abs(wrapAngle(f.yaw - homeYaw)) * 0.2;
      if (error > bestError) {
        bestError = error;
        best = i;
      }
    });

    const threshold = speed > 0.08 ? 0.07 : 0.11;
    if (best >= 0 && bestError > threshold) {
      const other = this.feet[1 - best];
      if (!other.stepping || other.t > (speed > 2.4 ? 0.5 : 0.75)) {
        const f = this.feet[best];
        f.stepping = true;
        f.t = 0;
        f.duration = duration;
        f.height = 0.055 + Math.min(speed, 4.5) * 0.025;
        f.from.copy(f.pos);
        f.fromYaw = f.yaw;
        f.toYaw = this.home(best, rootPos, yaw, crouch, _lead, f.to);
      }
    }
  }

  writeTo(pose) {
    for (let i = 0; i < 2; i++) {
      const src = this.feet[i];
      const dst = pose.feet[i];
      dst.pos.copy(src.pos);
      dst.yaw = src.yaw;
      dst.lift = src.lift;
      dst.pitch = src.pitch;
      dst.roll = src.roll;
    }
    pose.bob = this.bob;
  }
}
