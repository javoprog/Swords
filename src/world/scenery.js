import { createRng } from '../math/util.js';

/**
 * Where things stand on the battlefield: ruined walls and pillars, boulders, tree groves
 * and banners. Pure data, generated from a fixed seed with arithmetic only (no trig), so
 * the simulation can collide with exactly what the renderer draws — `obstacles` are the
 * solid footprints (circles) fighters can't walk through.
 */
export const SPAWN_CLEAR = 14; // m around the encounter centre kept free of anything solid

/** Exact quarter-turn rotation of a local offset (q = 0..3). */
export function quarterTurn(q, x, z) {
  switch (q & 3) {
    case 0:
      return [x, z];
    case 1:
      return [-z, x];
    case 2:
      return [-x, -z];
    default:
      return [z, -x];
  }
}

const RUIN_SITES = [
  { x: -27, z: -31, q: 0 },
  { x: 35, z: -43, q: 1 },
  { x: -56, z: 17, q: 2 },
  { x: 51, z: 31, q: 3 },
  { x: 7, z: -83, q: 1 },
  { x: -79, z: -63, q: 0 },
  { x: 83, z: -75, q: 2 },
  { x: -19, z: 67, q: 3 },
  { x: 31, z: 91, q: 0 },
];

const HILLTOP_BANNERS = [
  { x: 18, z: -20 },
  { x: -36, z: 4 },
  { x: 66, z: -6 },
  { x: -4, z: 40 },
];

export function buildScenery(seed = 4242) {
  const rng = createRng(seed);
  const ruins = [];
  const rocks = [];
  const trees = [];
  const banners = [];
  const obstacles = [];
  const solid = (x, z, r) => obstacles.push({ x, z, r });

  RUIN_SITES.forEach((site, s) => {
    const place = (lx, lz) => {
      const [dx, dz] = quarterTurn(site.q, lx, lz);
      return [site.x + dx, site.z + dz];
    };
    // A broken wall along local x, with one breach, and a short return along local z.
    const breach = Math.floor(rng() * 4);
    for (let k = 0; k < 4; k++) {
      if (k === breach) continue;
      const [x, z] = place(k * 2.2 - 3.3, 0);
      const h = 0.9 + rng() * 2.6;
      ruins.push({ kind: 'wall', x, z, length: 2.15, height: h, thick: 0.75, q: site.q, jag: rng() });
      for (const t of [-0.55, 0.55]) {
        const [ox, oz] = quarterTurn(site.q, t, 0);
        solid(x + ox, z + oz, 0.62);
      }
    }
    for (let k = 0; k < 2; k++) {
      const [x, z] = place(-4.4, 1.1 + k * 2.2);
      const h = 0.7 + rng() * 1.8;
      ruins.push({ kind: 'wall', x, z, length: 2.15, height: h, thick: 0.75, q: site.q + 1, jag: rng() });
      for (const t of [-0.55, 0.55]) {
        const [ox, oz] = quarterTurn(site.q + 1, t, 0);
        solid(x + ox, z + oz, 0.62);
      }
    }
    // Pillars still standing, and drums of the ones that fell.
    const pillars = 2 + Math.floor(rng() * 2);
    for (let k = 0; k < pillars; k++) {
      const [x, z] = place(-2 + k * 2.6 + (rng() - 0.5) * 0.6, 3.2 + rng() * 2.5);
      ruins.push({ kind: 'pillar', x, z, height: 1.4 + rng() * 3.4, radius: 0.34 });
      solid(x, z, 0.48);
    }
    for (let k = 0; k < 2; k++) {
      const [x, z] = place(2.5 + (rng() - 0.5) * 3, 5 + rng() * 2);
      ruins.push({ kind: 'drum', x, z, length: 0.9 + rng() * 0.8, radius: 0.33, q: s + k });
      solid(x, z, 0.55);
    }
    const [bx, bz] = place(-3.6, -1.2);
    banners.push({ x: bx, z: bz, height: 5.2 + rng() * 1.2, colour: s % 3 === 0 ? 'red' : 'blue', phase: s * 1.3 });
    solid(bx, bz, 0.18);
  });

  for (const b of HILLTOP_BANNERS) {
    banners.push({ x: b.x, z: b.z, height: 6.2, colour: 'red', phase: b.x * 0.1 });
    solid(b.x, b.z, 0.18);
  }

  // Boulders: scattered across the valley, a few big ones you have to walk around.
  for (let i = 0; i < 170; i++) {
    const x = (rng() - 0.5) * 230;
    const z = (rng() - 0.5) * 230;
    const size = 0.22 + rng() * rng() * 1.9;
    if (x * x + z * z < SPAWN_CLEAR * SPAWN_CLEAR) continue;
    rocks.push({ x, z, size, squash: 0.45 + rng() * 0.4, turn: rng() * 6.283 });
    if (size > 0.5) solid(x, z, size * 0.85);
  }

  // Groves of pines and broadleaf trees, kept off the meadow.
  for (let c = 0; c < 34; c++) {
    const cx = (rng() - 0.5) * 226;
    const cz = (rng() - 0.5) * 226;
    if (cx * cx + cz * cz < 32 * 32) continue;
    const n = 3 + Math.floor(rng() * 8);
    const broadleaf = rng() < 0.35;
    for (let k = 0; k < n; k++) {
      const x = cx + (rng() - 0.5) * 11;
      const z = cz + (rng() - 0.5) * 11;
      trees.push({ x, z, height: 5 + rng() * 7, width: 1.5 + rng() * 1.4, broadleaf, turn: rng() * 6.283 });
      solid(x, z, 0.32);
    }
  }

  return { ruins, rocks, trees, banners, obstacles };
}

export const SCENERY = buildScenery();
