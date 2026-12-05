import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { Match } from '../src/game/Match.js';
import { JOINT } from '../src/physics/Ragdoll.js';
import { FLAT_TERRAIN, WORLD_TERRAIN, collideObstacles, getTerrainNormal } from '../src/world/terrain.js';

const DT = 1 / 120;
const J = JOINT;

const angle = (a, b, c) => {
  const u = a.clone().sub(b).normalize();
  const v = c.clone().sub(b).normalize();
  return (Math.acos(Math.max(-1, Math.min(1, u.dot(v)))) * 180) / Math.PI;
};

/** A slope of 15–20° with nothing on it (the ruins and trees are elsewhere). */
function clearSlope() {
  const n = new Vector3();
  const p = new Vector3();
  for (let x = -100; x <= 100; x += 4) {
    for (let z = -100; z <= 100; z += 4) {
      const deg = (Math.acos(getTerrainNormal(x, z, n).y) * 180) / Math.PI;
      if (deg < 15 || deg > 20) continue;
      let clear = true;
      for (let dx = -5; dx <= 5 && clear; dx += 2.5) for (let dz = -5; dz <= 5 && clear; dz += 2.5) clear = !collideObstacles(p.set(x + dx, 0, z + dz), 1, null);
      if (clear) return { x, z, deg, downhill: new Vector3(n.x, 0, n.z).normalize() };
    }
  }
  return null;
}

/**
 * Kill a standing fighter with one blow and follow the body for `seconds`. Returns the
 * ragdoll, what it did, and its final pose.
 */
function fell({ terrain = FLAT_TERRAIN, at = new Vector3(), dir = new Vector3(1, 0, 0), speed = 18, zone = 'head', seconds = 5, seed = 3 } = {}) {
  const m = new Match({ enemies: 1, seed, terrain, autoRestart: false });
  m.setMode('passive');
  m.player.spawn(new Vector3(at.x + 30, 0, at.z + 30), 0);
  const v = m.partner;
  v.spawn(at, 0);
  for (let i = 0; i < 30; i++) m.tick(DT);
  m.events.length = 0;
  const box = v.hitboxes.boxes[zone === 'head' ? 0 : 4];
  const point = new Vector3().addVectors(box.currA, box.currB).multiplyScalar(0.5);
  v.receiveHit({ point, direction: dir.clone().normalize(), speed, damage: 120, zone, lethal: true });
  assert.ok(v.down);
  const r = v.ragdoll;
  const start = r.pos[J.PELVIS].clone();
  const rest = [
    [J.HIP_L, J.KNEE_L],
    [J.KNEE_L, J.ANKLE_L],
    [J.SHOULDER_R, J.ELBOW_R],
    [J.ELBOW_R, J.WRIST_R],
  ].map(([a, b]) => [a, b, r.pos[a].distanceTo(r.pos[b])]);
  const out = { r, knees: [], elbows: [], clearance: Infinity, stretch: 0, sleptAt: null, thuds: 0 };
  for (let i = 0; i < seconds / DT; i++) {
    m.tick(DT);
    for (const e of m.events) if (e.type === 'thud' && e.who === v) out.thuds++;
    m.events.length = 0;
    out.knees.push(angle(r.pos[J.HIP_L], r.pos[J.KNEE_L], r.pos[J.ANKLE_L]), angle(r.pos[J.HIP_R], r.pos[J.KNEE_R], r.pos[J.ANKLE_R]));
    out.elbows.push(angle(r.pos[J.SHOULDER_R], r.pos[J.ELBOW_R], r.pos[J.WRIST_R]));
    for (const p of r.pos) out.clearance = Math.min(out.clearance, p.y - terrain.height(p.x, p.z));
    for (const [a, b, len] of rest) out.stretch = Math.max(out.stretch, Math.abs(r.pos[a].distanceTo(r.pos[b]) / len - 1));
    if (r.asleep && out.sleptAt === null) out.sleptAt = (i + 1) * DT;
  }
  out.moved = r.pos[J.PELVIS].clone().sub(start);
  out.along = out.moved.x * dir.x + out.moved.z * dir.z;
  out.final = r.pos.map((p) => p.clone());
  out.pelvisAbove = r.pos[J.PELVIS].y - terrain.height(r.pos[J.PELVIS].x, r.pos[J.PELVIS].z);
  return out;
}

