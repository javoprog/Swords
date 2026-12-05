import {
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Group,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createIKResult, quatFromYZ, setWorldQuaternion, solveTwoBone } from '../ik/TwoBoneIK.js';
import { SWORD_POINTS } from './Longsword.js';

/**
 * Body proportions (metres) of a ~1.8 m fencer. Bones point down their own +Y axis.
 * Root space: +X right, +Y up, −Z forward.
 */
export const BODY = Object.freeze({
  standPelvisY: 0.935,
  crouchDrop: 0.3,
  hipX: 0.095,
  hipY: -0.06,
  thigh: 0.44,
  shin: 0.43,
  ankleY: 0.075,
  spineY: 0.09,
  chestY: 0.16,
  neckY: 0.3,
  headY: 0.09,
  shoulderX: 0.185,
  shoulderY: 0.25,
  upperArm: 0.29,
  forearm: 0.27,
});

/** Render layer for parts the head-mounted lens must not see (its own helm and neck). */
export const FIRST_PERSON_HIDDEN_LAYER = 2;

export const ARM_REACH = BODY.upperArm + BODY.forearm;
export const LEG_REACH = BODY.thigh + BODY.shin;
const MAX_PROTRACTION = 0.045; // how far the shoulder girdle can slide toward a far target

/**
 * The trunk as the elbows must see it, chest-local: an elliptic cylinder per band
 * (breastplate above, abdomen below), already widened by the elbow's own radius.
 */
const TRUNK_BANDS = Object.freeze([
  { y0: 0.0, y1: 0.36, rx: 0.2 + 0.055, rz: 0.136 + 0.055 },
  { y0: -0.24, y1: 0.0, rx: 0.15 + 0.055, rz: 0.11 + 0.055 },
]);

/** Tabard flaps: azimuth (0 = back, π = front, toward +X positive) and the leg they follow. */
const FLAPS = Object.freeze([
  { name: 'frontL', azimuth: Math.PI + 0.5, leg: 0 },
  { name: 'frontR', azimuth: Math.PI - 0.5, leg: 1 },
  { name: 'backL', azimuth: -0.5, leg: 0 },
  { name: 'backR', azimuth: 0.5, leg: 1 },
]);
const FLAP = Object.freeze({ top: 0.165, bottom: 0.2, length: 0.3, arc: 0.95, beltY: 0.04, zScale: 0.8 });

const _v0 = new Vector3();
const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _pole = new Vector3();
const _axis = new Vector3();
const _dir = new Vector3();
const _n = new Vector3();
const _cross = new Vector3();
const _bend = new Vector3();
const _q = new Quaternion();
const _qa = new Quaternion();
const _qb = new Quaternion();
const _m = new Matrix4();
const _euler = new Euler(0, 0, 0, 'YXZ');
const _ik = createIKResult();

function bone(parent, name, x = 0, y = 0, z = 0) {
  const b = new Object3D();
  b.name = name;
  b.position.set(x, y, z);
  b.rotation.order = 'YXZ';
  parent.add(b);
  return b;
}

function createMaterials(accent) {
  const accentColor = new Color(accent);
  return {
    armor: new MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.82, roughness: 0.3 }),
    darkArmor: new MeshStandardMaterial({ color: 0x50555c, metalness: 0.75, roughness: 0.42 }),
    cloth: new MeshStandardMaterial({ color: 0x2c2a2f, metalness: 0.0, roughness: 0.92 }),
    leather: new MeshStandardMaterial({ color: 0x4d3322, metalness: 0.05, roughness: 0.78 }),
    accent: new MeshStandardMaterial({ color: accentColor, metalness: 0.05, roughness: 0.75 }),
    tabard: new MeshStandardMaterial({ color: accentColor, metalness: 0.02, roughness: 0.85, side: DoubleSide }),
    visor: new MeshBasicMaterial({ color: 0x050505, side: DoubleSide }),
  };
}

/** Lathe from (radius, height) pairs. */
const lathe = (points, segments) => new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), segments);

