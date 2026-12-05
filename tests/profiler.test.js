import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FrameProfiler, ema } from '../src/debug/FrameProfiler.js';

test('frame profiler: smoothed frame time, worst frame per second, sim ticks and per-pass CPU time', () => {
  let clock = 0;
  const p = new FrameProfiler(null, () => clock);
  p.setEnabled(true);
  for (let frame = 0; frame < 90; frame++) {
    p.beginFrame();
    for (let t = 0; t < 2; t++) p.addSim(0.4);
    p.begin('scene');
    clock += frame === 30 ? 9 : 3;
    p.end('scene');
    p.begin('lens');
    clock += 0.5;
    p.end('lens');
    p.endFrame(frame === 30 ? 0.05 : 1 / 60);
  }
  assert.ok(Math.abs(p.frameMs - 1000 / 60) < 0.5, `smoothed frame ${p.frameMs}`);
  assert.equal(p.worstMs, 50, 'the 50 ms hitch is reported as the worst of its second');
  assert.equal(p.ticks, 2);
  assert.ok(Math.abs(p.simMs - 0.8) < 1e-9);
  assert.ok(Math.abs(p.cpu.scene - 3) < 0.2 && Math.abs(p.cpu.lens - 0.5) < 1e-9);
  assert.deepEqual(p.order, ['scene', 'lens']);
  const lines = p.summary();
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^frame 16\.\d ms \(60 fps, worst 50\.0\) · sim 0\.80 ms \/ 2 ticks$/);
  assert.match(lines[1], /^cpu ms: scene 3\.\d\d · lens 0\.50$/);
});

test('frame profiler: free while disabled, robust to garbage samples', () => {
  let clock = 0;
  const p = new FrameProfiler(null, () => clock);
  p.begin('scene');
  clock += 5;
  p.end('scene');
  assert.deepEqual(p.cpu, {}, 'nothing recorded while the telemetry is closed');
  assert.equal(p.gpuTiming, false);
  assert.equal(ema(undefined, 4), 4);
  assert.equal(ema(4, NaN), 4);
  assert.equal(ema(NaN, 2), 2);
  assert.ok(Math.abs(ema(10, 20, 0.1) - 11) < 1e-12);
});
