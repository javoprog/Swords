import { Vector3 } from 'three';
import { damp } from '../math/util.js';

const _desired = new Vector3();
const _look = new Vector3();

/**
 * Over-the-right-shoulder duel camera. It follows the player's (opponent-locked) facing
 * with critically damped smoothing, dips when crouching and frames both fighters.
 */
export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.position = new Vector3(0, 2, 6);
    this.look = new Vector3(0, 1.2, 0);
    this.distance = 2.9;
    this.height = 1.95;
    this.shoulder = 0.7;
    this.initialised = false;
  }

  update(dt, warrior) {
    const p = warrior.view;
    const s = Math.sin(p.yaw);
    const c = Math.cos(p.yaw);
    const fx = -s;
    const fz = -c;
    const rx = c;
    const rz = -s;

    const height = this.height - p.crouch * 0.28;
    _desired.set(
      p.rootPos.x - fx * this.distance + rx * this.shoulder,
      height,
      p.rootPos.z - fz * this.distance + rz * this.shoulder,
    );
    _look.set(p.rootPos.x + fx * 2.0 + rx * 0.15, 1.2 - p.crouch * 0.2, p.rootPos.z + fz * 2.0 + rz * 0.15);

    if (!this.initialised) {
      this.position.copy(_desired);
      this.look.copy(_look);
      this.initialised = true;
    } else {
      this.position.lerp(_desired, damp(7, dt));
      this.look.lerp(_look, damp(9, dt));
    }
    this.camera.position.copy(this.position);
    this.camera.lookAt(this.look);
  }
}
