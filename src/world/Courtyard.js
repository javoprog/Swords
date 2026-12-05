import {
  BoxGeometry,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  RingGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng } from '../math/util.js';

/**
 * The castle courtyard around the dueling ring: a crenellated curtain wall with four
 * round towers and a gatehouse, cobbles, spectator benches, a weapon rack, practice pells,
 * barrels, crates and hay, a judges' table — and banners in the fighters' colours.
 *
 * Everything static is merged per material, everything repeated is instanced, so the
 * whole courtyard is a couple of dozen draw calls.
 */

export const COURTYARD = Object.freeze({
  wallRadius: 18,
  wallHeight: 4.2,
  wallThickness: 1.4,
  towerRadius: 2.0,
  gateAngle: -Math.PI / 2, // behind the opponent, as seen from the player's spawn
});

const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _p = new Vector3();
const _s = new Vector3();

/** Accumulates transformed geometries per material and merges them into single meshes. */
class Batch {
  constructor() {
    this.byMaterial = new Map();
  }

  add(geometry, material, { position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1] } = {}) {
    _m.compose(_p.set(...position), _q.setFromEuler(_e.set(...rotation)), _s.set(...scale));
    const g = geometry.clone().applyMatrix4(_m);
    if (!this.byMaterial.has(material)) this.byMaterial.set(material, []);
    this.byMaterial.get(material).push(g.index ? g.toNonIndexed() : g);
    return this;
  }

  build(parent, { castShadow = true, receiveShadow = true } = {}) {
    const meshes = [];
    for (const [material, list] of this.byMaterial) {
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      const mesh = new Mesh(merged, material);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      parent.add(mesh);
      meshes.push(mesh);
    }
    return meshes;
  }
}

/** Polar helper: a point on a circle (angle 0 = +x, counter-clockwise seen from above). */
const polar = (r, a, y = 0) => [Math.cos(a) * r, y, Math.sin(a) * r];

export function createCourtyardMaterials(textures = {}) {
  return {
    stone: new MeshStandardMaterial({ color: 0xa49d90, roughness: 0.9, map: textures.stone ?? null }),
    stoneDark: new MeshStandardMaterial({ color: 0x7c766c, roughness: 0.92, map: textures.stone ?? null }),
    cobbles: new MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, map: textures.cobbles ?? null }),
    roof: new MeshStandardMaterial({ color: 0x4a4f5a, roughness: 0.7, metalness: 0.1 }),
    wood: new MeshStandardMaterial({ color: 0x6b4a2e, roughness: 0.85 }),
    darkWood: new MeshStandardMaterial({ color: 0x3f2a19, roughness: 0.9 }),
    iron: new MeshStandardMaterial({ color: 0x34363a, roughness: 0.5, metalness: 0.7 }),
    steel: new MeshStandardMaterial({ color: 0xc8ccd2, roughness: 0.3, metalness: 0.9 }),
    straw: new MeshStandardMaterial({ color: 0xc8a660, roughness: 1 }),
    cloth: new MeshStandardMaterial({ color: 0x7d6a52, roughness: 0.95, side: DoubleSide }),
    red: new MeshStandardMaterial({ color: 0x8e2a22, roughness: 0.85, side: DoubleSide }),
    blue: new MeshStandardMaterial({ color: 0x23407a, roughness: 0.85, side: DoubleSide }),
  };
}

