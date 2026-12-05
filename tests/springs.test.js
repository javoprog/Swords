import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { JointSpring, Spring, Vec3Spring } from '../src/math/springs.js';

const DT = 1 / 120;

test('critically damped spring converges without overshoot', () => {
  const s = new Spring(0, 4, 1);
  s.target = 1;
  let max = 0;
  for (let i = 0; i < 240; i++) max = Math.max(max, s.step(DT));
  assert.ok(Math.abs(s.value - 1) < 1e-3, `ended at ${s.value}`);
  assert.ok(max <= 1 + 1e-9, `overshot to ${max}`);
});

test('under-damped spring overshoots and still settles', () => {
  const s = new Spring(0, 4, 0.3);
  s.target = 1;
  let max = 0;
  for (let i = 0; i < 600; i++) max = Math.max(max, s.step(DT));
  assert.ok(max > 1.2);
  assert.ok(Math.abs(s.value - 1) < 1e-3);
});

test('implicit integration stays stable with huge time steps', () => {
  const s = new Spring(0, 30, 0.2); // stiff and bouncy
  s.target = 1;
  for (let i = 0; i < 50; i++) {
    s.step(0.5);
    assert.ok(Number.isFinite(s.value) && Math.abs(s.value) < 10);
  }
  assert.ok(Math.abs(s.value - 1) < 0.05);
});

test('joint spring respects its limits and stops inelastically', () => {
  const j = new JointSpring({ frequency: 6, damping: 0.2, min: -0.5, max: 0.5 });
  j.target = 3;
  for (let i = 0; i < 300; i++) {
    j.step(DT);
    assert.ok(j.value <= 0.5 && j.value >= -0.5);
  }
  assert.equal(j.value, 0.5);
  j.target = -3;
  for (let i = 0; i < 300; i++) j.step(DT);
  assert.equal(j.value, -0.5);
  assert.equal(j.target, -3, 'requested target is preserved');
});

test('Vec3Spring converges on every axis', () => {
  const s = new Vec3Spring(new Vector3(), 3, 1);
  s.target.set(1, -2, 0.5);
  for (let i = 0; i < 400; i++) s.step(DT);
  assert.ok(s.value.distanceTo(s.target) < 1e-3);
});
