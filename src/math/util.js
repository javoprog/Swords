// Small, allocation-free math helpers shared by simulation and presentation code.

export const TAU = Math.PI * 2;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(t) {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

export function smootherstep(t) {
  t = clamp(t, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Frame-rate independent blend factor for exponential smoothing toward a target. */
export function damp(rate, dt) {
  return 1 - Math.exp(-rate * dt);
}

/** Wrap an angle to [-PI, PI). */
export function wrapAngle(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/** Interpolate angles along the shortest arc. */
export function lerpAngle(a, b, t) {
  return a + wrapAngle(b - a) * t;
}

export function moveToward(value, target, maxDelta) {
  const d = target - value;
  return Math.abs(d) <= maxDelta ? target : value + Math.sign(d) * maxDelta;
}

/** Clamp a Vector2-like into a disc of the given radius, in place. */
export function clampToDisc(v, radius = 1) {
  const len = Math.hypot(v.x, v.y);
  if (len > radius) {
    v.x *= radius / len;
    v.y *= radius / len;
  }
  return v;
}

/** Symmetric dead zone that rescales the live range back to [0, 1]. */
export function deadZone(v, dz = 0.15) {
  const a = Math.abs(v);
  return a < dz ? 0 : Math.sign(v) * ((a - dz) / (1 - dz));
}

/**
 * Deterministic PRNG (mulberry32). Simulation code never touches Math.random so that
 * lockstep networking and replays stay possible in later steps.
 */
export function createRng(seed) {
  let s = seed >>> 0;
  const rng = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // The whole generator state is one 32-bit word, so snapshots can save and restore it.
  rng.getState = () => s;
  rng.setState = (state) => {
    s = state >>> 0;
  };
  return rng;
}
