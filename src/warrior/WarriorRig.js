import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  Vector3,
} from 'three';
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

/** Render layer for parts a helmet-mounted lens must not see (its own helm and neck). */
export const FIRST_PERSON_HIDDEN_LAYER = 2;

export const ARM_REACH = BODY.upperArm + BODY.forearm;
export const LEG_REACH = BODY.thigh + BODY.shin;
const MAX_PROTRACTION = 0.045; // how far the shoulder girdle can slide toward a far target

const _v0 = new Vector3();
const _v1 = new Vector3();
const _v2 = new Vector3();
const _pole = new Vector3();
const _axis = new Vector3();
const _q = new Quaternion();
const _qa = new Quaternion();
const _qb = new Quaternion();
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
    armor: new MeshStandardMaterial({ color: 0x8e949b, metalness: 0.78, roughness: 0.36, flatShading: true }),
    darkArmor: new MeshStandardMaterial({ color: 0x4a4f56, metalness: 0.7, roughness: 0.45, flatShading: true }),
    cloth: new MeshStandardMaterial({ color: 0x2c2a2f, metalness: 0.0, roughness: 0.92, flatShading: true }),
    leather: new MeshStandardMaterial({ color: 0x4d3322, metalness: 0.05, roughness: 0.8, flatShading: true }),
    accent: new MeshStandardMaterial({ color: accentColor, metalness: 0.05, roughness: 0.75, flatShading: true }),
    skirt: new MeshStandardMaterial({ color: accentColor, metalness: 0.05, roughness: 0.8, flatShading: true, side: DoubleSide }),
    visor: new MeshBasicMaterial({ color: 0x050505 }),
  };
}

