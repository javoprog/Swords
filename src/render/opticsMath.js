import { Vector2, Vector4 } from 'three';

/**
 * The maths behind the first-person lens pipeline, in plain JavaScript. Each shader in
 * LensPipeline.js implements exactly these formulas (marked "mirrors …"); the tests
 * exercise them here, where they can be checked without a GPU.
 */

const _c = new Vector4();
const _p = new Vector4();

/**
 * Screen-space motion of a point between the previous and the current frame, in pixels.
 * `currMVP` / `prevMVP` are full model-view-projection matrices (object motion and camera
 * motion both included). Returns (0, 0) when the previous position was behind the camera.
 */
export function screenVelocity(localPoint, currMVP, prevMVP, width, height, out = new Vector2()) {
  _c.set(localPoint.x, localPoint.y, localPoint.z, 1).applyMatrix4(currMVP);
  _p.set(localPoint.x, localPoint.y, localPoint.z, 1).applyMatrix4(prevMVP);
  if (_c.w <= 1e-6 || _p.w <= 1e-6) return out.set(0, 0);
  return out.set(((_c.x / _c.w - _p.x / _p.w) * 0.5) * width, ((_c.y / _c.w - _p.y / _p.w) * 0.5) * height);
}

/**
 * Combat-readability response (mirrors the velocity shader): converts the streak a real
 * shutter would record (pixels) into the streak actually drawn.
 *  • below `deadzone` nothing blurs at all;
 *  • the onset is quadratic, so guard shifts and slow windups (well under `knee`) stay
 *    crisp while fast cuts (beyond `knee`) ramp up to the full streak;
 *  • it saturates softly at `maxStreak`, so even a blade a hand's width from the lens
 *    never smears into mush.
 */
export function blurResponse(lengthPx, deadzone, maxStreak, knee) {
  const r = Math.max(0, lengthPx - deadzone);
  if (r <= 0 || maxStreak <= 0) return 0;
  const x = r / knee;
  return maxStreak * (1 - Math.exp(-x * x));
}

/** Readability constants at 1080 lines (scaled with the render height). */
export const BLUR = Object.freeze({
  shutter: 1 / 90, // s — a body-worn-camera-like exposure, independent of display refresh
  deadzone: 2, // px
  knee: 70, // px
  maxStreak: 56, // px (blur radius = half of it)
  samples: 15,
});

/**
 * Shutter scaling (mirrors the velocity shader). The buffer measures motion since the
 * previous rendered frame; multiplying by shutter / frameTime converts it to the motion
 * during a fixed exposure, so the blur looks the same at 60, 144 or 240 Hz.
 */
export function shutterScale(shutterSeconds, frameSeconds) {
  return shutterSeconds / Math.max(frameSeconds, 1 / 1000);
}

/**
 * Barrel distortion with clean framing (mirrors the lens shader). Maps an output UV to
 * the source UV to sample. Radius is measured in aspect-corrected units; the polynomial
 * is renormalised so the image corners map exactly onto the source corners — the centre
 * is magnified and the edges compressed, and no black borders can appear.
 */
export function barrelSourceUV(u, v, aspect, k1, k2, out = new Vector2()) {
  const px = (u - 0.5) * aspect;
  const py = v - 0.5;
  const r2 = px * px + py * py;
  const cx = 0.5 * aspect;
  const rmax2 = cx * cx + 0.25;
  const fmax = 1 + k1 * rmax2 + k2 * rmax2 * rmax2;
  const f = (1 + k1 * r2 + k2 * r2 * r2) / fmax;
  return out.set((px * f) / aspect + 0.5, py * f + 0.5);
}

/**
 * Share of the source the lens keeps at the horizontal edge midpoint (≤ 1): the factor by
 * which barrel distortion with clean corners narrows the horizontal field of view.
 */
export function barrelEdgeScale(aspect, k1, k2) {
  const r2 = (0.5 * aspect) ** 2;
  const rmax2 = r2 + 0.25;
  return (1 + k1 * r2 + k2 * r2 * r2) / (1 + k1 * rmax2 + k2 * rmax2 * rmax2);
}

/**
 * Exposure adaptation (mirrors the adaptation shader): eye-like exponential approach to
 * the metered luminance, faster when it gets brighter than when it gets darker.
 */
export function adaptLuminance(previous, target, dt, rateUp, rateDown) {
  const rate = target > previous ? rateUp : rateDown;
  return previous + (target - previous) * (1 - Math.exp(-dt * rate));
}

/** Exposure from adapted luminance (mirrors the lens shader). */
export function exposureFor(adapted, key, min, max) {
  return Math.min(max, Math.max(min, key / Math.max(adapted, 1e-4)));
}

/** Horizontal FOV (degrees) → the vertical FOV three's PerspectiveCamera expects. */
export function verticalFov(horizontalDeg, aspect) {
  const h = (horizontalDeg * Math.PI) / 180;
  return (2 * Math.atan(Math.tan(h / 2) / aspect) * 180) / Math.PI;
}
