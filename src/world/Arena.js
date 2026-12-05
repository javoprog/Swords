import {
  BackSide,
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Fog,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PMREMGenerator,
  RepeatWrapping,
  RingGeometry,
  SRGBColorSpace,
  Scene,
  ShaderMaterial,
  SphereGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng } from '../math/util.js';
import { buildCourtyard } from './Courtyard.js';
import { buildLandscape } from './Landscape.js';

const _flame = new Object3D();

const SKY = {
  top: new Color(0x4f7fbf),
  horizon: new Color(0xd8d3c4),
  bottom: new Color(0x9c8f78),
};

/** Seamless value-noise texture, generated at load so the project ships no assets. */
function noiseTexture({ size = 256, seed = 1, base, layers, grain = 10, repeat = 1 }) {
  const rng = createRng(seed);
  const grids = layers.map(({ cells }) => {
    const values = new Float32Array(cells * cells);
    for (let i = 0; i < values.length; i++) values[i] = rng();
    return { cells, values };
  });
  const sample = ({ cells, values }, x, y) => {
    const gx = (x / size) * cells;
    const gy = (y / size) * cells;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const i = (xx, yy) => values[(((yy % cells) + cells) % cells) * cells + (((xx % cells) + cells) % cells)];
    const a = i(x0, y0) + (i(x0 + 1, y0) - i(x0, y0)) * sx;
    const b = i(x0, y0 + 1) + (i(x0 + 1, y0 + 1) - i(x0, y0 + 1)) * sx;
    return a + (b - a) * sy;
  };

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let n = 0;
      layers.forEach((layer, li) => {
        n += (sample(grids[li], x, y) - 0.5) * layer.amount;
      });
      const g = (rng() - 0.5) * grain;
      const o = (y * size + x) * 4;
      image.data[o] = Math.max(0, Math.min(255, base[0] * (1 + n) + g));
      image.data[o + 1] = Math.max(0, Math.min(255, base[1] * (1 + n) + g));
      image.data[o + 2] = Math.max(0, Math.min(255, base[2] * (1 + n) + g));
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(repeat, repeat);
  texture.anisotropy = 8;
  return texture;
}

/**
 * The dueling ground: a sand circle ringed by a low stone wall, pillars with braziers,
 * low-poly hills fading into the haze, one shadow-casting sun and a sky gradient.
 */
export class Arena {
  constructor(scene, renderer) {
    this.radius = 9;
    this._sky(scene);
    this._lights(scene);
    this._environment(scene, renderer);
    this._ground(scene);
    this._wall(scene);
    this._pillars(scene);
    this._world(scene);
  }

  _sky(scene) {
    scene.background = SKY.horizon.clone();
    scene.fog = new Fog(SKY.horizon.clone(), 45, 185);
    const material = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: SKY.top },
        horizon: { value: SKY.horizon },
        bottom: { value: SKY.bottom },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = world.xyz;
          gl_Position = projectionMatrix * viewMatrix * world;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top;
        uniform vec3 horizon;
        uniform vec3 bottom;
        varying vec3 vWorld;
        void main() {
          float h = normalize(vWorld - cameraPosition).y;
          vec3 col = h > 0.0
            ? mix(horizon, top, pow(smoothstep(0.0, 0.65, h), 0.8))
            : mix(horizon, bottom, smoothstep(0.0, -0.25, h));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const dome = new Mesh(new SphereGeometry(200, 32, 16), material);
    dome.renderOrder = -1;
    scene.add(dome);
    this.skyMaterial = material;
  }

