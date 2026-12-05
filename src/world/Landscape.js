import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial } from 'three';
import { createRng } from '../math/util.js';

/**
 * Distant ridges and mountains beyond the valley rim: a displaced ring of rock that rises
 * to snow-capped peaks 250–330 m out and dissolves into the haze. One merged mesh,
 * presentation only (nothing out there can be reached).
 */
export function buildDistantRidges(scene) {
  const rng = createRng(1234);
  const segs = 200;
  const rings = [150, 205, 262, 335, 430];
  const heights = [0.35, 0.9, 1.65, 1.0, 0.0];
  const phases = Array.from({ length: 6 }, () => rng() * Math.PI * 2);
  const ridge = (a) =>
    30 +
    16 * Math.sin(a * 3 + phases[0]) +
    10 * Math.sin(a * 7 + phases[1]) +
    6 * Math.sin(a * 13 + phases[2]) +
    3 * Math.sin(a * 29 + phases[3]);
  const pos = [];
  const col = [];
  const rock = new Color(0x56614f);
  const high = new Color(0x7b827c);
  const snow = new Color(0xeef1f5);
  const c = new Color();
  const vertex = (ri, i) => {
    const a = (i / segs) * Math.PI * 2;
    const r = rings[ri] + Math.sin(a * 5 + phases[4]) * 9 + Math.sin(a * 11 + phases[5]) * 4;
    const h = ridge(a) * heights[ri] + (ri === 2 ? 14 : 0) - 4;
    const t = Math.min(1, Math.max(0, h / 70));
    c.copy(rock).lerp(high, t);
    if (h > 62) c.lerp(snow, Math.min(1, (h - 62) / 12));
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
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(col, 3));
  geometry.computeVertexNormals();
  const mountains = new Mesh(geometry, new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
  scene.add(mountains);
  return { mountains };
}
