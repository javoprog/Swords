import { Group, IcosahedronGeometry, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { SWORD_POINTS } from '../warrior/Longsword.js';

const _v = new Vector3();

/**
 * Developer overlay (toggle with `): the target pose the sword's muscles are chasing as a
 * wireframe ghost, plus markers for the grips and elbows the IK solved for.
 */
export class DebugView {
  constructor(scene, warriors) {
    this.group = new Group();
    this.group.visible = false;
    this.entries = warriors.map((w) => {
      const ghost = w.sword.createGhost();
      const dot = (color, r = 0.025) => {
        const m = new Mesh(new IcosahedronGeometry(r, 1), new MeshBasicMaterial({ color, depthTest: false }));
        m.renderOrder = 10;
        this.group.add(m);
        return m;
      };
      this.group.add(ghost);
      return {
        warrior: w,
        ghost,
        gripR: dot(0xffd84a),
        gripL: dot(0xffd84a),
        elbowR: dot(0x4ad8ff, 0.02),
        elbowL: dot(0x4ad8ff, 0.02),
        anchor: dot(0xff4a8a, 0.02),
      };
    });
    scene.add(this.group);
  }

  get visible() {
    return this.group.visible;
  }

  toggle() {
    this.group.visible = !this.group.visible;
  }

  update() {
    if (!this.group.visible) return;
    for (const e of this.entries) {
      const { body, rig } = e.warrior;
      e.ghost.position.copy(body.target.position);
      e.ghost.quaternion.copy(body.target.quaternion);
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
