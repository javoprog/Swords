import {
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Object3D,
} from 'three';
import { createRng } from '../math/util.js';
import { COURTYARD } from './Courtyard.js';

/**
 * The world beyond the walls: a forest of low-poly pines in clumps, scattered boulders and
 * grass tufts, and a ring of mountains (snow on the peaks) dissolving into the haze. Three
 * instanced meshes and one merged mountain mesh.
 */
export function buildLandscape(scene) {
  const rng = createRng(1234);
  const dummy = new Object3D();

  // ---- Mountains: a displaced ring, vertex-coloured rock → snow ---------------------------
  const segs = 160;
  const rings = [95, 112, 132, 165];
  const heights = [0, 1, 1, 0.15];
  const phases = Array.from({ length: 6 }, () => rng() * Math.PI * 2);
  const ridge = (a) =>
    12 +
    9 * Math.sin(a * 3 + phases[0]) +
    6 * Math.sin(a * 7 + phases[1]) +
    4 * Math.sin(a * 13 + phases[2]) +
    2.5 * Math.sin(a * 23 + phases[3]);
  const pos = [];
  const col = [];
  const rock = new Color(0x5f6a60);
  const high = new Color(0x7d8580);
  const snow = new Color(0xe9edf2);
  const c = new Color();
  const vertex = (ri, i) => {
    const a = (i / segs) * Math.PI * 2;
    const r = rings[ri] + Math.sin(a * 5 + phases[4]) * 4;
    const h = Math.max(0, ridge(a) * heights[ri] * (ri === 2 ? 1.25 : 1) + (ri === 2 ? 6 : 0)) - 0.5;
    const t = Math.min(1, h / 30);
    c.copy(rock).lerp(high, t);
    if (h > 22) c.lerp(snow, Math.min(1, (h - 22) / 6));
    return [Math.cos(a) * r, h, Math.sin(a) * r, c.r, c.g, c.b];
  };
  for (let ri = 0; ri < rings.length - 1; ri++) {
    for (let i = 0; i < segs; i++) {
      const q = [vertex(ri, i), vertex(ri, i + 1), vertex(ri + 1, i + 1), vertex(ri + 1, i)];
      for (const k of [0, 2, 1, 0, 3, 2]) {
        pos.push(q[k][0], q[k][1], q[k][2]);
        col.push(q[k][3], q[k][4], q[k][5]);
      }
    }
  }
  const mg = new BufferGeometry();
  mg.setAttribute('position', new Float32BufferAttribute(pos, 3));
  mg.setAttribute('color', new Float32BufferAttribute(col, 3));
  mg.computeVertexNormals();
  const mountains = new Mesh(mg, new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
  scene.add(mountains);

  // ---- Forest: pine clumps outside the walls ------------------------------------------------
  const trees = [];
  for (let clump = 0; clump < 26; clump++) {
    const a = rng() * Math.PI * 2;
    // Keep the view past the gate open.
    if (Math.abs(Math.atan2(Math.sin(a - COURTYARD.gateAngle), Math.cos(a - COURTYARD.gateAngle))) < 0.25) continue;
    const r = 26 + rng() * 40;
    const n = 4 + Math.floor(rng() * 8);
    for (let k = 0; k < n; k++) {
      const x = Math.cos(a) * r + (rng() - 0.5) * 9;
      const z = Math.sin(a) * r + (rng() - 0.5) * 9;
      trees.push({ x, z, h: 5 + rng() * 6, w: 1.6 + rng() * 1.2, turn: rng() * Math.PI });
    }
  }
  const foliage = new InstancedMesh(new ConeGeometry(1, 1, 7), new MeshStandardMaterial({ color: 0x2f4a2e, roughness: 1, flatShading: true }), trees.length * 2);
  const trunks = new InstancedMesh(new CylinderGeometry(0.12, 0.18, 1, 6), new MeshStandardMaterial({ color: 0x4a3524, roughness: 1 }), trees.length);
  trees.forEach((t, i) => {
    dummy.rotation.set(0, t.turn, 0);
    dummy.position.set(t.x, t.h * 0.12, t.z);
    dummy.scale.set(1, t.h * 0.25, 1);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    dummy.position.set(t.x, t.h * 0.2 + t.h * 0.32, t.z);
    dummy.scale.set(t.w, t.h * 0.65, t.w);
    dummy.updateMatrix();
    foliage.setMatrixAt(i * 2, dummy.matrix);
    dummy.position.set(t.x, t.h * 0.2 + t.h * 0.62, t.z);
    dummy.scale.set(t.w * 0.7, t.h * 0.45, t.w * 0.7);
    dummy.updateMatrix();
    foliage.setMatrixAt(i * 2 + 1, dummy.matrix);
  });
  foliage.castShadow = false;
  scene.add(foliage, trunks);

  // ---- Boulders and grass tufts on the field ----------------------------------------------
  const stones = new InstancedMesh(new IcosahedronGeometry(1, 0), new MeshStandardMaterial({ color: 0x7a776f, roughness: 1, flatShading: true }), 70);
  for (let i = 0; i < 70; i++) {
    const a = rng() * Math.PI * 2;
    const r = 21 + rng() * 45;
    const s = 0.2 + rng() * rng() * 1.4;
    dummy.position.set(Math.cos(a) * r, s * 0.3, Math.sin(a) * r);
    dummy.rotation.set(rng() * 3, rng() * 3, rng() * 3);
    dummy.scale.set(s, s * (0.5 + rng() * 0.4), s);
    dummy.updateMatrix();
    stones.setMatrixAt(i, dummy.matrix);
  }
  scene.add(stones);

  const tufts = new InstancedMesh(new ConeGeometry(0.12, 0.35, 4), new MeshStandardMaterial({ color: 0x5d6e3a, roughness: 1 }), 600);
  for (let i = 0; i < 600; i++) {
    const a = rng() * Math.PI * 2;
    const r = 19.5 + rng() * 30;
    const s = 0.6 + rng() * 0.9;
    dummy.position.set(Math.cos(a) * r, 0.12 * s, Math.sin(a) * r);
    dummy.rotation.set((rng() - 0.5) * 0.4, rng() * 3, (rng() - 0.5) * 0.4);
    dummy.scale.setScalar(s);
    dummy.updateMatrix();
    tufts.setMatrixAt(i, dummy.matrix);
  }
  scene.add(tufts);

  return { mountains, foliage, trunks, stones, tufts };
}
