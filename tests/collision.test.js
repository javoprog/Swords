import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import {
  closestSegmentSegment,
  createClosest,
  createSweep,
  sweepSegments,
  sweepSteps,
} from '../src/physics/collision.js';

const DT = 1 / 120;
const BLADE_R = 0.012;
const R = BLADE_R * 2;

/** Segment moving rigidly: endpoints p, q translated by `velocity` over one tick. */
function translating(p, q, velocity) {
  return (t, a, b) => {
    a.copy(p).addScaledVector(velocity, t * DT);
    b.copy(q).addScaledVector(velocity, t * DT);
  };
}

const still = (p, q) => (t, a, b) => {
  a.copy(p);
  b.copy(q);
};

test('closest points: crossing, parallel and endpoint cases', () => {
  const out = createClosest();
  // Perpendicular segments crossing 0.1 apart.
  let d2 = closestSegmentSegment(new Vector3(-1, 0, 0), new Vector3(1, 0, 0), new Vector3(0, -1, 0.1), new Vector3(0, 1, 0.1), out);
  assert.ok(Math.abs(Math.sqrt(d2) - 0.1) < 1e-12);
  assert.ok(Math.abs(out.s - 0.5) < 1e-12 && Math.abs(out.t - 0.5) < 1e-12);
  // Parallel segments.
  d2 = closestSegmentSegment(new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0.5, 0.2, 0), new Vector3(2, 0.2, 0), out);
  assert.ok(Math.abs(Math.sqrt(d2) - 0.2) < 1e-12);
  // Closest at an endpoint.
  d2 = closestSegmentSegment(new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 1, 0), new Vector3(2, 3, 0), out);
  assert.ok(Math.abs(d2 - 2) < 1e-12);
  assert.equal(out.s, 1);
  assert.equal(out.t, 0);
});

test('no tunnelling: a blade crossing another at 25 m/s inside one tick is caught', () => {
  // Static vertical blade A; blade B horizontal, travelling 0.208 m in one tick — ten times
  // the contact distance — from one side of A to the other.
  const A = still(new Vector3(0, 0, 0), new Vector3(0, 1, 0));
  const vel = new Vector3(25, 0, 0);
  const B = translating(new Vector3(-0.1, 0.5, -0.5), new Vector3(-0.1, 0.5, 0.5), vel);
  const sweep = createSweep();

  // Discrete start/end checks alone see nothing:
  const p = new Vector3();
  const q = new Vector3();
  const a0 = new Vector3();
  const a1 = new Vector3();
  const cp = createClosest();
  A(0, a0, a1);
  for (const t of [0, 1]) {
    B(t, p, q);
    assert.ok(Math.sqrt(closestSegmentSegment(a0, a1, p, q, cp)) > R, 'test setup must straddle the blade');
  }

  for (const steps of [sweepSteps(25 * DT, R), 1, 2]) {
    const res = sweepSegments(A, B, R, steps, sweep);
    assert.ok(res.hit, `missed with ${steps} samples`);
    // Contact when B is one contact-distance short of A's axis: x = −R.
    const expected = (0.1 - R) / (25 * DT);
    assert.ok(Math.abs(res.t - expected) < 0.01, `t=${res.t} expected ${expected}`);
    assert.ok(res.normal.x < -0.99, 'normal points from A toward B, which approached from −x');
  }
});

test('no tunnelling even far beyond blade speeds (80 m/s, one sample)', () => {
  const A = still(new Vector3(0, 0, 0), new Vector3(0, 1, 0));
  const B = translating(new Vector3(-0.3, 0.4, -0.5), new Vector3(-0.3, 0.4, 0.5), new Vector3(80, 0, 0));
  const res = sweepSegments(A, B, R, 1, createSweep());
  assert.ok(res.hit, 'the crossing test must catch what sampling skipped');
});

test('a rotating blade (25 rad/s about its grip) cannot swing through a parry', () => {
  // A: a parrying blade lying along z, crossing the swing plane 0.67 m out from B's grip.
  const A = still(new Vector3(0.3, 0.6, -0.5), new Vector3(0.3, 0.6, 0.5));
  const grip = new Vector3();
  // One tick of a 25 rad/s swing (tip ≈ 26 m/s) that carries the blade past A.
  const crossing = -Math.asin(0.3 / Math.hypot(0.3, 0.6));
  const q0 = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), crossing + 12.5 * DT);
  const q1 = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), crossing - 12.5 * DT);
  const q = new Quaternion();
  const B = (t, a, b) => {
    q.slerpQuaternions(q0, q1, t);
    a.set(0, 0.135, 0).applyQuaternion(q).add(grip);
    b.set(0, 1.04, 0).applyQuaternion(q).add(grip);
  };
  const ends = createClosest();
  const a0 = new Vector3();
  const a1 = new Vector3();
  const b0 = new Vector3();
  const b1 = new Vector3();
  A(0, a0, a1);
  for (const t of [0, 1]) {
    B(t, b0, b1);
    assert.ok(Math.sqrt(closestSegmentSegment(a0, a1, b0, b1, ends)) > R, 'setup straddles the parry');
  }
  for (const steps of [sweepSteps(25 * DT * 1.04, R), 1]) {
    const res = sweepSegments(A, B, R, steps, createSweep());
    assert.ok(res.hit, `swung through with ${steps} samples`);
    assert.ok(res.u > 0.4 && res.u < 0.8, `contact lands along the blade (u=${res.u.toFixed(2)})`);
  }
});

test('near misses report their closest approach', () => {
  const A = still(new Vector3(0, 0, 0), new Vector3(0, 1, 0));
  const B = translating(new Vector3(-0.3, 1.1, -0.5), new Vector3(-0.3, 1.1, 0.5), new Vector3(60, 0, 0));
  const res = sweepSegments(A, B, R, sweepSteps(0.5, R), createSweep());
  assert.equal(res.hit, false, 'passes 10 cm above the tip');
  assert.ok(Math.abs(res.minDist - 0.1) < 0.01, `closest approach ${res.minDist}`);
});

test('sub-step count scales with travel', () => {
  assert.equal(sweepSteps(0, R), 1);
  assert.ok(sweepSteps(25 * DT, R) >= Math.ceil((25 * DT) / R));
  assert.equal(sweepSteps(100, R), 48);
});
