import { Vector3 } from 'three';
import { SCENERY } from './scenery.js';

/**
 * The battlefield heightfield: a ~240 m rolling meadow valley ringed by rising ridges.
 *
 * Heights are defined on a regular grid (TERRAIN.cell metres) from integer-hashed value
 * noise and evaluated between grid nodes by exact piecewise-linear interpolation over the
 * same two triangles per cell that the rendered mesh uses — so a foot, a ragdoll joint or
 * a dropped sword rests exactly on the surface you see. Only integer hashing, + − × ÷ and
 * sqrt are used (no trig / pow), so every JavaScript engine computes identical heights:
 * the terrain is part of the deterministic simulation.
 *
 * getTerrainHeight(x, z)        → metres
 * getTerrainNormal(x, z, out)   → unit normal (central differences over ±NORMAL_SPAN,
 *                                 smooth across triangle edges for feet and bodies)
 */
export const TERRAIN = Object.freeze({
  cell: 1.5, // m between grid nodes
  half: 130.5, // m: the grid covers [-half, half]² (174 cells a side)
  playable: 118, // m: fighters are kept inside [-playable, playable]²
  meadow: 22, // m: radius of the gentler meadow around the encounter centre
});

const N = Math.round((2 * TERRAIN.half) / TERRAIN.cell); // cells per side
const NODES = N + 1;
const NORMAL_SPAN = 0.35;

/** 32-bit integer hash of a lattice point → [0, 1). */
function hash(ix, iz, salt) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(salt, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [-1, 1]. */
function valueNoise(x, z, salt) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz, salt);
  const b = hash(ix + 1, iz, salt);
  const c = hash(ix, iz + 1, salt);
  const d = hash(ix + 1, iz + 1, salt);
  const top = a + (b - a) * u;
  const bottom = c + (d - c) * u;
  return (top + (bottom - top) * v) * 2 - 1;
}

/** The continuous field the grid samples. */
export function fieldHeight(x, z) {
  const r = Math.sqrt(x * x + z * z);
  // Rolling hills; the medium and fine octaves calm down across the meadow.
  const calm = r < TERRAIN.meadow ? 0.45 + 0.55 * (r / TERRAIN.meadow) * (r / TERRAIN.meadow) : 1;
  let h = valueNoise(x / 54 + 17.3, z / 54 - 4.1, 11) * 5.2;
  h += valueNoise(x / 23 - 3.7, z / 23 + 8.9, 23) * 1.7 * calm;
  h += valueNoise(x / 8.5 + 1.1, z / 8.5 + 2.6, 37) * 0.32 * calm;
  // A long shallow swale running across the valley (the meadow sits on its flank).
  const swale = (z + x * 0.35) / 60;
  h -= 2.2 / (1 + swale * swale);
  // Ridges rise toward the rim of the valley (a rounded square, so the corners close too).
  const x2 = x * x;
  const z2 = z * z;
  const rb = Math.sqrt(Math.sqrt(x2 * x2 + z2 * z2));
  const rim = rb - 98;
  if (rim > 0) h += rim * rim * 0.034 + valueNoise(x / 15, z / 15, 51) * rim * 0.12;
  return h;
}

const heights = new Float64Array(NODES * NODES);
for (let j = 0; j < NODES; j++) {
  const z = -TERRAIN.half + j * TERRAIN.cell;
  for (let i = 0; i < NODES; i++) heights[j * NODES + i] = fieldHeight(-TERRAIN.half + i * TERRAIN.cell, z);
}
// Level the encounter centre to 0 so spawn heights stay small numbers.
const BASE = (() => {
  const c = (NODES - 1) / 2;
  return heights[c * NODES + c];
})();
for (let k = 0; k < heights.length; k++) heights[k] -= BASE;

/** Grid geometry for the renderer (same nodes and triangle split as the physics). */
export const TERRAIN_GRID = Object.freeze({ cells: N, nodes: NODES, heights });

/** Height of grid node (i, j), clamped to the grid. */
export function nodeHeight(i, j) {
  const ii = i < 0 ? 0 : i > N ? N : i;
  const jj = j < 0 ? 0 : j > N ? N : j;
  return heights[jj * NODES + ii];
}

/**
 * Exact surface height. Each cell is split along its (i, j+1)–(i+1, j) diagonal into two
 * triangles; the height is linear on each, matching the rendered mesh vertex for vertex.
 */
