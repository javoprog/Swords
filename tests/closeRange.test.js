import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { BLADE_RADIUS, GUARD_RADIUS } from '../src/combat/impact.js';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { CONTROL, Match } from '../src/game/Match.js';
import { closestSegmentSegment, createClosest } from '../src/physics/collision.js';
import { SWORD, SWORD_POINTS } from '../src/warrior/Longsword.js';
import { FLAT_TERRAIN } from '../src/world/terrain.js';

const DT = 1 / 120;
const TRUNK = [0, 2, 3, 4, 5]; // head, chestL, chestR, abdomen, pelvis
const STEEL = [
  { kind: 'blade', a: new Vector3(0, SWORD.bladeStart, 0), b: SWORD_POINTS.tip, r: BLADE_RADIUS },
  { kind: 'guard', a: SWORD_POINTS.guardLeft, b: SWORD_POINTS.guardRight, r: GUARD_RADIUS },
  { kind: 'hilt', a: SWORD_POINTS.pommel, b: new Vector3(0, SWORD.guardY, 0), r: 0.022 },
];

const _closest = createClosest();
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _d = new Vector3();

/** Worst overlaps at the end of a tick, over every pair of standing fighters. */
function audit(m, worst) {
  const F = m.fighters;
  for (let i = 0; i < F.length; i++) {
    const A = F[i];
    if (A.down) continue;
    for (let j = 0; j < F.length; j++) {
      const B = F[j];
      if (i === j || B.down) continue;
      // Steel of A inside the body of B.
      if (A.armed) {
        for (const seg of STEEL) {
          A.body.pointWorld(seg.a, _a);
          A.body.pointWorld(seg.b, _b);
          for (const box of B.hitboxes.boxes) {
            const pen = box.r + seg.r - Math.sqrt(closestSegmentSegment(_a, _b, box.currA, box.currB, _closest));
            worst[seg.kind] = Math.max(worst[seg.kind], pen);
          }
        }
      }
      if (j < i) continue;
      // Blade through blade.
      if (A.armed && B.armed) {
        A.body.pointWorld(STEEL[0].a, _a);
        A.body.pointWorld(STEEL[0].b, _b);
        B.body.pointWorld(STEEL[0].a, _c);
        B.body.pointWorld(STEEL[0].b, _d);
        worst.steel = Math.max(worst.steel, 2 * BLADE_RADIUS - Math.sqrt(closestSegmentSegment(_a, _b, _c, _d, _closest)));
      }
      // Trunk through trunk, and standing distance.
      for (const ia of TRUNK) {
        for (const ib of TRUNK) {
          const x = A.hitboxes.boxes[ia];
          const y = B.hitboxes.boxes[ib];
          worst.trunk = Math.max(worst.trunk, x.r + y.r - Math.sqrt(closestSegmentSegment(x.currA, x.currB, y.currA, y.currB, _closest)));
        }
      }
      const pa = A.curr.rootPos;
      const pb = B.curr.rootPos;
      worst.apart = Math.min(worst.apart, Math.hypot(pa.x - pb.x, pa.z - pb.z));
    }
  }
}

const fresh = () => ({ blade: -1, guard: -1, hilt: -1, steel: -1, trunk: -1, apart: Infinity });

