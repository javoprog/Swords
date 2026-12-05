import { CapsuleGeometry, Group, IcosahedronGeometry, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { SWORD_POINTS } from '../warrior/Longsword.js';

const _v = new Vector3();
const _a = new Vector3();
const _b = new Vector3();
const UP = new Vector3(0, 1, 0);

const ZONE_COLORS = {
  head: 0xff4a4a,
  neck: 0xff4a4a,
  torso: 0xff9a3a,
  abdomen: 0xffc23a,
  pelvis: 0xffd84a,
  upperArm: 0x8ad8ff,
  forearm: 0x8ad8ff,
  thigh: 0xa48aff,
  shin: 0xa48aff,
};

/**
 * Developer overlay (toggle with `): the target pose the sword's muscles are chasing as a
 * wireframe ghost, the hit capsules colour-coded by zone, grip / elbow / anchor markers,
 * and the last steel or flesh contact point.
 */
export class DebugView {
  constructor(scene, warriors) {
    this.group = new Group();
    this.group.visible = false;
    const dot = (color, r = 0.025) => {
      const m = new Mesh(new IcosahedronGeometry(r, 1), new MeshBasicMaterial({ color, depthTest: false }));
      m.renderOrder = 10;
      this.group.add(m);
      return m;
    };
    this.entries = warriors.map((w) => {
      const ghost = w.sword.createGhost();
      this.group.add(ghost);
      const capsules = w.hitboxes.boxes.map((box) => {
        const length = box.a.distanceTo(box.b);
        const mesh = new Mesh(
          new CapsuleGeometry(box.r, Math.max(1e-3, length), 3, 10),
          new MeshBasicMaterial({ color: ZONE_COLORS[box.zone], wireframe: true, transparent: true, opacity: 0.45 }),
        );
        this.group.add(mesh);
        return { box, mesh };
      });
      return {
        warrior: w,
        ghost,
        capsules,
        gripR: dot(0xffd84a),
        gripL: dot(0xffd84a),
        elbowR: dot(0x4ad8ff, 0.02),
        elbowL: dot(0x4ad8ff, 0.02),
        anchor: dot(0xff4a8a, 0.02),
      };
    });
    this.contact = dot(0xffffff, 0.035);
    this.contactAge = Infinity;
    scene.add(this.group);
  }

  get visible() {
    return this.group.visible;
  }

  toggle() {
    this.group.visible = !this.group.visible;
  }

  markContact(point) {
    this.contact.position.copy(point);
    this.contactAge = 0;
  }

  update(dt = 0) {
    if (!this.group.visible) return;
    this.contactAge += dt;
    this.contact.visible = this.contactAge < 1.5;
    for (const e of this.entries) {
      const { body, rig } = e.warrior;
      const standing = !e.warrior.down;
      e.ghost.visible = standing;
      e.ghost.position.copy(body.target.position);
      e.ghost.quaternion.copy(body.target.quaternion);
      // Capsules from the rendered pose (the simulation uses the same definitions).
      for (const { box, mesh } of e.capsules) {
        mesh.visible = standing;
        _a.copy(box.a).applyMatrix4(box.bone.matrixWorld);
        _b.copy(box.b).applyMatrix4(box.bone.matrixWorld);
        mesh.position.addVectors(_a, _b).multiplyScalar(0.5);
        _v.subVectors(_b, _a);
        if (_v.lengthSq() > 1e-10) mesh.quaternion.setFromUnitVectors(UP, _v.normalize());
      }
      const obj = e.warrior.sword.object;
      e.gripR.position.copy(SWORD_POINTS.rightGrip).applyMatrix4(obj.matrixWorld);
      e.gripL.position.copy(SWORD_POINTS.leftGrip).applyMatrix4(obj.matrixWorld);
      rig.arms[1].fore.getWorldPosition(_v);
      e.elbowR.position.copy(_v);
      rig.arms[0].fore.getWorldPosition(_v);
      e.elbowL.position.copy(_v);
      e.anchor.position.copy(e.warrior.anchor);
    }
  }
}
