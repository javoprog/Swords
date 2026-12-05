import { Vector3 } from 'three';
import { clamp, damp } from '../math/util.js';
import { JOINT } from '../physics/Ragdoll.js';

const _mid = new Vector3();
const _p = new Vector3();

/**
 * Free orbit inspection camera around the fight. Arrow keys orbit, − / = zoom; with the
 * mouse released, drag to orbit and use the wheel to zoom.
 */
export class OrbitRig {
  constructor(camera, element, input) {
    this.camera = camera;
    this.input = input;
    this.active = false;
    this.yaw = 0.9;
    this.pitch = 0.3;
    this.distance = 5.2;
    this.target = new Vector3(0, 1.1, 0);
    this.initialised = false;
    let dragging = false;
    let lx = 0;
    let ly = 0;
    element.addEventListener('pointerdown', (e) => {
      if (!this.active || input.locked) return;
      dragging = true;
      lx = e.clientX;
      ly = e.clientY;
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.yaw -= (e.clientX - lx) * 0.006;
      this.pitch = clamp(this.pitch + (e.clientY - ly) * 0.004, -0.2, 1.35);
      lx = e.clientX;
      ly = e.clientY;
    });
    window.addEventListener('pointerup', () => {
      dragging = false;
    });
    element.addEventListener('wheel', (e) => {
      if (!this.active || input.locked) return;
      this.distance = clamp(this.distance * Math.exp(e.deltaY * 0.001), 1.2, 18);
    });
  }

  update(dt, warriors) {
    const key = (c) => this.input.isDown(c);
    this.yaw += ((key('ArrowLeft') ? 1 : 0) - (key('ArrowRight') ? 1 : 0)) * 1.6 * dt;
    this.pitch = clamp(this.pitch + ((key('ArrowUp') ? 1 : 0) - (key('ArrowDown') ? 1 : 0)) * 1.0 * dt, -0.2, 1.35);
    const zoom = (key('Equal') ? -1 : 0) + (key('Minus') ? 1 : 0);
    this.distance = clamp(this.distance * Math.exp(zoom * 1.2 * dt), 1.2, 18);

    _mid.set(0, 0, 0);
    for (const w of warriors) {
      if (w.down) _p.copy(w.ragdoll.pos[JOINT.PELVIS]);
      else _p.copy(w.view.rootPos);
      _mid.add(_p);
    }
    _mid.multiplyScalar(1 / warriors.length);
    _mid.y = 1.1;
    if (!this.initialised) {
      this.target.copy(_mid);
      this.initialised = true;
    } else {
      this.target.lerp(_mid, damp(4, dt));
    }

    const cp = Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * cp * this.distance,
      this.target.y + Math.sin(this.pitch) * this.distance,
      this.target.z + Math.cos(this.yaw) * cp * this.distance,
    );
    this.camera.lookAt(this.target);
  }
}
