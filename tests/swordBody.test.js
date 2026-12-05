import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { SwordBody, integrateQuaternion, rotationError } from '../src/physics/SwordBody.js';
import { SWORD_PHYSICS } from '../src/warrior/Longsword.js';

const DT = 1 / 120;
const Y = new Vector3(0, 1, 0);
const X = new Vector3(1, 0, 0);

test('rotationError returns the shortest-arc rotation vector', () => {
  const from = new Quaternion();
  const to = new Quaternion().setFromAxisAngle(Y, 0.8);
  const e = rotationError(from, to, new Vector3());
  assert.ok(e.distanceTo(new Vector3(0, 0.8, 0)) < 1e-9);

  // 300° the long way is −60° the short way.
  const far = new Quaternion().setFromAxisAngle(Y, (300 * Math.PI) / 180);
  const s = rotationError(from, far, new Vector3());
  assert.ok(Math.abs(s.y + Math.PI / 3) < 1e-9);

  // q and −q are the same rotation: zero error.
  const neg = new Quaternion(-to.x, -to.y, -to.z, -to.w);
  assert.ok(rotationError(to, neg, new Vector3()).length() < 1e-9);
});

test('integrating the error vector over one second lands on the target', () => {
  const q = new Quaternion().setFromAxisAngle(X, 0.3);
  const target = new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, -0.2).normalize(), 1.9);
  const w = rotationError(q, target, new Vector3());
  for (let i = 0; i < 120; i++) integrateQuaternion(q, w, DT);
  assert.ok(q.angleTo(target) < 1e-6);
});

function settle(body, steps) {
  for (let i = 0; i < steps; i++) body.step(DT);
}

test('the driven body settles on its target pose', () => {
  const body = new SwordBody(SWORD_PHYSICS);
  body.teleport(new Vector3(0, 1.2, -0.4), new Quaternion());
  const pos = new Vector3(0.3, 1.5, -0.5);
  const quat = new Quaternion().setFromAxisAngle(new Vector3(1, 0.5, 0).normalize(), 1.4);
  body.setTarget(pos, quat, DT);
  body.target.velocity.set(0, 0, 0);
  body.target.angularVelocity.set(0, 0, 0);
  settle(body, 600);
  // Gravity is only 85% compensated, so a few millimetres of droop is expected and wanted.
  assert.ok(body.position.distanceTo(pos) < 0.01, `position error ${body.position.distanceTo(pos)}`);
  assert.ok(body.quaternion.angleTo(quat) < 0.05, `angle error ${body.quaternion.angleTo(quat)}`);
  assert.ok(body.velocity.length() < 1e-3 && body.angularVelocity.length() < 1e-3);
});

test('muscle limits bound acceleration, so heavy moves take time', () => {
  const body = new SwordBody(SWORD_PHYSICS);
  body.teleport(new Vector3(), new Quaternion());
  const limits = { linFreq: 6, linDamp: 0.6, angFreq: 6, angDamp: 0.6, maxForce: 300, maxTorque: 30 };
  Object.assign(body.gains, limits);
  body.setGainsTarget(limits);
  body.setTarget(new Vector3(5, 0, 0), new Quaternion().setFromAxisAngle(X, Math.PI * 0.9), DT);
  body.target.velocity.set(0, 0, 0);
  body.target.angularVelocity.set(0, 0, 0);

  const maxLinear = 300 / SWORD_PHYSICS.mass + 9.81 + 1e-6;
  for (let i = 0; i < 30; i++) {
    body.step(DT);
    assert.ok(body.acceleration.length() <= maxLinear, `linear accel ${body.acceleration.length()}`);
    // Torque about the swing axes is capped (plus the small uncompensated gravity term).
    assert.ok(body.angularAcceleration.length() <= 30 / SWORD_PHYSICS.inertia.x + 15);
  }
  // Starting from rest, distance is bounded by ½·a_max·t² (plus one step, since semi-implicit
  // Euler applies each velocity update before moving) — the target 5 m away is not reached.
  const n = 30;
  const aMax = 300 / SWORD_PHYSICS.mass;
  assert.ok(body.position.x <= 0.5 * aMax * DT * DT * n * (n + 1) + 1e-9);
  assert.ok(body.position.x < 5);
});

test('constraint corrections remove only velocity into the constraint', () => {
  const body = new SwordBody(SWORD_PHYSICS);
  body.teleport(new Vector3(0, 0, 0), new Quaternion());
  body.velocity.set(1, -2, 0);
  body.applyCorrection(new Vector3(0, 0.1, 0)); // e.g. pushed out of the ground
  assert.ok(body.position.distanceTo(new Vector3(0, 0.1, 0)) < 1e-12);
  assert.ok(body.velocity.distanceTo(new Vector3(1, 0, 0)) < 1e-12);
  body.velocity.set(0, 3, 0);
  body.applyCorrection(new Vector3(0, 0.1, 0));
  assert.ok(body.velocity.distanceTo(new Vector3(0, 3, 0)) < 1e-12, 'separating velocity is kept');
});
