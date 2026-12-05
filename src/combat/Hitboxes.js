import { Vector3 } from 'three';
import { BODY } from '../warrior/WarriorRig.js';

/**
 * Capsule hit volumes, each attached to one bone of the rig and fitted tightly to the
 * geometric armour (bone-local endpoints + radius). Hands, feet and the cloth skirt are
 * deliberately left out: no phantom volumes outside what you can see.
 */
export function hitboxDefinitions(rig) {
  const defs = [
    // Helm ≈ 0.224 wide, 0.254 tall around head-local y = 0.11.
    { name: 'head', zone: 'head', bone: rig.head, a: [0, 0.095, 0], b: [0, 0.125, 0], r: 0.115 },
    { name: 'neck', zone: 'neck', bone: rig.neck, a: [0, -0.02, 0], b: [0, 0.07, 0], r: 0.055 },
    // Breastplate: two overlapping capsules give its width without bulging its depth.
    { name: 'chestL', zone: 'torso', bone: rig.chest, a: [-0.075, 0.07, 0], b: [-0.085, 0.25, 0], r: 0.115 },
    { name: 'chestR', zone: 'torso', bone: rig.chest, a: [0.075, 0.07, 0], b: [0.085, 0.25, 0], r: 0.115 },
    { name: 'abdomen', zone: 'abdomen', bone: rig.spine, a: [0, 0, 0], b: [0, 0.14, 0], r: 0.11 },
    { name: 'pelvis', zone: 'pelvis', bone: rig.pelvis, a: [-0.065, -0.03, 0], b: [0.065, -0.03, 0], r: 0.12 },
  ];
  for (const arm of rig.arms) {
    const tag = arm.side < 0 ? 'L' : 'R';
    defs.push(
      { name: `upperArm${tag}`, zone: 'upperArm', bone: arm.upper, a: [0, 0.02, 0], b: [0, BODY.upperArm - 0.02, 0], r: 0.056 },
      { name: `forearm${tag}`, zone: 'forearm', bone: arm.fore, a: [0, 0.02, 0], b: [0, BODY.forearm - 0.04, 0], r: 0.05 },
    );
  }
  for (const leg of rig.legs) {
    const tag = leg.side < 0 ? 'L' : 'R';
    defs.push(
      { name: `thigh${tag}`, zone: 'thigh', bone: leg.thigh, a: [0, 0.03, 0], b: [0, BODY.thigh - 0.03, 0], r: 0.072 },
      { name: `shin${tag}`, zone: 'shin', bone: leg.shin, a: [0, 0.03, 0], b: [0, BODY.shin - 0.02, 0], r: 0.055 },
    );
  }
  return defs;
}

/**
 * World-space capsules for the current and previous simulation tick, so blades can be
 * swept against a body that is itself moving (ducking, leaning, stepping).
 */
export class Hitboxes {
  constructor(rig) {
    this.boxes = hitboxDefinitions(rig).map((d) => ({
      name: d.name,
      zone: d.zone,
      bone: d.bone,
      r: d.r,
      a: new Vector3(...d.a),
      b: new Vector3(...d.b),
      prevA: new Vector3(),
      prevB: new Vector3(),
      currA: new Vector3(),
      currB: new Vector3(),
    }));
  }

  /** Read world capsules from the (already posed, matrix-updated) rig. */
  capture(reset = false) {
    for (const box of this.boxes) {
      if (!reset) {
        box.prevA.copy(box.currA);
        box.prevB.copy(box.currB);
      }
      box.currA.copy(box.a).applyMatrix4(box.bone.matrixWorld);
      box.currB.copy(box.b).applyMatrix4(box.bone.matrixWorld);
      if (reset) {
        box.prevA.copy(box.currA);
        box.prevB.copy(box.currB);
      }
    }
  }
}