/**
 * Collects the static armour pieces of each bone and merges them per material, so a whole
 * limb segment costs one draw call per material however many pieces it is built from.
 */
class PartBuilder {
  constructor() {
    this.groups = new Map();
  }

  add(boneObj, geometry, material, { position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1] } = {}) {
    _m.compose(
      _v0.set(...position),
      _q.setFromEuler(_euler.set(rotation[0], rotation[1], rotation[2], 'XYZ')),
      _v1.set(...scale),
    );
    geometry.applyMatrix4(_m);
    const key = `${boneObj.uuid}|${material.uuid}`;
    if (!this.groups.has(key)) this.groups.set(key, { bone: boneObj, material, parts: [] });
    this.groups.get(key).parts.push(geometry);
  }

  build() {
    for (const { bone: b, material, parts } of this.groups.values()) {
      const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
      for (const p of parts) if (p !== geometry) p.dispose();
      geometry.computeBoundingSphere();
      b.add(new Mesh(geometry, material));
    }
  }
}

/**
 * Articulated geometric warrior: a bone hierarchy of plain Object3Ds dressed in clean,
 * low-poly plate — lathed helm, breastplate and gorget, domed pauldrons, tapered plated
 * limbs, rounded gauntlets and sabatons — and a tabard split into four hinged flaps that
 * open with the legs instead of being pierced by them.
 *
 * Posing is split in two:
 *  • applyTorso(pose)    — root, pelvis, spine and chest (forward kinematics). Cheap, and
 *                          also run by the simulation to find the shoulders each tick.
 *  • applyFullPose(pose) — torso + head stabilisation + two-bone IK for both legs (feet
 *                          planted) and both arms (hands locked to the sword's grip, elbows
 *                          kept clear of the breastplate), then the tabard.
 */
export class WarriorRig {
  constructor({ accent = 0x8e2a22, name = 'Warrior' } = {}) {
    this.materials = createMaterials(accent);
    this.root = new Group();
    this.root.name = name;

    this.pelvis = bone(this.root, 'pelvis', 0, BODY.standPelvisY, 0);
    this.spine = bone(this.pelvis, 'spine', 0, BODY.spineY, 0);
    this.chest = bone(this.spine, 'chest', 0, BODY.chestY, 0);
    this.neck = bone(this.chest, 'neck', 0, BODY.neckY, 0);
    this.head = bone(this.neck, 'head', 0, BODY.headY, 0);

    this.arms = [-1, 1].map((side) => {
      const tag = side < 0 ? 'L' : 'R';
      const rest = new Vector3(side * BODY.shoulderX, BODY.shoulderY, 0);
      const upper = bone(this.chest, `upperArm${tag}`, rest.x, rest.y, rest.z);
      const fore = bone(upper, `forearm${tag}`, 0, BODY.upperArm, 0);
      const hand = bone(fore, `hand${tag}`, 0, BODY.forearm, 0);
      return { side, rest, upper, fore, hand };
    });

    this.legs = [-1, 1].map((side) => {
      const tag = side < 0 ? 'L' : 'R';
      const thigh = bone(this.pelvis, `thigh${tag}`, side * BODY.hipX, BODY.hipY, 0);
      const shin = bone(thigh, `shin${tag}`, 0, BODY.thigh, 0);
      const foot = bone(shin, `foot${tag}`, 0, BODY.shin, 0);
      return { side, thigh, shin, foot };
    });

    this._dress();
    this.root.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
  }

