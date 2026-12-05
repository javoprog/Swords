import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _one = new Vector3(1, 1, 1);
const _at = new Vector3();

/**
 * Longsword geometry (metres) in the sword frame: origin at the grip centre, +Y toward the
 * tip, ±X the edges (+X = true edge), ±Z the flats.
 */
export const SWORD = Object.freeze({
  gripHalf: 0.115,
  guardY: 0.125,
  guardWidth: 0.26,
  bladeStart: 0.135,
  tipY: 1.04,
  bladeWidth: 0.05,
  bladeThickness: 0.008,
  pommelY: -0.145,
  rightHandY: 0.06, // upper hand, against the cross
  leftHandY: -0.075, // lower hand, by the pommel
  trailBaseY: 0.5,
});

export const SWORD_POINTS = Object.freeze({
  rightGrip: new Vector3(0, SWORD.rightHandY, 0),
  leftGrip: new Vector3(0, SWORD.leftHandY, 0),
  tip: new Vector3(0, SWORD.tipY, 0),
  trailBase: new Vector3(0, SWORD.trailBaseY, 0),
  pommel: new Vector3(0, SWORD.pommelY - 0.02, 0),
  guardLeft: new Vector3(-SWORD.guardWidth / 2, SWORD.guardY, 0),
  guardRight: new Vector3(SWORD.guardWidth / 2, SWORD.guardY, 0),
});

/**
 * Physical parameters for the driven body. Mass and inertia are *effective* values: a
 * 1.4 kg sword plus the share of hands and forearms that has to move with it.
 */
export const SWORD_PHYSICS = Object.freeze({
  mass: 3.0,
  inertia: new Vector3(0.3, 0.006, 0.3),
  com: new Vector3(0, 0.22, 0),
  gravityCompensation: 0.85,
});

/** Lenticular-diamond blade with a ricasso and a tapering point, flat shaded. */
function createBladeGeometry() {
  const hw = SWORD.bladeWidth / 2;
  const ht = SWORD.bladeThickness / 2;
  const y0 = SWORD.bladeStart;
  const y3 = SWORD.tipY;
  // [y, half-width, half-thickness]
  const rings = [
    [y0, hw * 1.04, ht],
    [y0 + 0.06, hw, ht],
    [y3 - 0.16, hw * 0.66, ht * 0.85],
    [y3, 0, 0],
  ];
  const section = (w, t) => [
    [w, 0],
    [0, t],
    [-w, 0],
    [0, -t],
  ];
  const positions = [];
  const push = (a, b, c) => positions.push(...a, ...b, ...c);
  for (let r = 0; r < rings.length - 1; r++) {
    const [ya, wa, ta] = rings[r];
    const [yb, wb, tb] = rings[r + 1];
    const sa = section(wa, ta);
    const sb = section(wb, tb);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      const a0 = [sa[i][0], ya, sa[i][1]];
      const a1 = [sa[j][0], ya, sa[j][1]];
      const b0 = [sb[i][0], yb, sb[i][1]];
      const b1 = [sb[j][0], yb, sb[j][1]];
      push(a0, b0, a1);
      if (r < rings.length - 2) push(a1, b0, b1);
    }
  }
  // Base cap (hidden by the cross, but keeps the mesh closed for shadows).
  const s0 = section(rings[0][1], rings[0][2]);
  const base = s0.map(([x, z]) => [x, y0, z]);
  push(base[0], base[1], base[2]);
  push(base[0], base[2], base[3]);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

export class Longsword {
  constructor() {
    this.object = new Group();
    this.object.name = 'Longsword';

    const steel = new MeshStandardMaterial({ color: 0xd2d7dc, metalness: 0.92, roughness: 0.24, flatShading: true });
    const darkSteel = new MeshStandardMaterial({ color: 0x5f646b, metalness: 0.85, roughness: 0.38, flatShading: true });
    const leather = new MeshStandardMaterial({ color: 0x3f2616, metalness: 0.0, roughness: 0.85, flatShading: true });
    const fullerMat = new MeshStandardMaterial({ color: 0x7f868e, metalness: 0.9, roughness: 0.3 });
    this.materials = [steel, darkSteel, leather, fullerMat];

    // Parts are merged per material: four draws per sword instead of ten.
    const parts = new Map();
    const add = (geometry, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      _m.compose(_at.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _one);
      const g = geometry.clone().applyMatrix4(_m);
      if (!parts.has(material)) parts.set(material, []);
      parts.get(material).push(g.index ? g.toNonIndexed() : g);
    };

    add(createBladeGeometry(), steel);

    // Fullers: a shallow darker groove down both flats.
    const fullerLength = 0.55;
    const fuller = new BoxGeometry(0.011, fullerLength, 0.0012);
    const fy = SWORD.bladeStart + 0.04 + fullerLength / 2;
    add(fuller, fullerMat, 0, fy, SWORD.bladeThickness / 2 - 0.0004);
    add(fuller, fullerMat, 0, fy, -SWORD.bladeThickness / 2 + 0.0004);

    // Cross (quillons) with flared terminals.
    add(new BoxGeometry(SWORD.guardWidth, 0.018, 0.022), darkSteel, 0, SWORD.guardY, 0);
    const terminal = new BoxGeometry(0.022, 0.03, 0.028);
    add(terminal, darkSteel, SWORD.guardWidth / 2, SWORD.guardY - 0.004, 0, 0, 0, 0.25);
    add(terminal, darkSteel, -SWORD.guardWidth / 2, SWORD.guardY - 0.004, 0, 0, 0, -0.25);
    add(new BoxGeometry(0.05, 0.028, 0.03), darkSteel, 0, SWORD.guardY + 0.005, 0); // langet block

    // Leather grip and a wheel pommel with a peen.
    add(new CylinderGeometry(0.0155, 0.017, SWORD.gripHalf * 2, 8), leather);
    add(new CylinderGeometry(0.034, 0.034, 0.026, 12), darkSteel, 0, SWORD.pommelY, 0, Math.PI / 2, 0, 0);
    add(new CylinderGeometry(0.007, 0.009, 0.014, 6), darkSteel, 0, SWORD.pommelY - 0.038, 0);

    for (const [material, list] of parts) {
      const mesh = new Mesh(list.length === 1 ? list[0] : mergeGeometries(list, false), material);
      mesh.castShadow = true;
      this.object.add(mesh);
    }
  }

  /** Wireframe twin, used by the debug view to show the target pose the muscles chase. */
  createGhost(color = 0x7cff9b) {
    const ghost = this.object.clone(true);
    const material = new MeshStandardMaterial({ color, wireframe: true, transparent: true, opacity: 0.55 });
    ghost.traverse((o) => {
      if (o.isMesh) {
        o.material = material;
        o.castShadow = false;
      }
    });
    return ghost;
  }
}
