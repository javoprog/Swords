import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { createIKResult, quatFromYX, quatFromYZ, solveTwoBone } from '../src/ik/TwoBoneIK.js';
import { createRng } from '../src/math/util.js';

const EPS = 1e-6;
const L1 = 0.29;
const L2 = 0.27;

function randomUnit(rng) {
  const v = new Vector3(rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1);
  return v.lengthSq() < 1e-6 ? new Vector3(1, 0, 0) : v.normalize();
}

test('reachable targets are hit exactly with bone lengths preserved', () => {
  const rng = createRng(42);
  const out = createIKResult();
  for (let i = 0; i < 2000; i++) {
    const root = new Vector3(rng() - 0.5, rng() + 1, rng() - 0.5);
    const dist = Math.abs(L1 - L2) + 0.001 + rng() * (L1 + L2 - Math.abs(L1 - L2) - 0.002);
    const target = root.clone().addScaledVector(randomUnit(rng), dist);
    const pole = root.clone().add(randomUnit(rng));
    solveTwoBone(root, target, pole, L1, L2, out);

    assert.ok(out.reached);
    assert.ok(out.end.distanceTo(target) < 1e-4, `end misses target by ${out.end.distanceTo(target)}`);
    assert.ok(Math.abs(out.mid.distanceTo(root) - L1) < EPS);
    assert.ok(Math.abs(out.end.distanceTo(out.mid) - L2) < EPS);
  }
});

test('the middle joint bends toward the pole and stays in the pole plane', () => {
  const rng = createRng(7);
  const out = createIKResult();
  for (let i = 0; i < 500; i++) {
    const root = new Vector3();
    const target = randomUnit(rng).multiplyScalar(0.4);
    const pole = randomUnit(rng);
    const axis = target.clone().normalize();
    if (Math.abs(pole.dot(axis)) > 0.98) continue; // colinear pole has no preferred side
    solveTwoBone(root, target, pole, L1, L2, out);

    const poleSide = pole.clone().addScaledVector(axis, -pole.dot(axis));
    const midSide = out.mid.clone().addScaledVector(axis, -out.mid.dot(axis));
    assert.ok(poleSide.dot(midSide) > 0, 'elbow bends away from the pole');
    const normal = new Vector3().crossVectors(axis, poleSide).normalize();
    assert.ok(Math.abs(out.mid.dot(normal)) < 1e-6, 'elbow left the root–target–pole plane');
  }
});

test('out-of-reach targets extend the limb straight toward the target', () => {
  const out = createIKResult();
  const root = new Vector3(0, 1.4, 0);
  const target = new Vector3(0, 1.4, -2);
  solveTwoBone(root, target, new Vector3(0, 0, 0), L1, L2, out);
  assert.equal(out.reached, false);
  assert.ok(Math.abs(out.end.distanceTo(root) - (L1 + L2)) < 1e-4);
  const dir = target.clone().sub(root).normalize();
  assert.ok(out.end.clone().sub(root).normalize().dot(dir) > 0.999999);
  assert.ok(Math.abs(out.mid.distanceTo(root) - L1) < EPS);
});

test('degenerate inputs never produce NaN', () => {
  const out = createIKResult();
  const root = new Vector3(0, 1, 0);
  const cases = [
    [root.clone(), new Vector3(0, 5, 0)], // target on the root
    [new Vector3(0, 0.6, 0), new Vector3(0, -3, 0)], // pole colinear with the limb
    [new Vector3(0, 1.01, 0), new Vector3(0, 1.01, 0)], // target nearly on the root, pole on target
  ];
  for (const [target, pole] of cases) {
    solveTwoBone(root, target, pole, L1, L2, out);
    for (const v of [out.mid, out.end, out.bendNormal]) {
      assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
    }
    assert.ok(Math.abs(out.mid.distanceTo(root) - L1) < 1e-5);
    assert.ok(Math.abs(out.bendNormal.length() - 1) < 1e-6);
  }
});

test('basis helpers produce orthonormal rotations with the requested axes', () => {
  const rng = createRng(99);
  const q = new Quaternion();
  for (let i = 0; i < 500; i++) {
    const axis = randomUnit(rng);
    const ref = randomUnit(rng);
    if (Math.abs(axis.dot(ref)) > 0.99) continue;

    quatFromYZ(axis, ref, q);
    assert.ok(Math.abs(q.length() - 1) < 1e-9);
    assert.ok(new Vector3(0, 1, 0).applyQuaternion(q).distanceTo(axis) < 1e-6);
    const z = new Vector3(0, 0, 1).applyQuaternion(q);
    assert.ok(Math.abs(z.dot(axis)) < 1e-6);
    assert.ok(z.dot(ref) > 0);

    quatFromYX(axis, ref, q);
    assert.ok(new Vector3(0, 1, 0).applyQuaternion(q).distanceTo(axis) < 1e-6);
    const x = new Vector3(1, 0, 0).applyQuaternion(q);
    assert.ok(Math.abs(x.dot(axis)) < 1e-6);
    assert.ok(x.dot(ref) > 0);
  }
});