  _dress() {
    const m = this.materials;
    const P = new PartBuilder();
    const ua = BODY.upperArm;
    const fa = BODY.forearm;
    const th = BODY.thigh;
    const sh = BODY.shin;

    // Pelvis: padded hips, belt and buckle.
    P.add(this.pelvis, new CylinderGeometry(0.152, 0.132, 0.17, 16), m.cloth, { position: [0, -0.01, 0], scale: [1, 1, 0.74] });
    P.add(this.pelvis, new CylinderGeometry(0.16, 0.16, 0.045, 18), m.leather, { position: [0, 0.065, 0], scale: [1, 1, 0.78] });
    P.add(this.pelvis, new RoundedBoxGeometry(0.05, 0.04, 0.012, 1, 0.006), m.darkArmor, { position: [0, 0.065, -0.128] });

    // Abdomen.
    P.add(this.spine, new CylinderGeometry(0.135, 0.145, 0.2, 16), m.cloth, { position: [0, 0.08, 0], scale: [1, 1, 0.74] });

    // Breastplate (lathed, flattened front to back), tabard stripe, gorget, pauldrons.
    const breast = [
      [0.15, 0.0],
      [0.168, 0.05],
      [0.19, 0.13],
      [0.198, 0.21],
      [0.19, 0.27],
      [0.16, 0.315],
      [0.115, 0.34],
    ];
    P.add(this.chest, lathe(breast, 18), m.armor, { scale: [1, 1, 0.68] });
    P.add(this.chest, new RoundedBoxGeometry(0.05, 0.25, 0.01, 1, 0.004), m.accent, { position: [0, 0.155, -0.137], rotation: [-0.09, 0, 0] });
    P.add(this.chest, lathe([[0.118, 0.3], [0.108, 0.345], [0.08, 0.385], [0.062, 0.395]], 16), m.darkArmor);
    for (const side of [-1, 1]) {
      P.add(this.chest, new SphereGeometry(0.088, 14, 7, 0, Math.PI * 2, 0, Math.PI * 0.52), m.armor, {
        position: [side * 0.205, 0.262, 0],
        rotation: [0, 0, -side * 0.38],
        scale: [1.12, 0.85, 1.05],
      });
    }

    // Neck and helm (lathed sallet, curved visor slit, crest).
    P.add(this.neck, new CylinderGeometry(0.045, 0.05, 0.1, 12), m.cloth, { position: [0, 0.03, 0] });
    const helm = [
      [0.104, -0.012],
      [0.118, 0.035],
      [0.123, 0.1],
      [0.12, 0.155],
      [0.104, 0.205],
      [0.072, 0.238],
      [0.03, 0.254],
      [0.0, 0.256],
    ];
    P.add(this.head, lathe(helm, 20), m.armor, { scale: [0.95, 1, 1.05] });
    P.add(this.head, new CylinderGeometry(0.122, 0.122, 0.014, 12, 1, true, Math.PI - 0.65, 1.3), m.visor, {
      position: [0, 0.122, 0],
      scale: [0.96, 1, 1.06],
    });
    P.add(this.head, new RoundedBoxGeometry(0.016, 0.04, 0.19, 1, 0.006), m.accent, { position: [0, 0.262, 0.005] });

    // Arms: sleeve, rerebrace, couter, vambrace, gauntlet.
    for (const arm of this.arms) {
      P.add(arm.upper, new CapsuleGeometry(0.045, ua - 0.06, 3, 10), m.cloth, { position: [0, ua / 2, 0] });
      P.add(arm.upper, new CylinderGeometry(0.052, 0.057, ua * 0.55, 14), m.armor, { position: [0, ua * 0.58, 0] });
      P.add(arm.fore, new SphereGeometry(0.05, 12, 8), m.armor);
      P.add(arm.fore, new CylinderGeometry(0.038, 0.047, fa - 0.05, 14), m.armor, { position: [0, (fa - 0.05) / 2 + 0.01, 0] });
      P.add(arm.hand, new RoundedBoxGeometry(0.08, 0.09, 0.075, 2, 0.016), m.leather);
    }

    // Legs: cuisse, poleyn, greave, sabaton.
    for (const leg of this.legs) {
      P.add(leg.thigh, new CylinderGeometry(0.06, 0.074, th - 0.02, 14), m.armor, { position: [0, th / 2, 0] });
      P.add(leg.shin, new SphereGeometry(0.058, 12, 8), m.armor, { position: [0, 0, 0.022] });
      P.add(leg.shin, new CylinderGeometry(0.044, 0.056, sh - 0.03, 14), m.armor, { position: [0, sh / 2, 0] });
      P.add(leg.foot, new RoundedBoxGeometry(0.1, 0.075, 0.26, 2, 0.022), m.darkArmor, { position: [0, -0.04, -0.065] });
    }
    P.build();
    this._tabard();
  }