export function getTerrainHeight(x, z) {
  let gx = (x + TERRAIN.half) / TERRAIN.cell;
  let gz = (z + TERRAIN.half) / TERRAIN.cell;
  if (!(gx > 0)) gx = 0;
  else if (gx > N) gx = N;
  if (!(gz > 0)) gz = 0;
  else if (gz > N) gz = N;
  let i = Math.floor(gx);
  let j = Math.floor(gz);
  if (i >= N) i = N - 1;
  if (j >= N) j = N - 1;
  const fx = gx - i;
  const fz = gz - j;
  const k = j * NODES + i;
  const h00 = heights[k];
  const h10 = heights[k + 1];
  const h01 = heights[k + NODES];
  const h11 = heights[k + NODES + 1];
  if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

/** Unit surface normal (smoothed across triangle edges). */
export function getTerrainNormal(x, z, out = new Vector3()) {
  const e = NORMAL_SPAN;
  const dx = (getTerrainHeight(x + e, z) - getTerrainHeight(x - e, z)) / (2 * e);
  const dz = (getTerrainHeight(x, z + e) - getTerrainHeight(x, z - e)) / (2 * e);
  out.set(-dx, 1, -dz);
  return out.multiplyScalar(1 / Math.sqrt(dx * dx + 1 + dz * dz));
}

/** Slope (rise per metre) along a horizontal unit direction (dirX, dirZ). */
export function terrainSlopeAlong(terrain, x, z, dirX, dirZ) {
  const e = NORMAL_SPAN;
  return (terrain.height(x + dirX * e, z + dirZ * e) - terrain.height(x - dirX * e, z - dirZ * e)) / (2 * e);
}

/** Keep a point on the battlefield (inside the valley). */
export function clampToPlayable(pos, limit = TERRAIN.playable) {
  let hit = false;
  if (pos.x > limit) (pos.x = limit), (hit = true);
  else if (pos.x < -limit) (pos.x = -limit), (hit = true);
  if (pos.z > limit) (pos.z = limit), (hit = true);
  else if (pos.z < -limit) (pos.z = -limit), (hit = true);
  return hit;
}

// ---- Solid scenery (ruins, boulders, trees, banner poles) --------------------------------

const BUCKET = 8; // m
const MAX_BODY = 0.6; // m: largest body radius tested against the buckets
const buckets = new Map();
for (const o of SCENERY.obstacles) {
  const reach = o.r + MAX_BODY;
  const i0 = Math.floor((o.x - reach) / BUCKET);
  const i1 = Math.floor((o.x + reach) / BUCKET);
  const j0 = Math.floor((o.z - reach) / BUCKET);
  const j1 = Math.floor((o.z + reach) / BUCKET);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const key = i * 4096 + j;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(o);
    }
  }
}

/**
 * Push a body of `radius` at `pos` (x, z) out of the solid scenery, and take away the part
 * of `velocity` that runs into it. Returns true if anything was touched.
 */
export function collideObstacles(pos, radius, velocity) {
  const list = buckets.get(Math.floor(pos.x / BUCKET) * 4096 + Math.floor(pos.z / BUCKET));
  if (!list) return false;
  let hit = false;
  for (const o of list) {
    const dx = pos.x - o.x;
    const dz = pos.z - o.z;
    const R = o.r + radius;
    const d2 = dx * dx + dz * dz;
    if (d2 >= R * R) continue;
    const d = Math.sqrt(d2);
    const nx = d > 1e-6 ? dx / d : 1;
    const nz = d > 1e-6 ? dz / d : 0;
    pos.x = o.x + nx * R;
    pos.z = o.z + nz * R;
    if (velocity) {
      const vn = velocity.x * nx + velocity.z * nz;
      if (vn < 0) {
        velocity.x -= vn * nx;
        velocity.z -= vn * nz;
      }
    }
    hit = true;
  }
  return hit;
}

/** The battlefield as the simulation sees it. */
export const WORLD_TERRAIN = Object.freeze({
  id: 'valley',
  height: getTerrainHeight,
  normal: getTerrainNormal,
  playable: TERRAIN.playable,
  collide: collideObstacles,
});

/** A level plane at y = 0 (the old duel floor; unit tests of single mechanics use it). */
export const FLAT_TERRAIN = Object.freeze({
  id: 'flat',
  height: () => 0,
  normal: (x, z, out = new Vector3()) => out.set(0, 1, 0),
  playable: TERRAIN.playable,
  collide: () => false,
});
