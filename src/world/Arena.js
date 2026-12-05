import {
  BackSide,
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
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
import { createRng } from '../math/util.js';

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
    this.flames = [];
    this._sky(scene);
    this._lights(scene);
    this._environment(scene, renderer);
    this._ground(scene);
    this._wall(scene);
    this._pillars(scene);
    this._hills(scene);
  }

  _sky(scene) {
    scene.background = SKY.horizon.clone();
    scene.fog = new Fog(SKY.horizon.clone(), 30, 120);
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
    s.left = -12;
    s.right = 12;
    s.top = 12;
    s.bottom = -12;
    s.near = 1;
    s.far = 40;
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

  _pillars(scene) {
    const stone = new MeshStandardMaterial({ color: 0x9a948a, roughness: 0.88, flatShading: true });
    const iron = new MeshStandardMaterial({ color: 0x2e2c2a, metalness: 0.6, roughness: 0.6, flatShading: true });
    const flame = new MeshStandardMaterial({ color: 0xffa24a, emissive: 0xff7a1a, emissiveIntensity: 2.6, flatShading: true });
    const shaft = new CylinderGeometry(0.3, 0.36, 3.2, 8);
    const plinth = new BoxGeometry(0.95, 0.35, 0.95);
    const capital = new BoxGeometry(0.85, 0.22, 0.85);
    const bowl = new CylinderGeometry(0.3, 0.16, 0.22, 8);
    const fire = new IcosahedronGeometry(0.2, 0);
    const n = 8;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.PI / n;
      const x = Math.cos(a) * 11.2;
      const z = Math.sin(a) * 11.2;
      const add = (geo, mat, y) => {
        const m = new Mesh(geo, mat);
        m.position.set(x, y, z);
        m.castShadow = true;
        m.receiveShadow = true;
        scene.add(m);
        return m;
      };
      add(plinth, stone, 0.175);
      add(shaft, stone, 0.35 + 1.6);
      add(capital, stone, 3.55 + 0.11);
      add(bowl, iron, 3.77 + 0.11);
      const f = add(fire, flame, 4.05);
      f.castShadow = false;
      this.flames.push({ mesh: f, phase: i * 1.7 });
    }
  }

  _hills(scene) {
    const rng = createRng(21);
    const mat = new MeshStandardMaterial({ color: 0x6f7a62, roughness: 1, flatShading: true });
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + rng() * 0.3;
      const d = 55 + rng() * 25;
      const r = 8 + rng() * 10;
      const h = 4 + rng() * 9;
      const hill = new Mesh(new ConeGeometry(r, h, 7), mat);
      hill.position.set(Math.cos(a) * d, h / 2 - 0.5, Math.sin(a) * d);
      hill.rotation.y = rng() * Math.PI;
      scene.add(hill);
    }
  }

  update(time) {
    for (const { mesh, phase } of this.flames) {
      const f = 1 + 0.12 * Math.sin(time * 9 + phase) + 0.08 * Math.sin(time * 23 + phase * 2);
      mesh.scale.set(f, 1.1 + 0.25 * Math.sin(time * 11 + phase), f);
      mesh.rotation.y = time * 0.8 + phase;
    }
  }
}
