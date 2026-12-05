import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import {
  ZONES,
  bladeLeverage,
  classifyStrike,
  contactArm,
  impactDamage,
  isLethal,
} from '../src/combat/impact.js';
import { SWORD } from '../src/warrior/Longsword.js';

const AXIS = new Vector3(0, 1, 0); // down the blade
const EDGE = new Vector3(1, 0, 0); // true edge
const FLAT = new Vector3(0, 0, 1);

test('leverage: strong against weak wins, even contacts are even', () => {
  const forte = contactArm('blade', 0.1);
  const middle = contactArm('blade', 0.5);
  const foible = contactArm('blade', 0.9);
  assert.ok(forte < middle && middle < foible);
  assert.ok(bladeLeverage(forte, foible) > 0.75, 'forte on foible dominates');
  assert.ok(bladeLeverage(foible, forte) < 0.25, 'foible on forte is overpowered');
  assert.equal(bladeLeverage(middle, middle), 0.5);
  // Symmetric: what one side gains the other loses.
  for (const [a, b] of [
    [0.2, 0.7],
    [0.9, 0.3],
    [0.5, 0.55],
  ]) {
    const la = bladeLeverage(contactArm('blade', a), contactArm('blade', b));
    const lb = bladeLeverage(contactArm('blade', b), contactArm('blade', a));
    assert.ok(Math.abs(la + lb - 1) < 1e-12);
  }
});

test('leverage: a catch on the crossguard beats anything on the blade', () => {
  const guard = contactArm('guard', 0.5);
  assert.ok(Math.abs(guard - SWORD.guardY) < 1e-12);
  assert.ok(bladeLeverage(guard, contactArm('blade', 0)) > 0.5);
  assert.ok(bladeLeverage(guard, contactArm('blade', 0.6)) > 0.8);
  // Monotonic along the blade.
  let last = 1;
  for (let s = 0; s <= 1.0001; s += 0.1) {
    const l = bladeLeverage(contactArm('blade', s), contactArm('blade', 0.5));
    assert.ok(l <= last + 1e-12);
    last = l;
  }
});

test('classification: edge cut, flat slap and point thrust', () => {
  const cut = classifyStrike(AXIS, EDGE, new Vector3(15, 0, 0), 0.6);
  assert.equal(cut.kind, 'cut');
  assert.ok(cut.alignment > 0.99);

  const falseEdge = classifyStrike(AXIS, EDGE, new Vector3(-15, 0, 0), 0.6);
  assert.equal(falseEdge.kind, 'cut', 'the false edge cuts too');

  const slap = classifyStrike(AXIS, EDGE, new Vector3(0, 0, 15), 0.6);
  assert.equal(slap.kind, 'slap');
  assert.ok(slap.alignment < 0.01);

  const thrust = classifyStrike(AXIS, EDGE, new Vector3(0.5, 6, 0), 0.95);
  assert.equal(thrust.kind, 'thrust');
  assert.ok(thrust.alignment > 0.99);

  const pommelStrike = classifyStrike(AXIS, EDGE, new Vector3(0, 6, 0), 0.3);
  assert.notEqual(pommelStrike.kind, 'thrust', 'the point is the only part that thrusts');
});

test('damage: edge beats flat, speed matters, anatomy matters', () => {
  const v = 18;
  const edge = impactDamage('cut', 1, v, 'torso');
  const flat = impactDamage('slap', 0, v, 'torso');
  assert.ok(edge > 3 * flat, `edge ${edge} vs flat ${flat}`);
  assert.ok(impactDamage('cut', 1, 22, 'torso') > impactDamage('cut', 1, 12, 'torso'));
  assert.equal(impactDamage('cut', 1, 4, 'torso'), 0, 'too slow to wound');
  assert.ok(impactDamage('cut', 1, v, 'head') > impactDamage('cut', 1, v, 'torso'));
  assert.ok(impactDamage('cut', 1, v, 'torso') > impactDamage('cut', 1, v, 'forearm'));
  for (const zone of Object.keys(ZONES)) assert.ok(impactDamage('cut', 1, v, zone) > 0);
});

test('lethality: a full cut to the head kills, the same cut to an arm does not', () => {
  const full = impactDamage('cut', 0.95, 22, 'head');
  assert.ok(isLethal('head', full));
  assert.ok(!isLethal('forearm', impactDamage('cut', 0.95, 22, 'forearm')));
  assert.ok(!isLethal('torso', impactDamage('cut', 0.95, 10, 'torso')), 'a light torso cut is a wound, not a kill');
  assert.ok(isLethal('torso', impactDamage('cut', 1, 24, 'torso')));
  const thrust = impactDamage('thrust', 1, 6, 'torso');
  assert.ok(thrust > 40, `a committed thrust is serious (${thrust.toFixed(0)})`);
  assert.equal(impactDamage('touch', 0, 10, 'head'), 0);
  assert.ok(FLAT); // (flat axis kept for symmetry with the edge axis)
});