export function buildCourtyard(scene, textures = {}) {
  const rng = createRng(77);
  const mat = createCourtyardMaterials(textures);
  const root = new Group();
  root.name = 'courtyard';
  scene.add(root);
  const banners = [];
  const C = COURTYARD;

  // ---- Ground: cobbles between the sand ring and the wall --------------------------------
  const cobbles = new Mesh(new RingGeometry(9.35, C.wallRadius + 0.5, 96, 1), mat.cobbles);
  cobbles.rotation.x = -Math.PI / 2;
  cobbles.position.y = 0.004;
  cobbles.receiveShadow = true;
  root.add(cobbles);

  // ---- Curtain wall: segments between towers and gate, with a parapet and merlons -------
  const towerAngles = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];
  const gaps = [...towerAngles.map((a) => ({ a, half: 0.12 })), { a: C.gateAngle, half: 0.17 }];
  const blocked = (a) => gaps.some((g) => Math.abs(Math.atan2(Math.sin(a - g.a), Math.cos(a - g.a))) < g.half);
  const walls = new Batch();
  const segs = 96;
  const segLen = ((2 * Math.PI * C.wallRadius) / segs) * 1.02;
  const merlonSpots = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    if (blocked(a)) continue;
    const rot = [0, -a + Math.PI / 2, 0];
    walls.add(new BoxGeometry(segLen, C.wallHeight, C.wallThickness), mat.stone, { position: polar(C.wallRadius, a, C.wallHeight / 2), rotation: rot });
    // Wall-walk parapet on the outer edge, a string course on the courtyard face.
    walls.add(new BoxGeometry(segLen, 0.5, 0.35), mat.stoneDark, { position: polar(C.wallRadius + 0.52, a, C.wallHeight + 0.25), rotation: rot });
    walls.add(new BoxGeometry(segLen, 0.18, 0.12), mat.stoneDark, { position: polar(C.wallRadius - 0.75, a, C.wallHeight - 0.4), rotation: rot });
    if (i % 2 === 0) merlonSpots.push(a);
  }
  walls.build(root);

  const merlons = new InstancedMesh(new BoxGeometry(0.62, 0.55, 0.36), mat.stoneDark, merlonSpots.length);
  const dummy = new Object3D();
  merlonSpots.forEach((a, i) => {
    dummy.position.set(...polar(C.wallRadius + 0.52, a, C.wallHeight + 0.77));
    dummy.rotation.set(0, -a + Math.PI / 2, 0);
    dummy.updateMatrix();
    merlons.setMatrixAt(i, dummy.matrix);
  });
  merlons.castShadow = true;
  merlons.receiveShadow = true;
  root.add(merlons);

  // ---- Towers: round, with a crenellated top, a slate cone roof and a banner ------------
  const towers = new Batch();
  const roofs = new Batch();
  const towerMerlons = [];
  towerAngles.forEach((a, k) => {
    const [x, , z] = polar(C.wallRadius + 0.3, a);
    towers.add(new CylinderGeometry(C.towerRadius, C.towerRadius * 1.08, 6.2, 18), mat.stone, { position: [x, 3.1, z] });
    towers.add(new CylinderGeometry(C.towerRadius + 0.22, C.towerRadius + 0.22, 0.35, 18), mat.stoneDark, { position: [x, 6.35, z] });
    for (let j = 0; j < 10; j++) {
      const b = (j / 10) * Math.PI * 2;
      towerMerlons.push([x + Math.cos(b) * (C.towerRadius + 0.05), 6.8, z + Math.sin(b) * (C.towerRadius + 0.05), b]);
    }
    roofs.add(new ConeGeometry(C.towerRadius + 0.45, 3.2, 18), mat.roof, { position: [x, 8.6, z] });
    // Arrow slits facing the courtyard.
    for (const h of [2.2, 4.4]) {
      towers.add(new BoxGeometry(0.12, 0.7, 0.2), mat.iron, { position: polar(C.wallRadius + 0.3 - C.towerRadius + 0.02, a, h), rotation: [0, -a + Math.PI / 2, 0] });
    }
    // Banner hung from the tower's courtyard face: red on the player's side, blue opposite.
    const banner = createBanner(k < 2 ? mat.blue : mat.red, 1.1, 2.6);
    banner.position.set(...polar(C.wallRadius + 0.3 - C.towerRadius - 0.06, a, 4.2));
    banner.rotation.y = -a - Math.PI / 2;
    root.add(banner);
    banners.push({ object: banner, phase: k * 1.7, amount: 0.05 });
  });
  towers.build(root);
  roofs.build(root);
  const tm = new InstancedMesh(new BoxGeometry(0.5, 0.6, 0.4), mat.stoneDark, towerMerlons.length);
  towerMerlons.forEach(([x, y, z, b], i) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, -b + Math.PI / 2, 0);
    dummy.updateMatrix();
    tm.setMatrixAt(i, dummy.matrix);
  });
  tm.castShadow = true;
  root.add(tm);

  // ---- Gatehouse: two flanking blocks, an arch, a portcullis and a gate ------------------
  const gate = new Batch();
  const ga = C.gateAngle;
  const gr = C.wallRadius + 0.2;
  const along = [Math.cos(ga + Math.PI / 2), 0, Math.sin(ga + Math.PI / 2)];
  const grot = [0, -ga + Math.PI / 2, 0];
  for (const side of [-1, 1]) {
    const [x, , z] = polar(gr, ga);
    gate.add(new BoxGeometry(2.4, 7.2, 3.0), mat.stone, { position: [x + along[0] * side * 2.6, 3.6, z + along[2] * side * 2.6], rotation: grot });
  }
  gate.add(new BoxGeometry(7.6, 1.6, 3.0), mat.stone, { position: polar(gr, ga, 6.4), rotation: grot });
  gate.add(new CylinderGeometry(1.4, 1.4, 3.0, 16, 1, false, 0, Math.PI), mat.stoneDark, {
    position: polar(gr, ga, 5.2),
    rotation: [Math.PI / 2, 0, -ga + Math.PI / 2],
    scale: [1, 1, 1],
  });
  gate.build(root);
  const doors = new Batch();
  const inner = polar(gr + 0.9, ga, 0);
  doors.add(new BoxGeometry(2.8, 5.2, 0.18), mat.darkWood, { position: [inner[0], 2.6, inner[2]], rotation: grot });
  for (const h of [1.0, 2.6, 4.2]) {
    doors.add(new BoxGeometry(2.9, 0.12, 0.06), mat.iron, { position: [inner[0], h, inner[2]], rotation: grot });
  }
  doors.build(root);
  // Gate flags on poles.
  for (const side of [-1, 1]) {
    const [x, , z] = polar(gr - 2.2, ga);
    const pos = [x + along[0] * side * 4.4, 0, z + along[2] * side * 4.4];
    const pole = new Mesh(new CylinderGeometry(0.05, 0.06, 5.5, 8), mat.darkWood);
    pole.position.set(pos[0], 2.75, pos[2]);
    pole.castShadow = true;
    root.add(pole);
    const flag = createBanner(side < 0 ? mat.red : mat.blue, 1.4, 0.9, true);
    flag.position.set(pos[0], 5.0, pos[2]);
    flag.rotation.y = -ga;
    root.add(flag);
    banners.push({ object: flag, phase: side * 2.3, amount: 0.14 });
  }

  // ---- Spectator benches on both flanks --------------------------------------------------
  const benches = new Batch();
  for (const flank of [0, Math.PI]) {
    for (let row = 0; row < 2; row++) {
      for (let j = -2; j <= 2; j++) {
        const a = flank + j * 0.16;
        const r = 13.2 + row * 1.3;
        const rot = [0, -a + Math.PI / 2, 0];
        benches.add(new BoxGeometry(2.0, 0.08, 0.42), mat.wood, { position: polar(r, a, 0.46 + row * 0.3), rotation: rot });
        for (const off of [-0.8, 0.8]) {
          const t = a + off / r;
          benches.add(new BoxGeometry(0.08, 0.46 + row * 0.3, 0.36), mat.darkWood, { position: polar(r, t, (0.46 + row * 0.3) / 2), rotation: rot });
        }
      }
    }
  }
  benches.build(root);

  // ---- Judges' table under a canopy, on the left flank ------------------------------------
  const judge = new Batch();
  const ja = Math.PI * 0.82;
  const jr = 12.0;
  const jrot = [0, -ja + Math.PI / 2, 0];
  judge.add(new BoxGeometry(2.4, 0.08, 0.9), mat.wood, { position: polar(jr, ja, 0.82), rotation: jrot });
  judge.add(new BoxGeometry(2.4, 0.5, 0.02), mat.red, { position: polar(jr - 0.44, ja, 0.6), rotation: jrot });
  for (const [dx, dr] of [
    [-1.4, -0.8],
    [1.4, -0.8],
    [-1.4, 0.9],
    [1.4, 0.9],
  ]) {
    const t = ja + dx / jr;
    judge.add(new CylinderGeometry(0.05, 0.05, 2.6, 6), mat.darkWood, { position: polar(jr + dr, t, 1.3) });
  }
  judge.add(new BoxGeometry(3.2, 0.04, 2.0), mat.cloth, { position: polar(jr, ja, 2.6), rotation: [0.06, -ja + Math.PI / 2, 0] });
  judge.add(new CylinderGeometry(0.11, 0.13, 0.22, 10), mat.iron, { position: polar(jr - 0.1, ja + 0.04, 0.97) }); // the bell
  judge.build(root);

  // ---- Weapon rack with spare longswords and spears, practice pells -----------------------
  const rack = new Batch();
  const ra = -Math.PI * 0.18;
  const rr = 13.6;
  const rrot = [0, -ra + Math.PI / 2, 0];
  rack.add(new BoxGeometry(2.4, 0.1, 0.12), mat.darkWood, { position: polar(rr, ra, 1.25), rotation: rrot });
  rack.add(new BoxGeometry(2.4, 0.1, 0.12), mat.darkWood, { position: polar(rr, ra, 0.35), rotation: rrot });
  for (const off of [-1.15, 1.15]) rack.add(new BoxGeometry(0.1, 1.6, 0.4), mat.darkWood, { position: polar(rr, ra + off / rr, 0.8), rotation: rrot });
  rack.build(root);
  const blades = new Batch();
  for (let j = 0; j < 6; j++) {
    const t = ra + (-0.9 + j * 0.36) / rr;
    const lean = [0.18, -ra + Math.PI / 2, 0];
    blades.add(new BoxGeometry(0.045, 0.95, 0.008), mat.steel, { position: polar(rr - 0.12, t, 1.15), rotation: lean });
    blades.add(new BoxGeometry(0.22, 0.025, 0.03), mat.iron, { position: polar(rr - 0.2, t, 0.6), rotation: lean });
    blades.add(new BoxGeometry(0.03, 0.24, 0.03), mat.darkWood, { position: polar(rr - 0.24, t, 0.45), rotation: lean });
  }
  blades.build(root);
  const pells = new Batch();
  for (const [a, r] of [
    [Math.PI * 0.12, 14.2],
    [Math.PI * 0.2, 14.6],
  ]) {
    pells.add(new CylinderGeometry(0.14, 0.17, 1.9, 10), mat.wood, { position: polar(r, a, 0.95) });
    pells.add(new BoxGeometry(0.06, 0.05, 0.3), mat.darkWood, { position: polar(r, a, 1.45), rotation: [0, -a + 0.4, 0.2] });
    pells.add(new BoxGeometry(0.06, 0.04, 0.32), mat.darkWood, { position: polar(r, a, 1.2), rotation: [0, -a - 0.5, -0.15] });
  }
  pells.build(root);

  // ---- Barrels, crates and hay along the walls --------------------------------------------
  const spots = [];
  for (let k = 0; k < 14; k++) {
    let a;
    do a = rng() * Math.PI * 2;
    while (blocked(a) || Math.abs(Math.sin(a)) > 0.85);
    spots.push({ a, r: C.wallRadius - 1.6 - rng() * 1.2, kind: Math.floor(rng() * 3), turn: rng() * Math.PI, s: 0.85 + rng() * 0.3 });
  }
  const barrels = new InstancedMesh(new CylinderGeometry(0.33, 0.33, 0.9, 12), mat.wood, spots.length);
  const crates = new InstancedMesh(new BoxGeometry(0.75, 0.75, 0.75), mat.darkWood, spots.length);
  const hay = new InstancedMesh(new BoxGeometry(1.0, 0.55, 0.6), mat.straw, spots.length);
  const counts = [0, 0, 0];
  const sets = [barrels, crates, hay];
  for (const sp of spots) {
    const y = [0.45, 0.375, 0.275][sp.kind] * sp.s;
    dummy.position.set(...polar(sp.r, sp.a, y));
    dummy.rotation.set(0, sp.turn, 0);
    dummy.scale.setScalar(sp.s);
    dummy.updateMatrix();
    sets[sp.kind].setMatrixAt(counts[sp.kind]++, dummy.matrix);
  }
  sets.forEach((set, k) => {
    set.count = counts[k];
    set.castShadow = true;
    set.receiveShadow = true;
    root.add(set);
  });
  dummy.scale.setScalar(1);

  // ---- Torches along the wall's courtyard face --------------------------------------------
  const flameMat = new MeshStandardMaterial({ color: 0xffa24a, emissive: 0xff7a1a, emissiveIntensity: 2.4 });
  const torchAngles = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + 0.13;
    if (!blocked(a)) torchAngles.push(a);
  }
  const sconces = new InstancedMesh(new BoxGeometry(0.12, 0.45, 0.12), mat.iron, torchAngles.length);
  const flames = new InstancedMesh(new ConeGeometry(0.1, 0.28, 6), flameMat, torchAngles.length);
  torchAngles.forEach((a, i) => {
    dummy.position.set(...polar(C.wallRadius - C.wallThickness / 2 - 0.08, a, 2.6));
    dummy.rotation.set(0, -a + Math.PI / 2, 0);
    dummy.updateMatrix();
    sconces.setMatrixAt(i, dummy.matrix);
    dummy.position.y = 2.98;
    dummy.updateMatrix();
    flames.setMatrixAt(i, dummy.matrix);
  });
  root.add(sconces, flames);

  return { root, banners, materials: mat };
}