test('pressing into each other while cutting: no clipping at grappling distance', () => {
  const m = new Match({ enemies: 1, seed: 5, terrain: FLAT_TERRAIN, lockOn: true, control: [CONTROL.HUMAN, CONTROL.HUMAN] });
  const intents = [createIntent(), createIntent()];
  const worst = fresh();
  let hits = 0;
  let clashes = 0;
  for (let i = 0; i < 8 / DT; i++) {
    intents.forEach((it, side) => {
      // Both walk straight into the other, winding and cutting from changing angles.
      const t = i + side * 47;
      const k = t % 140;
      resetIntentEdges(it);
      it.crouch = 0.12;
      it.move.set(Math.sin(t * 0.02) * 0.3, 1);
      it.guardDelta.set(k < 25 ? Math.cos(t * 0.013) * 0.05 : 0, k < 25 ? Math.sin(t * 0.011) * 0.05 : 0);
      it.attack = k >= 25 && k < 70;
      it.thrust = t % 333 === 0;
    });
    m.tick(DT, () => intents[0], () => intents[1]);
    for (const e of m.events) {
      if (e.type === 'hit') hits++;
      if (e.type === 'clash') clashes++;
    }
    m.events.length = 0;
    audit(m, worst);
    if (m.player.down || m.partner.down) m.restart();
  }
  assert.ok(hits >= 3, `a real exchange (${hits} hits, ${clashes} clashes)`);
  assert.ok(worst.apart >= 0.85 - 1e-9, `bodies keep their ground (${worst.apart.toFixed(3)} m)`);
  assert.ok(worst.trunk <= 0, `trunks never overlap (${(worst.trunk * 100).toFixed(1)} cm)`);
  assert.ok(worst.hilt < 0.02 && worst.guard < 0.02, `cross and hilt stay out of bodies (${(worst.guard * 100).toFixed(1)} / ${(worst.hilt * 100).toFixed(1)} cm)`);
  assert.ok(worst.blade < 0.035, `no blade rests inside a body (worst ${(worst.blade * 100).toFixed(1)} cm)`);
  assert.ok(worst.steel < 2 * BLADE_RADIUS, `blades never pass through each other (${(worst.steel * 100).toFixed(1)} cm)`);
});

test('a resting blade wedged under a chin is pushed out of the body, not between head and neck', () => {
  const m = new Match({ enemies: 1, seed: 1, terrain: FLAT_TERRAIN, lockOn: true, control: [CONTROL.HUMAN, CONTROL.HUMAN] });
  m.setMode('passive');
  const it = createIntent();
  it.crouch = 0.12;
  for (let i = 0; i < 30; i++) m.tick(DT, () => it, () => it);
  m.events.length = 0;
  const [a, b] = m.fighters;
  // Lay a's blade flat across b's throat, between the head and neck capsules.
  const head = b.hitboxes.boxes[0];
  const neck = b.hitboxes.boxes[1];
  const throat = new Vector3().addVectors(head.currA, neck.currB).multiplyScalar(0.5);
  const side = new Vector3(Math.cos(b.curr.yaw), 0, -Math.sin(b.curr.yaw));
  const mid = (SWORD.bladeStart + SWORD.tipY) / 2;
  const body = a.body;
  body.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), side);
  body.position.copy(throat).addScaledVector(side, -mid);
  body.prevPosition.copy(body.position);
  body.prevQuaternion.copy(body.quaternion);
  body.velocity.set(0, 0, 0);
  body.angularVelocity.set(0, 0, 0);
  const worst = fresh();
  audit(m, worst);
  assert.ok(worst.blade > 0.05, 'the setup really puts the blade inside');
  m.pairs[0]._bladeClearance(a, b);
  const after = fresh();
  audit(m, after);
  assert.ok(after.blade < 0.012, `out in one tick (${(after.blade * 100).toFixed(1)} cm left)`);
});

test('a 1v3 melee on the battlefield: steel and bodies stay out of each other', () => {
  const m = new Match({ seed: 1, enemies: 3, difficulty: 'nightmare', control: [CONTROL.AI] });
  const worst = fresh();
  let exchanges = 0;
  for (let i = 0; i < 15 / DT; i++) {
    m.tick(DT);
    for (const e of m.events) if (e.type === 'hit' || e.type === 'clash') exchanges++;
    m.events.length = 0;
    audit(m, worst);
  }
  assert.ok(exchanges >= 5, `${exchanges} exchanges`);
  assert.ok(worst.apart >= 0.85 - 1e-9);
  assert.ok(worst.trunk <= 0);
  assert.ok(worst.hilt < 0.02 && worst.guard < 0.02);
  assert.ok(worst.blade < 0.04, `blade ${(worst.blade * 100).toFixed(1)} cm (a cut biting in for a tick at most)`);
  assert.ok(worst.steel < 2 * BLADE_RADIUS);
});