  /** Four flaps hinged at the belt; updateTabard() swings each clear of its thigh. */
  _tabard() {
    const { top, bottom, length, arc, beltY, zScale } = FLAP;
    const geometry = new CylinderGeometry(top, bottom, length, 6, 1, true, -arc / 2, arc);
    // Hang from the hinge: top edge on the pivot, panel surface through the pivot.
    geometry.translate(0, -length / 2, -(top + bottom) / 2);
    this.flaps = FLAPS.map((f) => {
      const pivot = new Object3D();
      pivot.name = `tabard-${f.name}`;
      pivot.rotation.order = 'YXZ';
      pivot.position.set(Math.sin(f.azimuth) * top, beltY, Math.cos(f.azimuth) * top * zScale);
      pivot.rotation.y = f.azimuth;
      const mesh = new Mesh(geometry, this.materials.tabard);
      pivot.add(mesh);
      this.pelvis.add(pivot);
      // Bottom-edge sample points (pivot-local) for clearance checks.
      const edge = [-arc / 2, 0, arc / 2].map(
        (a) => new Vector3(Math.sin(a) * bottom, -length, Math.cos(a) * bottom - (top + bottom) / 2),
      );
      return { ...f, pivot, mesh, edge, opening: 0 };
    });
  }

  /**
   * Swing each flap open as far as its thigh swings toward it (front flaps follow the leg
   * forward, back flaps backward), plus a resting flare, so cloth never passes through
   * the leg it hangs over.
   */
  updateTabard() {
    this.pelvis.updateMatrixWorld(true);
    _qa.copy(this.pelvis.getWorldQuaternion(_qb)).invert();
    for (const f of this.flaps) {
      const leg = this.legs[f.leg];
      leg.thigh.getWorldQuaternion(_q);
      _dir.set(0, 1, 0).applyQuaternion(_q).applyQuaternion(_qa); // thigh direction, pelvis-local
      const out = _dir.x * Math.sin(f.azimuth) + _dir.z * Math.cos(f.azimuth);
      const swing = Math.atan2(out, -_dir.y); // may pass 90° when a deep crouch lifts the knee
      f.opening = Math.min(1.8, Math.max(0.06, swing + 0.02));
      f.pivot.rotation.x = -f.opening;
    }
  }

  /**
   * Move the helm and neck to a layer the first-person lens does not render (they still
   * cast shadows when the shadow camera enables that layer).
   */
  hideFromFirstPerson(layer = FIRST_PERSON_HIDDEN_LAYER) {
    for (const b of [this.head, this.neck]) {
      for (const child of b.children) if (child.isMesh) child.layers.set(layer);
    }
  }

  /** Triangles drawn per warrior (for the performance budget). */
  triangleCount() {
    let tris = 0;
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    return tris;
  }

  /** Root, pelvis and spine chain from a pose (forward kinematics only). */
  applyTorso(p) {
    const lf = p.leanFwd;
    const ls = p.leanSide;
    const tw = p.twist;

    this.root.position.copy(p.rootPos);
    this.root.rotation.set(0, p.yaw, 0);

    // Hips counter a side lean (like a real body keeping balance) and carry the weight shift.
    const px = -ls * 0.07;
    const pz = -p.shiftFwd;
    let py = BODY.standPelvisY - p.crouch * BODY.crouchDrop + p.bob;
    py = Math.min(py, this._maxPelvisHeight(p, px, pz));
    this.pelvis.position.set(px, py, pz);

    this.pelvis.rotation.set(-lf * 0.22, tw * 0.25, -ls * 0.18);
    this.spine.rotation.set(-lf * 0.4, tw * 0.33, -ls * 0.42);
    this.chest.rotation.set(-lf * 0.38 + p.breath, tw * 0.42, -ls * 0.4);
    for (const arm of this.arms) arm.upper.position.copy(arm.rest);

    this.root.updateMatrixWorld(true);
    this._seatPelvis(p);
  }

