import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  Vector3,
} from 'three';
import { smoothstep } from '../math/util.js';
import { SWORD_POINTS } from '../warrior/Longsword.js';

const _base = new Vector3();
const _tip = new Vector3();

/**
 * Fading ribbon swept by the upper blade. It only shows at cutting speed, which makes the
 * shape and tempo of a cut readable without hiding the blade itself.
 */
export class SwordTrail {
  constructor({ color = 0xfff4e0, segments = 26, lifetime = 0.13 } = {}) {
    this.segments = segments;
    this.lifetime = lifetime;
    this.color = new Color(color);
    this.samples = Array.from({ length: segments }, () => ({
      base: new Vector3(),
      tip: new Vector3(),
      time: -Infinity,
      intensity: 0,
    }));
    this.head = 0;

    const positions = new Float32Array(segments * 2 * 3);
    const colors = new Float32Array(segments * 2 * 4);
    const index = [];
    for (let i = 0; i < segments - 1; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geometry = new BufferGeometry();
    this.geometry.setAttribute('position', new BufferAttribute(positions, 3));
    this.geometry.setAttribute('color', new BufferAttribute(colors, 4));
    this.geometry.setIndex(index);

    this.mesh = new Mesh(
      this.geometry,
      new MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  /** Record the rendered blade this frame. */
  update(swordObject, tipSpeed, time) {
    _base.copy(SWORD_POINTS.trailBase).applyMatrix4(swordObject.matrixWorld);
    _tip.copy(SWORD_POINTS.tip).applyMatrix4(swordObject.matrixWorld);
    this.head = (this.head + 1) % this.segments;
    const s = this.samples[this.head];
    s.base.copy(_base);
    s.tip.copy(_tip);
    s.time = time;
    s.intensity = smoothstep((tipSpeed - 5) / 9) * 0.55;

    const pos = this.geometry.attributes.position.array;
    const col = this.geometry.attributes.color.array;
    const { r, g, b } = this.color;
    for (let i = 0; i < this.segments; i++) {
      const sample = this.samples[(this.head - i + this.segments) % this.segments];
      const age = time - sample.time;
      const alpha = Math.max(0, 1 - age / this.lifetime) * sample.intensity * (1 - i / this.segments);
      const p = i * 6;
      pos[p] = sample.base.x;
      pos[p + 1] = sample.base.y;
      pos[p + 2] = sample.base.z;
      pos[p + 3] = sample.tip.x;
      pos[p + 4] = sample.tip.y;
      pos[p + 5] = sample.tip.z;
      const c = i * 8;
      col[c] = r;
      col[c + 1] = g;
      col[c + 2] = b;
      col[c + 3] = alpha * 0.35; // fainter toward the blade's middle
      col[c + 4] = r;
      col[c + 5] = g;
      col[c + 6] = b;
      col[c + 7] = alpha;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
  }
}