const range = (a) => Math.max(...a) - Math.min(...a);
const poseDistance = (a, b) => a.final.reduce((s, p, i) => s + p.distanceTo(b.final[i]), 0) / a.final.length;

test('death is not a stiff stick: limbs flail and fold through the fall, within their joint limits', () => {
  const f = fell({ dir: new Vector3(0, 0, 1) });
  assert.ok(range(f.knees) > 25, `knees fold (${range(f.knees).toFixed(0)}°)`);
  assert.ok(range(f.elbows) > 15, `arms swing (${range(f.elbows).toFixed(0)}°)`);
  assert.ok(Math.min(...f.knees) > 30, 'no knee folds flat through itself');
  assert.ok(f.stretch < 0.03, `bones keep their length (${(f.stretch * 100).toFixed(1)}%)`);
  assert.ok(f.thuds >= 1, 'the body hits the ground (thud events for dust and sound)');
  assert.ok(f.pelvisAbove < 0.3, 'down on the ground');
});

test('the killing blow carries the body: its direction and strength shape the fall', () => {
  const right = fell({ dir: new Vector3(1, 0, 0) });
  const left = fell({ dir: new Vector3(-1, 0, 0) });
  const front = fell({ dir: new Vector3(0, 0, 1) });
  const weak = fell({ dir: new Vector3(1, 0, 0), speed: 6 });
  for (const f of [right, left, front]) assert.ok(f.along > 0.05, `falls with the blow (${f.along.toFixed(2)} m)`);
  assert.ok(right.along > weak.along + 0.2, `a harder blow throws further (${right.along.toFixed(2)} vs ${weak.along.toFixed(2)} m)`);
  // Different blows, different bodies on the ground — nothing is a canned animation.
  assert.ok(poseDistance(right, left) > 0.4, 'right vs left');
  assert.ok(poseDistance(right, front) > 0.4, 'right vs front');
  assert.ok(poseDistance(right, weak) > 0.15, 'hard vs soft');
  // …yet the simulation is exact: the same blow lands the same way.
  assert.equal(poseDistance(right, fell({ dir: new Vector3(1, 0, 0) })), 0);
});

test('on a hillside the body lands on the slope, never in it, and comes to rest', () => {
  const slope = clearSlope();
  assert.ok(slope, 'a clear 15–20° slope exists');
  const at = new Vector3(slope.x, 0, slope.z);
  const down = fell({ terrain: WORLD_TERRAIN, at, dir: slope.downhill, seconds: 6 });
  const up = fell({ terrain: WORLD_TERRAIN, at, dir: slope.downhill.clone().negate(), seconds: 6 });
  for (const f of [down, up]) {
    assert.ok(f.clearance > 0.04, `no joint sinks into the hill (${f.clearance.toFixed(3)} m)`);
    assert.ok(f.sleptAt !== null && f.sleptAt < 5.5, `at rest after ${f.sleptAt?.toFixed(2)} s (no endless creep)`);
    assert.ok(f.pelvisAbove < 0.3, 'lying on the slope');
    assert.ok(f.stretch < 0.04);
  }
  // Knocked downhill the body tumbles further than knocked uphill, but not off to the horizon.
  const d = down.moved.dot(slope.downhill);
  assert.ok(d > up.moved.dot(slope.downhill), 'downhill falls go further downhill');
  assert.ok(d < 4, `…within reason (${d.toFixed(2)} m)`);
});