  /**
   * Exact reach check with the pelvis as posed (its lean and twist move the hip joints):
   * if a leg still can't reach its foot — steep ground, a long downhill step — sink the
   * hips the rest of the way, so no foot ever floats above the slope.
   */
  _seatPelvis(p) {
    const reach = LEG_REACH * 0.995;
    let drop = 0;
    for (let i = 0; i < 2; i++) {
      const foot = p.feet[i];
      const hip = this.legs[i].thigh.getWorldPosition(_v0);
      const dx = foot.pos.x - hip.x;
      const dz = foot.pos.z - hip.z;
      const vertical = Math.sqrt(Math.max(0, reach * reach - dx * dx - dz * dz));
      drop = Math.max(drop, hip.y - (foot.pos.y + BODY.ankleY + foot.lift + vertical));
    }
    if (drop > 1e-9) {
      this.pelvis.position.y -= Math.min(drop, 0.35);
      this.root.updateMatrixWorld(true);
    }
  }

  /**
   * Highest pelvis origin (relative to the root) for which both legs can still reach their
   * planted feet — on a slope the downhill leg sets it, so the hips sink to stand across it.
   */
  _maxPelvisHeight(p, px, pz) {
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    const reach = LEG_REACH * 0.99;
    let maxY = Infinity;
    for (let i = 0; i < 2; i++) {
      const foot = p.feet[i];
      const dx = foot.pos.x - p.rootPos.x;
      const dz = foot.pos.z - p.rootPos.z;
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      const hx = px + (i === 0 ? -1 : 1) * BODY.hipX;
      const h2 = (lx - hx) ** 2 + (lz - pz) ** 2;
      const vertical = Math.sqrt(Math.max(0, reach * reach - h2));
      maxY = Math.min(maxY, foot.pos.y - p.rootPos.y + BODY.ankleY + foot.lift + vertical - BODY.hipY);
    }
    return Math.max(maxY, 0.45);
  }

  /** Midpoint of the shoulders in world space: the frame the guard is built around. */
  getAnchor(out) {
    return this.chest.localToWorld(out.set(0, BODY.shoulderY, 0));
  }

  getShoulder(index, out) {
    return this.chest.localToWorld(out.copy(this.arms[index].rest));
  }

  applyFullPose(p) {
    this.applyTorso(p);
    this._applyHead(p);
    this._applyLeg(this.legs[0], p.feet[0]);
    this._applyLeg(this.legs[1], p.feet[1]);

    const right = _v2.copy(SWORD_POINTS.rightGrip).applyQuaternion(p.swordQuat).add(p.swordPos);
    this._applyArm(this.arms[1], right, p.swordQuat);
    const left = _v2.copy(SWORD_POINTS.leftGrip).applyQuaternion(p.swordQuat).add(p.swordPos);
    this._applyArm(this.arms[0], left, p.swordQuat);
    this.updateTabard();
  }

  /** Head stays level and tracks its look target; the neck takes part of the turn. */
  _applyHead(p) {
    _euler.set(p.headPitch, p.yaw + p.headYaw, 0, 'YXZ');
    _qa.setFromEuler(_euler);
    this.chest.getWorldQuaternion(_qb);
    _q.slerpQuaternions(_qb, _qa, 0.45);
    setWorldQuaternion(this.neck, _q);
    setWorldQuaternion(this.head, _qa);
  }

  _applyLeg(leg, foot) {
    const hip = leg.thigh.getWorldPosition(_v0);
    const ankle = _v1.set(foot.pos.x, foot.pos.y + BODY.ankleY + foot.lift, foot.pos.z);
    // Knee points the way the toes point.
    _pole.addVectors(hip, ankle).multiplyScalar(0.5);
    _pole.x -= Math.sin(foot.yaw) * 0.6;
    _pole.z -= Math.cos(foot.yaw) * 0.6;

    solveTwoBone(hip, ankle, _pole, BODY.thigh, BODY.shin, _ik);
    quatFromYZ(_axis.subVectors(_ik.mid, hip), _ik.bendNormal, _q);
    setWorldQuaternion(leg.thigh, _q);
    quatFromYZ(_axis.subVectors(_ik.end, _ik.mid), _ik.bendNormal, _q);
    setWorldQuaternion(leg.shin, _q);

    _euler.set(foot.pitch, foot.yaw, foot.roll ?? 0, 'YXZ');
    _q.setFromEuler(_euler);
    setWorldQuaternion(leg.foot, _q);
  }

