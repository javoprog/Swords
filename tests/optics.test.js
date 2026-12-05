import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix4, PerspectiveCamera, Vector3 } from 'three';
import {
  BLUR,
  adaptLuminance,
  barrelSourceUV,
  blurResponse,
  exposureFor,
  screenVelocity,
  shutterScale,
  verticalFov,
} from '../src/render/opticsMath.js';

const W = 1920;
const H = 1080;

function mvp(camera, model = new Matrix4()) {
  camera.updateMatrixWorld();
  return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(model);
}

function makeCamera() {
  const cam = new PerspectiveCamera(60, W / H, 0.05, 400);
  cam.position.set(0, 1.5, 0);
  cam.lookAt(0, 1.5, -1);
  cam.updateProjectionMatrix();
  return cam;
}

test('velocity projection: still object and still camera give zero motion', () => {
  const cam = makeCamera();
  const m = mvp(cam);
  const v = screenVelocity(new Vector3(0.3, 1.2, -3), m, m, W, H);
  assert.equal(v.length(), 0);
});

test('velocity projection: a moving object matches the pinhole model in pixels', () => {
  const cam = makeCamera();
  const focal = H / 2 / Math.tan((60 * Math.PI) / 360); // px per unit at unit depth
  const prev = mvp(cam);
  const curr = mvp(cam, new Matrix4().makeTranslation(0.1, 0, 0)); // object moved 10 cm right
  const point = new Vector3(0, 1.5, -2); // 2 m in front, on the axis
  const v = screenVelocity(point, curr, prev, W, H);
  assert.ok(Math.abs(v.x - (0.1 / 2) * focal) < 0.01, `vx=${v.x} expected ${(0.05 * focal).toFixed(2)}`);
  assert.ok(Math.abs(v.y) < 1e-6);
});

test('velocity projection: camera rotation alone moves static geometry', () => {
  const cam = makeCamera();
  const prev = mvp(cam);
  cam.rotateY(0.01); // a small yaw to the left
  const curr = mvp(cam);
  const focal = H / 2 / Math.tan((60 * Math.PI) / 360);
  const v = screenVelocity(new Vector3(0, 1.5, -10), curr, prev, W, H);
  assert.ok(Math.abs(Math.abs(v.x) - 0.01 * focal) < 0.05 * focal * 0.01 + 0.2, `camera blur ${v.x.toFixed(2)} px`);
  assert.ok(v.x > 0, 'yawing left sweeps the world right');
  // A point behind the camera never produces a bogus streak.
  assert.equal(screenVelocity(new Vector3(0, 1.5, 5), curr, prev, W, H).length(), 0);
});

test('shutter: streak length is independent of the display refresh rate', () => {
  const speedPx = 1200; // px/s across the screen
  const streaks = [30, 60, 144, 240].map((hz) => (speedPx / hz) * shutterScale(BLUR.shutter, 1 / hz));
  for (const s of streaks) assert.ok(Math.abs(s - speedPx * BLUR.shutter) < 1e-9);
});

test('readability response: guards stay crisp, cuts smear, nothing exceeds the clamp', () => {
  const { deadzone, maxStreak, knee } = BLUR;
  assert.equal(blurResponse(deadzone * 0.9, deadzone, maxStreak, knee), 0, 'dead zone');
  let last = 0;
  for (let len = 0; len < 2000; len += 3) {
    const r = blurResponse(len, deadzone, maxStreak, knee);
    assert.ok(r >= last - 1e-12 && r <= maxStreak, `monotonic and clamped at ${len}`);
    last = r;
  }
  // With the default shutter at 1080p, a ~5 m/s windup at 1.5 m streaks ~30 px raw …
  assert.ok(blurResponse(30, deadzone, maxStreak, knee) < 0.2 * maxStreak, 'slow windup stays readable');
  // … and a ~20 m/s cut ~120 px raw.
  assert.ok(blurResponse(120, deadzone, maxStreak, knee) > 0.85 * maxStreak, 'peak cut smears');
  // Quadratic onset: doubling a slow motion more than doubles its blur, so small motions
  // are suppressed proportionally harder than fast ones.
  const a = blurResponse(20, deadzone, maxStreak, knee);
  const b = blurResponse(40, deadzone, maxStreak, knee);
  assert.ok(b > 2.5 * a, 'slow motions are suppressed more than fast ones');
});

test('barrel distortion: corners stay corners (no black borders), centre is magnified', () => {
  for (const k of [0.04, 0.14, 0.3]) {
    for (const aspect of [16 / 9, 4 / 3, 21 / 9]) {
      const k2 = k * 0.45;
      for (const [u, v] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]) {
        const s = barrelSourceUV(u, v, aspect, k, k2);
        assert.ok(Math.abs(s.x - u) < 1e-9 && Math.abs(s.y - v) < 1e-9, 'corner maps to corner');
      }
      const c = barrelSourceUV(0.5, 0.5, aspect, k, k2);
      assert.ok(Math.abs(c.x - 0.5) < 1e-12 && Math.abs(c.y - 0.5) < 1e-12);
      // Every output pixel samples inside the source image.
      for (let i = 0; i <= 20; i++) {
        for (let j = 0; j <= 20; j++) {
          const s = barrelSourceUV(i / 20, j / 20, aspect, k, k2);
          assert.ok(s.x >= -1e-9 && s.x <= 1 + 1e-9 && s.y >= -1e-9 && s.y <= 1 + 1e-9);
        }
      }
      // Radial mapping is monotonic, and near the centre it magnifies (samples closer in).
      let lastR = -1;
      for (let i = 0; i <= 50; i++) {
        const u = 0.5 + (i / 50) * 0.5;
        const r = barrelSourceUV(u, 0.5, aspect, k, k2).x - 0.5;
        assert.ok(r > lastR);
        lastR = r;
      }
      assert.ok(barrelSourceUV(0.55, 0.5, aspect, k, k2).x - 0.5 < 0.05);
    }
  }
});

test('auto-exposure: eye-like adaptation, brighter faster than darker, stable at any dt', () => {
  let l = 0.2;
  for (let i = 0; i < 600; i++) l = adaptLuminance(l, 1.0, 1 / 60, 2.6, 1.4);
  assert.ok(Math.abs(l - 1) < 1e-3, 'converges');
  const up = adaptLuminance(0.2, 1.0, 0.1, 2.6, 1.4) - 0.2;
  const down = 1.0 - adaptLuminance(1.0, 0.2, 0.1, 2.6, 1.4);
  assert.ok(up > down, 'adapts to brightness faster than to darkness');
  const huge = adaptLuminance(0.2, 1.0, 100, 2.6, 1.4);
  assert.ok(huge <= 1.0 && huge > 0.999, 'never overshoots, even on a long hitch');
  assert.equal(exposureFor(10, 0.32, 0.6, 1.75), 0.6);
  assert.equal(exposureFor(0.01, 0.32, 0.6, 1.75), 1.75);
  assert.ok(Math.abs(exposureFor(0.32, 0.32, 0.6, 1.75) - 1) < 1e-12);
});

test('horizontal FOV converts to the vertical FOV three.js expects', () => {
  assert.ok(Math.abs(verticalFov(90, 1) - 90) < 1e-9);
  const v = verticalFov(102, 16 / 9);
  assert.ok(Math.abs(v - 69.6) < 0.2, `102° horizontal at 16:9 → ${v.toFixed(2)}° vertical`);
  assert.ok(verticalFov(98, 16 / 9) < verticalFov(105, 16 / 9));
});
