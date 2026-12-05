import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { Match } from '../src/game/Match.js';
import { JOINT } from '../src/physics/Ragdoll.js';
import { BODY_RADIUS } from '../src/warrior/Warrior.js';
import { BODY, LEG_REACH } from '../src/warrior/WarriorRig.js';
import { SCENERY, SPAWN_CLEAR } from '../src/world/scenery.js';
import {
  FLAT_TERRAIN,
  TERRAIN,
  TERRAIN_GRID,
  WORLD_TERRAIN,
  clampToPlayable,
  collideObstacles,
  fieldHeight,
  getTerrainHeight,
  getTerrainNormal,
  nodeHeight,
} from '../src/world/terrain.js';

const DT = 1 / 120;
const DEG = Math.PI / 180;
const slopeAt = (x, z) => Math.acos(getTerrainNormal(x, z, new Vector3()).y) / DEG;

/** The steepest patch of open ground (no scenery within 5 m) inside the valley. */
function steepClearSpot() {
  let best = null;
  const p = new Vector3();
  for (let x = -100; x <= 100; x += 4) {
    for (let z = -100; z <= 100; z += 4) {
      let clear = true;
      let lo = 90;
      for (let dx = -4; dx <= 4 && clear; dx += 2) {
        for (let dz = -4; dz <= 4 && clear; dz += 2) {
          if (collideObstacles(p.set(x + dx, 0, z + dz), 1.2, null)) clear = false;
          lo = Math.min(lo, slopeAt(x + dx, z + dz));
        }
      }
      if (clear && lo < 25 && (!best || lo > best.slope)) best = { x, z, slope: lo };
    }
  }
  return best;
}