  /** How far a world point sits outside the trunk, as seen by an elbow (< 1 is inside). */
  trunkClearance(worldPoint) {
    const local = this.chest.worldToLocal(_v3.copy(worldPoint));
    let worst = Infinity;
    for (const b of TRUNK_BANDS) {
      if (local.y < b.y0 || local.y > b.y1) continue;
      worst = Math.min(worst, (local.x / b.rx) ** 2 + (local.z / b.rz) ** 2);
    }
    return worst;
  }

  _applyArm(arm, target, handQuat) {
    const shoulder = this.chest.localToWorld(_v0.copy(arm.rest));

    // Shoulder girdle protraction: slide the shoulder toward a target that is almost
    // out of reach, the way a real fencer extends into a long point.
    _axis.subVectors(target, shoulder);
    const dist = _axis.length();
    const excess = dist - ARM_REACH * 0.97;
    if (excess > 0 && dist > 1e-6) {
      shoulder.addScaledVector(_axis, Math.min(excess, MAX_PROTRACTION) / dist);
      arm.upper.position.copy(this.chest.worldToLocal(_v1.copy(shoulder)));
      arm.upper.updateMatrixWorld();
    }

    // Elbows hang down and out, slightly behind the arm line.
    this.chest.getWorldQuaternion(_qa);
    _pole.set(arm.side * 0.45, -0.7, 0.25).applyQuaternion(_qa).add(shoulder);
    solveTwoBone(shoulder, target, _pole, BODY.upperArm, BODY.forearm, _ik);
    if (this.trunkClearance(_ik.mid) < 1) this._clearElbow(shoulder);

    quatFromYZ(_axis.subVectors(_ik.mid, shoulder), _ik.bendNormal, _q);
    setWorldQuaternion(arm.upper, _q);
    quatFromYZ(_axis.subVectors(_ik.end, _ik.mid), _ik.bendNormal, _q);
    setWorldQuaternion(arm.fore, _q);
    setWorldQuaternion(arm.hand, handQuat);
  }

  /**
   * The elbow would sink into the breastplate (an arm reaching across the body): swing it
   * about the shoulder–wrist line, the way a real elbow lifts out of the way, to the
   * nearest position that clears the trunk — or the clearest one available.
   */
  _clearElbow(shoulder) {
    _dir.subVectors(_ik.end, shoulder).normalize();
    _v1.subVectors(_ik.mid, shoulder);
    const along = _v1.dot(_dir);
    const out = Math.sqrt(Math.max(0, _v1.lengthSq() - along * along));
    const base = _n.copy(_ik.bendNormal);
    const cross = _cross.crossVectors(_dir, base);
    let bestScore = -Infinity;
    let bestAngle = 0;
    for (let k = 1; k <= 15; k++) {
      for (const sign of [1, -1]) {
        const a = sign * k * 0.2;
        _bend.copy(base).multiplyScalar(Math.cos(a)).addScaledVector(cross, Math.sin(a));
        _pole.copy(shoulder).addScaledVector(_dir, along).addScaledVector(_bend, out);
        const score = this.trunkClearance(_pole);
        if (score >= 1) {
          bestAngle = a;
          bestScore = Infinity;
          break;
        }
        if (score > bestScore) {
          bestScore = score;
          bestAngle = a;
        }
      }
      if (bestScore === Infinity) break;
    }
    _ik.bendNormal.copy(base).multiplyScalar(Math.cos(bestAngle)).addScaledVector(cross, Math.sin(bestAngle)).normalize();
    _ik.mid.copy(shoulder).addScaledVector(_dir, along).addScaledVector(_ik.bendNormal, out);
  }
}
