import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { Match } from '../src/game/Match.js';
import { closestSegmentSegment, createClosest } from '../src/physics/collision.js';
import { SWORD } from '../src/warrior/Longsword.js';

const DT = 1 / 120;
const cp = createClosest();
const dist = (p, a, b) => Math.sqrt(closestSegmentSegment(p, p, a, b, cp));

/** Two minutes-equivalent of sparring with crouches, leans, footwork and swings. */
function* sparring(seconds, seed = 4) {
  const m = new Match({ seed, mode: 'full' });
  const it = createIntent();
  for (let i = 0; i < seconds / DT; i++) {
    resetIntentEdges(it);
    it.crouch = 0.12 + 0.88 * (Math.sin(i * 0.004) > 0.6 ? 1 : 0);
    it.lean.set(Math.sin(i * 0.003), Math.sin(i * 0.0021) * 0.8);
    it.attack = i % 160 < 55;
    it.guardDelta.set(Math.sin(i * 0.05) * 0.02, Math.cos(i * 0.031) * 0.02);
    it.move.y = Math.sin(i * 0.002) * 0.6;
    it.move.x = Math.cos(i * 0.0017) * 0.4;
    m.tick(DT, () => it);
    m.events.length = 0;
    yield m;
  }
}

test('warriors stay low-poly: triangle and draw-call budget', () => {
  const m = new Match({ mode: 'passive' });
  const tris = m.player.rig.triangleCount();
  let meshes = 0;
  m.player.rig.root.traverse((o) => {
    if (o.isMesh) meshes++;
  });
  assert.ok(tris > 2000 && tris < 8000, `${tris} triangles per warrior`);
  assert.ok(meshes <= 32, `${meshes} meshes per warrior`);
  for (const mat of Object.values(m.player.rig.materials)) assert.ok(!mat.flatShading, 'smooth shading');
});

test('tabard flaps open with the legs instead of being pierced by them', () => {
  const panel = [];
  let worst = Infinity;
  for (const m of sparring(60)) {
    for (const w of m.warriors) {
      if (w.down) continue;
      const thighs = w.hitboxes.boxes.filter((b) => b.zone === 'thigh');
      for (const f of w.rig.flaps) {
        if (!panel.length) {
          // Middle and bottom rows of the panel, across its width (pivot-local).
          for (const p of f.edge) panel.push(p.clone(), p.clone().multiplyScalar(0.5).setY(p.y * 0.5));
        }
        const thigh = thighs[f.leg];
        for (const local of panel) {
          const p = local.clone().applyMatrix4(f.pivot.matrixWorld);
          worst = Math.min(worst, dist(p, thigh.currA, thigh.currB) - thigh.r);
        }
      }
    }
  }
  assert.ok(worst > -0.012, `cloth sank ${(-worst * 100).toFixed(1)} cm into a thigh`);
});

test('elbows stay out of the breastplate; the blade stays out of its own body', () => {
  let samples = 0;
  let deep = 0;
  let worstElbow = 0;
  let worstBlade = 0;
  const a = new Vector3();
  const b = new Vector3();
  for (const m of sparring(60)) {
    for (const w of m.warriors) {
      if (w.down) continue;
      const boxes = Object.fromEntries(w.hitboxes.boxes.map((x) => [x.name, x]));
      if (w.controller.action !== 'stagger') {
        for (const ji of [5, 6]) {
          let pen = -1;
          for (const n of ['chestL', 'chestR', 'abdomen']) {
            const box = boxes[n];
            pen = Math.max(pen, box.r + 0.045 - dist(w.joints[ji], box.currA, box.currB));
          }
          samples++;
          if (pen > 0.05) deep++;
          worstElbow = Math.max(worstElbow, pen);
        }
      }
      w.body.pointWorld(new Vector3(0, SWORD.bladeStart, 0), a);
      w.body.pointWorld(new Vector3(0, SWORD.tipY, 0), b);
      for (const box of w.hitboxes.boxes) {
        if (!['head', 'neck', 'torso', 'abdomen', 'pelvis', 'thigh', 'shin'].includes(box.zone)) continue;
        const d = Math.sqrt(closestSegmentSegment(a, b, box.currA, box.currB, cp));
        worstBlade = Math.max(worstBlade, box.r + 0.012 - d);
      }
    }
  }
  assert.ok(deep / samples < 0.001, `${deep} of ${samples} elbow samples sank > 5 cm`);
  assert.ok(worstElbow < 0.07, `worst elbow intrusion ${(worstElbow * 100).toFixed(1)} cm`);
  assert.ok(worstBlade < 0.01, `own blade ${(worstBlade * 100).toFixed(1)} cm inside own body`);
});
