import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  NormalBlending,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three';

const VERTEX = /* glsl */ `
  attribute float size;
  attribute float alpha;
  attribute vec3 tint;
  uniform float scale;
  varying float vAlpha;
  varying vec3 vTint;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = size * scale / max(0.05, -mv.z);
    vAlpha = alpha;
    vTint = tint;
  }`;

const FRAGMENT = /* glsl */ `
  uniform float softness;
  varying float vAlpha;
  varying vec3 vTint;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    float a = vAlpha * smoothstep(0.5, softness, d);
    gl_FragColor = vec4(vTint, a);
    #include <colorspace_fragment>
  }`;

/** A pooled point-sprite emitter (presentation only — never feeds back into the sim). */
class Pool {
  constructor(max, { blending, softness, gravity, drag, ground = () => 0 }) {
    this.max = max;
    this.ground = ground;
    this.gravity = gravity;
    this.drag = drag;
    this.cursor = 0;
    this.p = Array.from({ length: max }, () => ({
      pos: new Vector3(),
      vel: new Vector3(),
      life: 0,
      age: 1,
      size: 0,
      grow: 0,
      color: new Color(),
      fade: new Color(),
      opacity: 1,
    }));
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(max * 3), 3));
    geometry.setAttribute('size', new BufferAttribute(new Float32Array(max), 1));
    geometry.setAttribute('alpha', new BufferAttribute(new Float32Array(max), 1));
    geometry.setAttribute('tint', new BufferAttribute(new Float32Array(max * 3), 3));
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { scale: { value: 600 }, softness: { value: softness } },
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.points = new Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
  }

  spawn() {
    const particle = this.p[this.cursor];
    this.cursor = (this.cursor + 1) % this.max;
    particle.age = 0;
    return particle;
  }

  update(dt) {
    const geo = this.points.geometry;
    const pos = geo.attributes.position.array;
    const size = geo.attributes.size.array;
    const alpha = geo.attributes.alpha.array;
    const tint = geo.attributes.tint.array;
    const _c = new Color();
    for (let i = 0; i < this.max; i++) {
      const q = this.p[i];
      if (q.age < q.life) {
        q.age += dt;
        q.vel.y -= this.gravity * dt;
        q.vel.multiplyScalar(Math.max(0, 1 - this.drag * dt));
        q.pos.addScaledVector(q.vel, dt);
        const floor = this.ground(q.pos.x, q.pos.z) + 0.01;
        if (q.pos.y < floor) {
          q.pos.y = floor;
          q.vel.y *= -0.3;
          q.vel.x *= 0.6;
          q.vel.z *= 0.6;
        }
      }
      const k = q.life > 0 ? Math.min(1, q.age / q.life) : 1;
      const live = q.age < q.life;
      pos[i * 3] = q.pos.x;
      pos[i * 3 + 1] = q.pos.y;
      pos[i * 3 + 2] = q.pos.z;
      size[i] = live ? q.size + q.grow * k : 0;
      alpha[i] = live ? q.opacity * (1 - k) * (1 - k * 0.3) : 0;
      _c.copy(q.color).lerp(q.fade, k);
      tint[i * 3] = _c.r;
      tint[i * 3 + 1] = _c.g;
      tint[i * 3 + 2] = _c.b;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.size.needsUpdate = true;
    geo.attributes.alpha.needsUpdate = true;
    geo.attributes.tint.needsUpdate = true;
  }
}

const _t1 = new Vector3();
const _t2 = new Vector3();
const UP = new Vector3(0, 1, 0);
const RIGHT = new Vector3(1, 0, 0);

/** Sparks for steel on steel, dust for bodies and boots meeting the sand. */
export class Particles {
  /** ground(x, z): terrain height the sparks bounce on and the dust settles to. */
  constructor(scene, ground = () => 0) {
    this.sparks = new Pool(420, { blending: AdditiveBlending, softness: 0.1, gravity: 9.8, drag: 1.5, ground });
    this.dust = new Pool(260, { blending: NormalBlending, softness: 0.0, gravity: -0.15, drag: 2.4, ground });
    scene.add(this.sparks.points, this.dust.points);
  }

  /** World-size → pixels for the current drawing-buffer height and vertical FOV. */
  setProjection(px, fovDeg = 55) {
    const scale = px / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.sparks.material.uniforms.scale.value = scale;
    this.dust.material.uniforms.scale.value = scale;
  }

  /** Burst of sparks at a blade contact, sprayed around the contact normal. */
  emitSparks(point, normal, intensity) {
    const count = Math.round(8 + 46 * Math.min(1.4, intensity));
    _t1.crossVectors(normal, Math.abs(normal.y) < 0.9 ? UP : RIGHT).normalize();
    _t2.crossVectors(normal, _t1);
    for (let i = 0; i < count; i++) {
      const p = this.sparks.spawn();
      p.pos.copy(point);
      const side = Math.random() < 0.5 ? 1 : -1;
      const speed = (1.5 + Math.random() * 5.5) * (0.6 + intensity * 0.6);
      p.vel
        .copy(normal)
        .multiplyScalar(side * (0.3 + Math.random() * 0.7))
        .addScaledVector(_t1, (Math.random() - 0.5) * 2)
        .addScaledVector(_t2, (Math.random() - 0.5) * 2)
        .normalize()
        .multiplyScalar(speed);
      p.vel.y += Math.random() * 1.5;
      p.life = 0.15 + Math.random() * 0.35;
      p.size = 0.012 + Math.random() * 0.016;
      p.grow = -p.size * 0.6;
      p.color.setRGB(1.6, 1.35, 0.9);
      p.fade.setRGB(1.0, 0.35, 0.05);
      p.opacity = 1;
    }
  }

  /** Soft puff of sand (bodies hitting the ground) or cloth dust (blows landing). */
  emitDust(point, intensity, { color = 0xb59a74, spread = 0.25 } = {}) {
    const count = Math.round(6 + 18 * Math.min(1.5, intensity));
    const base = new Color(color);
    for (let i = 0; i < count; i++) {
      const p = this.dust.spawn();
      p.pos.copy(point);
      p.pos.x += (Math.random() - 0.5) * spread;
      p.pos.z += (Math.random() - 0.5) * spread;
      p.pos.y += Math.random() * 0.05;
      const a = Math.random() * Math.PI * 2;
      const s = (0.3 + Math.random() * 1.1) * (0.5 + intensity * 0.5);
      p.vel.set(Math.cos(a) * s, 0.2 + Math.random() * 0.6, Math.sin(a) * s);
      p.life = 0.6 + Math.random() * 0.8;
      p.size = 0.08 + Math.random() * 0.1;
      p.grow = 0.25 + Math.random() * 0.2;
      p.color.copy(base);
      p.fade.copy(base).multiplyScalar(1.15);
      p.opacity = 0.3 + Math.random() * 0.15;
    }
  }

  update(dt) {
    this.sparks.update(dt);
    this.dust.update(dt);
  }
}