/**
 * A cloth banner (or flag) with a gentle curve, built as a subdivided plane so it can be
 * bent; it sways as a rigid piece (so motion blur sees it move correctly).
 */
function createBanner(material, width, height, flag = false) {
  const g = new PlaneGeometry(width, height, 6, 8);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    if (flag) pos.setZ(i, Math.sin((x / width + 0.5) * Math.PI * 1.5) * 0.08 * (x / width + 0.5));
    else pos.setZ(i, Math.sin((y / height + 0.5) * Math.PI) * 0.05 + Math.sin(x * 4) * 0.015);
  }
  // Hang from the top edge (banner) or the pole edge (flag).
  if (flag) g.translate(width / 2, 0, 0);
  else g.translate(0, -height / 2, 0);
  g.computeVertexNormals();
  const mesh = new Mesh(g, material);
  mesh.castShadow = true;
  const holder = new Group();
  holder.add(mesh);
  // A dark hem stripe for definition.
  const hem = new Mesh(new BoxGeometry(flag ? 0.04 : width, flag ? height : 0.06, 0.02), new MeshStandardMaterial({ color: new Color(0x1d1b19) }));
  if (flag) hem.position.set(0, 0, 0);
  else hem.position.set(0, -0.03, 0.01);
  holder.add(hem);
  return holder;
}