test('the heightfield is deterministic arithmetic: nodes, centre level, no trig', () => {
  const { nodes, cells, heights } = TERRAIN_GRID;
  assert.equal(cells, Math.round((2 * TERRAIN.half) / TERRAIN.cell));
  assert.equal(heights.length, nodes * nodes);
  const c = (nodes - 1) / 2;
  assert.equal(nodeHeight(c, c), 0, 'the encounter centre is level 0');
  assert.equal(getTerrainHeight(0, 0), 0);
  // The surface passes exactly through every grid node, offset from the continuous field.
  const offset = fieldHeight(0, 0);
  for (const [i, j] of [[0, 0], [10, 37], [87, 87], [150, 3], [cells, cells]]) {
    const x = -TERRAIN.half + i * TERRAIN.cell;
    const z = -TERRAIN.half + j * TERRAIN.cell;
    assert.equal(getTerrainHeight(x, z), nodeHeight(i, j));
    assert.ok(Math.abs(nodeHeight(i, j) - (fieldHeight(x, z) - offset)) < 1e-9);
  }
  // Only + − × ÷ and sqrt: identical on every JavaScript engine (it is simulation state).
  const src = readFileSync(new URL('../src/world/terrain.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(src, /Math\.(sin|cos|tan|atan2?|exp|log|pow|cbrt|hypot)\b/);
});

test('the surface is continuous and matches the mesh triangles; normals are true', () => {
  const n = new Vector3();
  let worst = 0;
  for (let k = 0; k < 4000; k++) {
    const x = ((k * 7919) % 2300) / 10 - 115 + 0.013 * k;
    const z = ((k * 104729) % 2300) / 10 - 115;
    // Continuity: an infinitesimal move changes the height infinitesimally (no seams).
    worst = Math.max(worst, Math.abs(getTerrainHeight(x + 1e-7, z + 1e-7) - getTerrainHeight(x, z)));
    // Piecewise linear over the mesh's two triangles per cell (split on the i,j+1 — i+1,j diagonal).
    const gx = (x + TERRAIN.half) / TERRAIN.cell;
    const gz = (z + TERRAIN.half) / TERRAIN.cell;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const tri =
      fx + fz <= 1
        ? nodeHeight(i, j) * (1 - fx - fz) + nodeHeight(i + 1, j) * fx + nodeHeight(i, j + 1) * fz
        : nodeHeight(i + 1, j + 1) * (fx + fz - 1) + nodeHeight(i, j + 1) * (1 - fx) + nodeHeight(i + 1, j) * (1 - fz);
    assert.ok(Math.abs(tri - getTerrainHeight(x, z)) < 1e-9);
    // Normal: unit, upward, perpendicular to the surface's slope.
    getTerrainNormal(x, z, n);
    assert.ok(Math.abs(n.length() - 1) < 1e-12 && n.y > 0.3);
    const e = 0.35;
    const tx = new Vector3(2 * e, getTerrainHeight(x + e, z) - getTerrainHeight(x - e, z), 0);
    const tz = new Vector3(0, getTerrainHeight(x, z + e) - getTerrainHeight(x, z - e), 2 * e);
    assert.ok(Math.abs(n.dot(tx.normalize())) < 1e-9 && Math.abs(n.dot(tz.normalize())) < 1e-9);
  }
  assert.ok(worst < 1e-5, `no seams (${worst})`);
});

test('an open rolling-hill valley: a gentle meadow, real hills, steep rims, ~240 m to roam', () => {
  assert.ok(TERRAIN.playable * 2 >= 230, 'about 240 m across');
  let lo = Infinity;
  let hi = -Infinity;
  let steep = 0;
  let meadowMax = 0;
  for (let x = -110; x <= 110; x += 2) {
    for (let z = -110; z <= 110; z += 2) {
      const h = getTerrainHeight(x, z);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
      const s = slopeAt(x, z);
      if (Math.hypot(x, z) < 90 && s > 15) steep++;
      if (Math.hypot(x, z) < 10) meadowMax = Math.max(meadowMax, s);
    }
  }
  assert.ok(hi - lo > 10, `relief ${(hi - lo).toFixed(1)} m`);
  assert.ok(steep > 20, `hill flanks steeper than 15° (${steep} samples)`);
  assert.ok(meadowMax < 13, `the meadow where the fight starts is gentle (max ${meadowMax.toFixed(1)}°)`);
  assert.ok(getTerrainHeight(117, 117) - getTerrainHeight(60, 60) > 8, 'the valley rim rises');
  // Scenery: ruins, boulders, trees and banners, none on the spawn meadow.
  assert.ok(SCENERY.ruins.length > 20 && SCENERY.rocks.length > 100 && SCENERY.trees.length > 50 && SCENERY.banners.length >= 10);
  for (const o of SCENERY.obstacles) assert.ok(Math.hypot(o.x, o.z) > SPAWN_CLEAR - 1.5, 'the meadow is open');
});

test('grounding on a slope: root on the surface, planted feet on it and tilted to it, legs within reach', () => {
  const spot = steepClearSpot();
  assert.ok(spot.slope > 12, `steep clear test slope found (${spot.slope.toFixed(1)}°)`);
  const n = getTerrainNormal(spot.x, spot.z, new Vector3());
  const m = new Match({ enemies: 1, seed: 3 });
  m.setMode('passive');
  m.partner.spawn(new Vector3(spot.x + 40, 0, spot.z + 40), 0);
  const w = m.player;
  w.spawn(new Vector3(spot.x, 0, spot.z), Math.atan2(n.x, n.z)); // facing uphill
  const it = createIntent();
  it.crouch = 0.12;
  let tilted = 0;
  let steps = 0;
  for (let i = 0; i < 6 / DT; i++) {
    resetIntentEdges(it);
    const phase = Math.floor(i / 120) % 3; // up, down, across
    it.move.set(phase === 2 ? 1 : 0, phase === 0 ? 1 : phase === 1 ? -1 : 0);
    m.tick(DT, () => it);
    for (const e of m.events) if (e.type === 'step' && e.who === w) steps++;
    m.events.length = 0;
    const r = w.curr.rootPos;
    assert.ok(Math.abs(r.y - getTerrainHeight(r.x, r.z)) < 1e-9, 'root on the ground');
    w.curr.feet.forEach((f, k) => {
      const h = getTerrainHeight(f.pos.x, f.pos.z);
      if (f.lift === 0) {
        assert.ok(Math.abs(f.pos.y - h) < 1e-9, 'a planted foot sits on the surface');
        tilted = Math.max(tilted, Math.abs(f.pitch) + Math.abs(f.roll));
      } else {
        assert.ok(f.pos.y >= h - 1e-9, 'a stepping foot never cuts into the hill');
      }
      const ankle = w.joints[k === 0 ? JOINT.ANKLE_L : JOINT.ANKLE_R];
      const hip = w.joints[k === 0 ? JOINT.HIP_L : JOINT.HIP_R];
      assert.ok(Math.abs(ankle.y - (f.pos.y + BODY.ankleY + f.lift)) < 0.01, 'the leg IK reaches the foot (no floating)');
      assert.ok(ankle.distanceTo(hip) <= LEG_REACH + 1e-3, 'the pelvis drops so the downhill leg can reach');
    });
  }
  assert.ok(steps >= 12, `${steps} footsteps`);
  assert.ok(tilted > 0.15, `feet pitch and roll to the slope (${tilted.toFixed(2)} rad)`);
});

test('slopes cost speed uphill; the flat floor keeps feet level', () => {
  const walk = (terrain, spot) => {
    const m = new Match({ enemies: 1, seed: 3, terrain });
    m.setMode('passive');
    m.partner.spawn(new Vector3(spot.x + 40, 0, spot.z + 40), 0);
    const n = terrain.normal(spot.x, spot.z, new Vector3());
    m.player.spawn(new Vector3(spot.x, 0, spot.z), terrain === FLAT_TERRAIN ? 0 : Math.atan2(n.x, n.z));
    const it = createIntent();
    it.crouch = 0.12;
    it.move.set(0, 1);
    const start = m.player.curr.rootPos.clone();
    for (let i = 0; i < 1.5 / DT; i++) {
      m.tick(DT, () => it);
      m.events.length = 0;
      if (terrain === FLAT_TERRAIN) for (const f of m.player.curr.feet) assert.ok(f.lift > 0 || (f.pos.y === 0 && f.roll === 0));
    }
    const d = m.player.curr.rootPos.clone().sub(start);
    return Math.hypot(d.x, d.z);
  };
  const spot = steepClearSpot();
  const flat = walk(FLAT_TERRAIN, { x: 0, z: 0 });
  const uphill = walk(WORLD_TERRAIN, spot);
  assert.ok(uphill < flat * 0.9, `uphill ${uphill.toFixed(2)} m vs flat ${flat.toFixed(2)} m`);
});

test('ruins, boulders and trees are solid; the valley has an edge', () => {
  // Walk straight at a ruined wall.
  const wall = SCENERY.obstacles.find((o) => o.r > 0.6 && Math.hypot(o.x, o.z) < 60);
  const m = new Match({ enemies: 1, seed: 3 });
  m.setMode('passive');
  m.partner.spawn(new Vector3(wall.x + 30, 0, wall.z + 30), 0);
  const from = new Vector3(wall.x, 0, wall.z + 4);
  m.player.spawn(from, 0); // facing -z, straight at it
  const it = createIntent();
  it.crouch = 0.12;
  it.move.set(0, 1);
  for (let i = 0; i < 4 / DT; i++) {
    m.tick(DT, () => it);
    m.events.length = 0;
    for (const o of SCENERY.obstacles) {
      const r = m.player.curr.rootPos;
      assert.ok(Math.hypot(r.x - o.x, r.z - o.z) >= o.r + BODY_RADIUS - 1e-6, 'never inside scenery');
    }
  }
  assert.ok(m.player.curr.rootPos.z > wall.z, 'stopped on the near side');

  const p = new Vector3(130, 0, -125);
  assert.ok(clampToPlayable(p));
  assert.equal(p.x, TERRAIN.playable);
  assert.equal(p.z, -TERRAIN.playable);
  assert.ok(!clampToPlayable(new Vector3(10, 0, 10)));
  const v = new Vector3(0, 0, -3);
  const q = new Vector3(wall.x, 0, wall.z + wall.r + 0.1);
  assert.ok(collideObstacles(q, 0.3, v));
  assert.ok(Math.hypot(q.x - wall.x, q.z - wall.z) >= wall.r + 0.3 - 1e-9);
});