  /**
   * Image-based lighting baked from the same sky, a sand-coloured ground and a hot sun
   * disc. Without it the steel (metalness ≈ 0.8) has nothing to reflect and renders black.
   */
  _environment(scene, renderer) {
    if (!renderer) return;
    const env = new Scene();
    env.add(new Mesh(new SphereGeometry(50, 32, 16), this.skyMaterial));
    const ground = new Mesh(new CircleGeometry(45, 32), new MeshBasicMaterial({ color: 0x8c7a5c }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -2;
    env.add(ground);
    const sun = new Mesh(new SphereGeometry(2.5, 16, 8), new MeshBasicMaterial({ color: new Color(12, 10.5, 9) }));
    sun.position.copy(this.sun.position).normalize().multiplyScalar(40);
    env.add(sun);

    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(env, 0.03).texture;
    scene.environmentIntensity = 0.85;
    pmrem.dispose();
  }

  _lights(scene) {
    scene.add(new HemisphereLight(0xdbe6ff, 0x6a5840, 0.55));
    const sun = new DirectionalLight(0xfff0dc, 2.6);
    sun.position.set(7, 13, 5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const s = sun.shadow.camera;
    s.left = -20;
    s.right = 20;
    s.top = 20;
    s.bottom = -20;
    s.near = 1;
    s.far = 60;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.025;
    scene.add(sun, sun.target);
    this.sun = sun;
  }

  _ground(scene) {
    const grass = noiseTexture({
      seed: 3,
      base: [92, 104, 64],
      layers: [
        { cells: 4, amount: 0.35 },
        { cells: 16, amount: 0.2 },
      ],
      grain: 14,
      repeat: 22,
    });
    const field = new Mesh(new CircleGeometry(160, 64), new MeshStandardMaterial({ map: grass, roughness: 1 }));
    field.rotation.x = -Math.PI / 2;
    field.position.y = -0.01;
    field.receiveShadow = true;
    scene.add(field);

    const sand = noiseTexture({
      seed: 7,
      base: [178, 152, 114],
      layers: [
        { cells: 4, amount: 0.22 },
        { cells: 16, amount: 0.14 },
        { cells: 64, amount: 0.08 },
      ],
      grain: 16,
      repeat: 5,
    });
    const floor = new Mesh(
      new CircleGeometry(this.radius + 0.4, 96),
      new MeshStandardMaterial({ map: sand, roughness: 0.97 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    // Raked dueling circle and starting marks.
    const lineMat = new MeshBasicMaterial({ color: 0x8a7556, transparent: true, opacity: 0.55, depthWrite: false });
    const ring = new Mesh(new RingGeometry(3.0, 3.06, 96), lineMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.003;
    scene.add(ring);
    for (const z of [-2.2, 2.2]) {
      const mark = new Mesh(new BoxGeometry(0.7, 0.002, 0.05), lineMat);
      mark.position.set(0, 0.003, z);
      scene.add(mark);
    }
  }

  _wall(scene) {
    const count = 56;
    const rng = createRng(11);
    const stone = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true });
    const blocks = new InstancedMesh(new BoxGeometry(1, 1, 1), stone, count);
    const dummy = new Object3D();
    const color = new Color();
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const h = 0.45 + rng() * 0.25;
      dummy.position.set(Math.cos(a) * (this.radius + 0.55), h / 2, Math.sin(a) * (this.radius + 0.55));
      dummy.rotation.set(0, -a + (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.04);
      dummy.scale.set(0.55, h, ((Math.PI * 2 * (this.radius + 0.55)) / count) * 0.94);
      dummy.updateMatrix();
      blocks.setMatrixAt(i, dummy.matrix);
      const v = 0.52 + rng() * 0.14;
      blocks.setColorAt(i, color.setRGB(v, v * 0.97, v * 0.92));
    }
    blocks.castShadow = true;
    blocks.receiveShadow = true;
    scene.add(blocks);
  }

  /** Eight pillars with braziers: one merged stone mesh, one iron mesh, instanced flames. */
  _pillars(scene) {
    const stone = new MeshStandardMaterial({ color: 0x9a948a, roughness: 0.88, flatShading: true });
    const iron = new MeshStandardMaterial({ color: 0x2e2c2a, metalness: 0.6, roughness: 0.6, flatShading: true });
    const flame = new MeshStandardMaterial({ color: 0xffa24a, emissive: 0xff7a1a, emissiveIntensity: 2.6, flatShading: true });
    const parts = { stone: [], iron: [] };
    const n = 8;
    this.flames = new InstancedMesh(new IcosahedronGeometry(0.2, 0), flame, n);
    this.flameSpots = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.PI / n;
      const x = Math.cos(a) * 11.2;
      const z = Math.sin(a) * 11.2;
      const at = (geometry, y) => geometry.translate(x, y, z);
      parts.stone.push(at(new BoxGeometry(0.95, 0.35, 0.95), 0.175));
      parts.stone.push(at(new CylinderGeometry(0.3, 0.36, 3.2, 8).toNonIndexed(), 0.35 + 1.6));
      parts.stone.push(at(new BoxGeometry(0.85, 0.22, 0.85), 3.55 + 0.11));
      parts.iron.push(at(new CylinderGeometry(0.3, 0.16, 0.22, 8), 3.77 + 0.11));
      this.flameSpots.push({ x, z, phase: i * 1.7 });
    }
    for (const [key, material] of [['stone', stone], ['iron', iron]]) {
      const list = parts[key].map((g) => (g.index ? g.toNonIndexed() : g));
      const mesh = new Mesh(mergeGeometries(list, false), material);
      for (const g of list) g.dispose();
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    this._placeFlames(0);
    scene.add(this.flames);
  }

  _placeFlames(time) {
    for (let i = 0; i < this.flameSpots.length; i++) {
      const { x, z, phase } = this.flameSpots[i];
      const f = 1 + 0.12 * Math.sin(time * 9 + phase) + 0.08 * Math.sin(time * 23 + phase * 2);
      _flame.position.set(x, 4.05, z);
      _flame.scale.set(f, 1.1 + 0.25 * Math.sin(time * 11 + phase), f);
      _flame.rotation.set(0, time * 0.8 + phase, 0);
      _flame.updateMatrix();
      this.flames.setMatrixAt(i, _flame.matrix);
    }
    this.flames.instanceMatrix.needsUpdate = true;
  }

  /** Castle courtyard (walls, towers, gatehouse, props) and the landscape beyond it. */
  _world(scene) {
    const stone = noiseTexture({
      seed: 31,
      base: [180, 172, 160],
      layers: [
        { cells: 8, amount: 0.18 },
        { cells: 32, amount: 0.12 },
      ],
      grain: 12,
      repeat: 3,
    });
    const courtyard = buildCourtyard(scene, { stone, cobbles: cobbleTexture() });
    this.banners = courtyard.banners;
    this.landscape = buildLandscape(scene);
  }

  update(time) {
    this._placeFlames(time);
    // Banners stir in the wind (rigid sway, so the motion buffer sees it correctly).
    for (const { object, phase, amount } of this.banners ?? []) {
      object.rotation.x = Math.sin(time * 1.1 + phase) * amount * 0.6;
      object.rotation.z = Math.sin(time * 1.7 + phase * 1.3) * amount * 0.4;
    }
  }
}

/** Cobblestones: a seamless jittered-cell (Worley) pattern with dark grout between stones. */
function cobbleTexture(size = 256, cellsPerSide = 9) {
  const rng = createRng(5);
  const cell = size / cellsPerSide;
  const pts = [];
  for (let j = 0; j < cellsPerSide; j++) {
    for (let i = 0; i < cellsPerSide; i++) {
      pts.push({ x: (i + 0.2 + rng() * 0.6) * cell, y: (j + 0.2 + rng() * 0.6) * cell, tone: 0.78 + rng() * 0.3 });
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let d1 = Infinity;
      let d2 = Infinity;
      let tone = 1;
      for (const p of pts) {
        // Wrap so the texture tiles seamlessly.
        let dx = Math.abs(x - p.x);
        let dy = Math.abs(y - p.y);
        dx = Math.min(dx, size - dx);
        dy = Math.min(dy, size - dy);
        const d = dx * dx + dy * dy;
        if (d < d1) {
          d2 = d1;
          d1 = d;
          tone = p.tone;
        } else if (d < d2) d2 = d;
      }
      const edge = Math.sqrt(d2) - Math.sqrt(d1); // distance to the cell border
      const grout = Math.min(1, edge / 2.2);
      const g = (rng() - 0.5) * 14;
      const v = (0.42 + 0.58 * grout) * tone;
      const o = (y * size + x) * 4;
      img.data[o] = Math.min(255, 150 * v + g);
      img.data[o + 1] = Math.min(255, 140 * v + g);
      img.data[o + 2] = Math.min(255, 124 * v + g);
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(9, 9);
  texture.anisotropy = 8;
  return texture;
}