/**
 * Articulated geometric warrior: a bone hierarchy of plain Object3Ds dressed in faceted
 * primitives (helm, breastplate, tabard skirt, plated limbs).
 *
 * Posing is split in two:
 *  • applyTorso(pose)    — root, pelvis, spine and chest (forward kinematics). Cheap, and
 *                          also run by the simulation to find the shoulders each tick.
 *  • applyFullPose(pose) — torso + head stabilisation + two-bone IK for both legs (feet
 *                          planted) and both arms (hands locked to the sword's grip).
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

  _part(parent, geometry, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    parent.add(mesh);
    return mesh;
  }

  _dress() {
    const m = this.materials;
    const part = this._part.bind(this);

    // Pelvis: hips, belt and the tabard skirt.
    part(this.pelvis, new CylinderGeometry(0.155, 0.135, 0.16, 6), m.cloth, 0, -0.01, 0).scale.set(1, 1, 0.72);
    part(this.pelvis, new CylinderGeometry(0.162, 0.162, 0.045, 8), m.leather, 0, 0.065, 0).scale.set(1, 1, 0.76);
    part(this.pelvis, new CylinderGeometry(0.17, 0.235, 0.3, 8, 1, true), m.skirt, 0, -0.15, 0).scale.set(1, 1, 0.8);

    // Spine (abdomen) and chest (breastplate with a keel, gorget, pauldrons).
    part(this.spine, new CylinderGeometry(0.135, 0.145, 0.19, 6), m.cloth, 0, 0.08, 0).scale.set(1, 1, 0.72);
    part(this.chest, new CylinderGeometry(0.205, 0.15, 0.32, 6), m.armor, 0, 0.16, 0).scale.set(1, 1, 0.66);
    part(this.chest, new BoxGeometry(0.05, 0.26, 0.012), m.accent, 0, 0.15, -0.121, -0.11, 0, 0);
    part(this.chest, new CylinderGeometry(0.07, 0.11, 0.07, 6), m.darkArmor, 0, 0.33, 0);
    for (const side of [-1, 1]) {
      const pauldron = part(this.chest, new IcosahedronGeometry(0.085, 0), m.armor, side * 0.2, 0.275, 0);
      pauldron.scale.set(1.15, 0.8, 1.05);
    }

    // Neck and helm (visor slit, crest).
    part(this.neck, new CylinderGeometry(0.045, 0.05, 0.1, 6), m.cloth, 0, 0.03, 0);
    part(this.head, new IcosahedronGeometry(0.118, 1), m.armor, 0, 0.11, 0).scale.set(0.95, 1.08, 1.02);
    part(this.head, new BoxGeometry(0.15, 0.014, 0.03), m.visor, 0, 0.122, -0.105);
    part(this.head, new BoxGeometry(0.018, 0.045, 0.2), m.accent, 0, 0.235, 0.005);
    part(this.head, new CylinderGeometry(0.1, 0.12, 0.05, 8), m.darkArmor, 0, 0.0, 0); // bevor

    // Arms: sleeve, rerebrace, couter, vambrace, gauntlet.
    for (const arm of this.arms) {
      const ua = BODY.upperArm;
      const fa = BODY.forearm;
      part(arm.upper, new CapsuleGeometry(0.046, ua - 0.06, 3, 8), m.cloth, 0, ua / 2, 0);
      part(arm.upper, new CylinderGeometry(0.052, 0.057, ua * 0.55, 7), m.armor, 0, ua * 0.58, 0);
      part(arm.fore, new IcosahedronGeometry(0.052, 0), m.armor, 0, 0, 0);
      part(arm.fore, new CylinderGeometry(0.038, 0.048, fa - 0.05, 7), m.armor, 0, (fa - 0.05) / 2 + 0.01, 0);
      part(arm.hand, new BoxGeometry(0.08, 0.09, 0.075), m.leather, 0, 0, 0);
    }

    // Legs: cuisse, poleyn, greave, sabaton.
    for (const leg of this.legs) {
      const th = BODY.thigh;
      const sh = BODY.shin;
      part(leg.thigh, new CylinderGeometry(0.06, 0.075, th - 0.02, 7), m.armor, 0, th / 2, 0);
      part(leg.shin, new IcosahedronGeometry(0.06, 0), m.armor, 0, 0, 0.022);
      part(leg.shin, new CylinderGeometry(0.044, 0.056, sh - 0.03, 7), m.armor, 0, sh / 2, 0);
      part(leg.foot, new BoxGeometry(0.1, 0.075, 0.26), m.darkArmor, 0, -0.04, -0.065);
    }
  }

  /**
   * Move the helm and neck to a layer the first-person camera does not render (they still
   * cast shadows when the shadow camera enables that layer).
   */
  hideFromFirstPerson(layer = FIRST_PERSON_HIDDEN_LAYER) {
    for (const bone of [this.head, this.neck]) {
      for (const child of bone.children) if (child.isMesh) child.layers.set(layer);
    }
  }

  /** Root, pelvis and spine chain from a pose (forward kinematics only). */
  applyTorso(p) {
    const lf = p.leanFwd;
    const ls = p.leanSide;
    const tw = p.twist;

    this.root.position.set(p.rootPos.x, 0, p.rootPos.z);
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
  }

  /** Highest pelvis origin for which both legs can still reach their (planted) feet. */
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
      maxY = Math.min(maxY, BODY.ankleY + foot.lift + vertical - BODY.hipY);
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
    const ankle = _v1.set(foot.pos.x, BODY.ankleY + foot.lift, foot.pos.z);
    // Knee points the way the toes point.
    _pole.addVectors(hip, ankle).multiplyScalar(0.5);
    _pole.x -= Math.sin(foot.yaw) * 0.6;
    _pole.z -= Math.cos(foot.yaw) * 0.6;

    solveTwoBone(hip, ankle, _pole, BODY.thigh, BODY.shin, _ik);
    quatFromYZ(_axis.subVectors(_ik.mid, hip), _ik.bendNormal, _q);
    setWorldQuaternion(leg.thigh, _q);
    quatFromYZ(_axis.subVectors(_ik.end, _ik.mid), _ik.bendNormal, _q);
    setWorldQuaternion(leg.shin, _q);

    _euler.set(foot.pitch, foot.yaw, 0, 'YXZ');
    _q.setFromEuler(_euler);
    setWorldQuaternion(leg.foot, _q);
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
    quatFromYZ(_axis.subVectors(_ik.mid, shoulder), _ik.bendNormal, _q);
    setWorldQuaternion(arm.upper, _q);
    quatFromYZ(_axis.subVectors(_ik.end, _ik.mid), _ik.bendNormal, _q);
    setWorldQuaternion(arm.fore, _q);
    setWorldQuaternion(arm.hand, handQuat);
  }
}
