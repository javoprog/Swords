import {
  BackSide,
  DoubleSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  Float32BufferAttribute,
  Fog,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PMREMGenerator,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng } from '../math/util.js';
import { buildDistantRidges } from './Landscape.js';
import { SCENERY, SPAWN_CLEAR, quarterTurn } from './scenery.js';
import { TERRAIN, TERRAIN_GRID, getTerrainHeight, getTerrainNormal } from './terrain.js';

const SKY = {
  top: new Color(0x4a7cc0),
  horizon: new Color(0xd6d6cc),
  bottom: new Color(0x8f8a70),
};
const SUN_DIRECTION = new Vector3(0.48, 0.78, 0.4).normalize();
const SHADOW_EXTENT = 22; // m around the player
const SHADOW_MAP = 2048;
const WORLD_UP = new Vector3(0, 1, 0);
const _dummy = new Object3D();
const _n = new Vector3();
const _c = new Vector3();
const _f = new Vector3();
const _r = new Vector3();
const _u = new Vector3();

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

/** Cheap smooth noise for colouring (presentation only). */
function colourNoise(x, z) {
  return (
    Math.sin(x * 0.071 + Math.sin(z * 0.053) * 1.7) * 0.5 +
    Math.sin(z * 0.089 + Math.sin(x * 0.041) * 2.1) * 0.35 +
    Math.sin((x + z) * 0.23) * 0.15
  );
}

/**
 * The open battlefield: a rolling meadow valley (the exact physics heightfield, rendered
 * vertex for vertex), ruined walls and pillars, boulders, groves, grass, banners on their
 * poles, distant ridges in the haze, one sun whose shadow map follows the player, and a
 * sky dome that travels with the camera.
 */
export class Battlefield {
  constructor(scene, renderer) {
    this.scene = scene;
    this.banners = [];
    this._sky(scene);
    this._lights(scene);
    this._environment(scene, renderer);
    this._terrain(scene);
    this._ruins(scene);
    this._rocks(scene);
    this._trees(scene);
    this._grass(scene);
    this._banners(scene);
    this.ridges = buildDistantRidges(scene);
  }

  _sky(scene) {
    scene.background = SKY.horizon.clone();
    scene.fog = new Fog(SKY.horizon.clone(), 70, 430);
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
    this.sky = new Mesh(new SphereGeometry(880, 32, 16), material);
    this.sky.renderOrder = -1;
    this.sky.frustumCulled = false;
    scene.add(this.sky);
    this.skyMaterial = material;
  }

  _lights(scene) {
    scene.add(new HemisphereLight(0xdbe6ff, 0x5d6a40, 0.6));
    const sun = new DirectionalLight(0xfff0dc, 2.7);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    const s = sun.shadow.camera;
    s.left = -SHADOW_EXTENT;
    s.right = SHADOW_EXTENT;
    s.top = SHADOW_EXTENT;
    s.bottom = -SHADOW_EXTENT;
    s.near = 1;
    s.far = 160;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    scene.add(sun, sun.target);
    this.sun = sun;
    this.followShadow(new Vector3());
  }

  /**
   * Centre the sun's shadow map on `centre` (the player), snapped to whole shadow texels in
   * light space so shadows don't shimmer as you move.
   */
  followShadow(centre) {
    const texel = (2 * SHADOW_EXTENT) / SHADOW_MAP;
    _f.copy(SUN_DIRECTION).negate();
    _r.crossVectors(_f, WORLD_UP).normalize();
    _u.crossVectors(_r, _f);
    const a = Math.round(centre.dot(_r) / texel) * texel;
    const b = Math.round(centre.dot(_u) / texel) * texel;
    const w = centre.dot(_f);
    _c.copy(_r).multiplyScalar(a).addScaledVector(_u, b).addScaledVector(_f, w);
    this.sun.target.position.copy(_c);
    this.sun.position.copy(_c).addScaledVector(SUN_DIRECTION, 80);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
  }

  /**
   * Image-based lighting baked from the same sky, a meadow-coloured ground and a hot sun
   * disc. Without it the steel (metalness ≈ 0.8) has nothing to reflect and renders black.
   */
  _environment(scene, renderer) {
    if (!renderer) return;
    const env = new Scene();
    env.add(new Mesh(new SphereGeometry(50, 32, 16), this.skyMaterial));
    const ground = new Mesh(new CircleGeometry(45, 32), new MeshBasicMaterial({ color: 0x5f6a44 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -2;
    env.add(ground);
    const sun = new Mesh(new SphereGeometry(2.5, 16, 8), new MeshBasicMaterial({ color: new Color(12, 10.5, 9) }));
    sun.position.copy(SUN_DIRECTION).multiplyScalar(40);
    env.add(sun);
    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(env, 0.03).texture;
    scene.environmentIntensity = 0.85;
    pmrem.dispose();
  }

  /** The heightfield mesh: same nodes, same triangle split as getTerrainHeight. */
  _terrain(scene) {
    const { nodes, cells, heights } = TERRAIN_GRID;
    const step = TERRAIN.cell;
    const half = TERRAIN.half;
    const position = new Float32Array(nodes * nodes * 3);
    const uv = new Float32Array(nodes * nodes * 2);
    for (let j = 0; j < nodes; j++) {
      for (let i = 0; i < nodes; i++) {
        const k = j * nodes + i;
        position[k * 3] = -half + i * step;
        position[k * 3 + 1] = heights[k];
        position[k * 3 + 2] = -half + j * step;
        uv[k * 2] = (-half + i * step) / 3;
        uv[k * 2 + 1] = (-half + j * step) / 3;
      }
    }
    const index = new Uint32Array(cells * cells * 6);
    let o = 0;
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const k00 = j * nodes + i;
        const k10 = k00 + 1;
        const k01 = k00 + nodes;
        const k11 = k01 + 1;
        index.set([k00, k01, k10, k11, k10, k01], o);
        o += 6;
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setAttribute('uv', new BufferAttribute(uv, 2));
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.computeVertexNormals();

    // Colour: meadow greens, drier grass up high, bare earth and rock on steep banks.
    const normal = geometry.attributes.normal;
    const colour = new Float32Array(nodes * nodes * 3);
    const lush = new Color(0x4f6b2f);
    const meadow = new Color(0x6f8338);
    const dry = new Color(0x9a9450);
    const earth = new Color(0x6e5b3e);
    const rock = new Color(0x77746a);
    const c = new Color();
    for (let k = 0; k < nodes * nodes; k++) {
      const x = position[k * 3];
      const y = position[k * 3 + 1];
      const z = position[k * 3 + 2];
      const slope = 1 - normal.getY(k);
      const n = colourNoise(x, z);
      c.copy(lush).lerp(meadow, 0.5 + 0.5 * n);
      c.lerp(dry, Math.min(1, Math.max(0, (y - 3) / 9)) * 0.7 + Math.max(0, n - 0.4) * 0.4);
      c.lerp(earth, Math.min(1, Math.max(0, (slope - 0.05) * 6)) * 0.8);
      c.lerp(rock, Math.min(1, Math.max(0, (slope - 0.2) * 3)));
      colour[k * 3] = c.r;
      colour[k * 3 + 1] = c.g;
      colour[k * 3 + 2] = c.b;
    }
    geometry.setAttribute('color', new BufferAttribute(colour, 3));

    const detail = noiseTexture({
      seed: 3,
      base: [222, 226, 214],
      layers: [
        { cells: 4, amount: 0.22 },
        { cells: 16, amount: 0.18 },
        { cells: 64, amount: 0.12 },
      ],
      grain: 18,
      repeat: 1,
    });
    const ground = new Mesh(geometry, new MeshStandardMaterial({ map: detail, vertexColors: true, roughness: 0.98 }));
    ground.receiveShadow = true;
    scene.add(ground);
    this.ground = ground;

    // An apron under the far rim so no gap shows between the valley and the ridges.
    const apron = new Mesh(new CircleGeometry(460, 48), new MeshStandardMaterial({ color: 0x5a6440, roughness: 1 }));
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = 6;
    scene.add(apron);
  }

  /** Ruined walls, standing pillars and fallen drums: one merged, vertex-coloured mesh. */
  _ruins(scene) {
    const rng = createRng(77);
    const parts = [];
    const tint = (g, v) => {
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        col[i * 3] = v;
        col[i * 3 + 1] = v * 0.97;
        col[i * 3 + 2] = v * 0.9;
      }
      g.setAttribute('color', new Float32BufferAttribute(col, 3));
      return g;
    };
    const groundUnder = (x, z, r) =>
      Math.min(getTerrainHeight(x - r, z - r), getTerrainHeight(x + r, z - r), getTerrainHeight(x - r, z + r), getTerrainHeight(x + r, z + r));

    for (const piece of SCENERY.ruins) {
      const base = groundUnder(piece.x, piece.z, 1.1) - 0.6;
      if (piece.kind === 'wall') {
        // A run of stacked blocks with a jagged, broken top.
        const top = getTerrainHeight(piece.x, piece.z) + piece.height;
        const courses = Math.max(2, Math.ceil((top - base) / 0.42));
        for (let k = 0; k < courses; k++) {
          const y0 = base + k * 0.42;
          if (y0 > top) break;
          const blocks = 3;
          for (let b = 0; b < blocks; b++) {
            const missing = y0 > top - 0.9 && rng() < 0.35 + piece.jag * 0.3;
            if (missing) continue;
            const w = piece.length / blocks;
            const lx = -piece.length / 2 + w * (b + 0.5) + ((k % 2) - 0.5) * 0.18;
            const [dx, dz] = quarterTurn(piece.q, lx, 0);
            const g = new BoxGeometry(w * (0.94 + rng() * 0.05), 0.4, piece.thick * (0.9 + rng() * 0.1)).toNonIndexed();
            if (piece.q & 1) g.rotateY(Math.PI / 2);
            g.translate(piece.x + dx, y0 + 0.2, piece.z + dz);
            parts.push(tint(g, 0.55 + rng() * 0.15));
          }
        }
      } else if (piece.kind === 'pillar') {
        const g = new CylinderGeometry(piece.radius * 0.92, piece.radius, piece.height + 0.6, 10).toNonIndexed();
        g.translate(piece.x, base + (piece.height + 0.6) / 2, piece.z);
        parts.push(tint(g, 0.66 + rng() * 0.1));
        const cap = new BoxGeometry(piece.radius * 2.6, 0.22, piece.radius * 2.6).toNonIndexed();
        cap.translate(piece.x, base + piece.height + 0.6 + 0.11, piece.z);
        if (piece.height > 2.6) parts.push(tint(cap, 0.6));
        const plinth = new BoxGeometry(piece.radius * 2.8, 0.5, piece.radius * 2.8).toNonIndexed();
        plinth.translate(piece.x, base + 0.45, piece.z);
        parts.push(tint(plinth, 0.58));
      } else if (piece.kind === 'drum') {
        const g = new CylinderGeometry(piece.radius, piece.radius, piece.length, 10).toNonIndexed();
        g.rotateZ(Math.PI / 2);
        g.rotateY(piece.q * 0.9);
        g.translate(piece.x, getTerrainHeight(piece.x, piece.z) + piece.radius * 0.8, piece.z);
        parts.push(tint(g, 0.62 + rng() * 0.08));
      }
    }
    const geometry = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, flatShading: true }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    this.ruins = mesh;
  }

  _rocks(scene) {
    const list = SCENERY.rocks;
    const mesh = new InstancedMesh(
      new IcosahedronGeometry(1, 1),
      new MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }),
      list.length,
    );
    const colour = new Color();
    const rng = createRng(9);
    list.forEach((r, i) => {
      // Sunk into the slope, tilted to it.
      getTerrainNormal(r.x, r.z, _n);
      _dummy.position.set(r.x, getTerrainHeight(r.x, r.z) + r.size * r.squash * 0.35, r.z);
      _dummy.quaternion.setFromUnitVectors(WORLD_UP, _n);
      _dummy.rotateY(r.turn);
      _dummy.scale.set(r.size, r.size * r.squash, r.size * (0.8 + rng() * 0.4));
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);
      const v = 0.42 + rng() * 0.16;
      mesh.setColorAt(i, colour.setRGB(v, v * 0.98, v * 0.93));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    this.rocks = mesh;
  }

  _trees(scene) {
    const pines = SCENERY.trees.filter((t) => !t.broadleaf);
    const broad = SCENERY.trees.filter((t) => t.broadleaf);
    const trunkMat = new MeshStandardMaterial({ color: 0x4a3524, roughness: 1 });
    const trunks = new InstancedMesh(new CylinderGeometry(0.14, 0.22, 1, 6), trunkMat, SCENERY.trees.length);
    const needles = new InstancedMesh(
      new ConeGeometry(1, 1, 7),
      new MeshStandardMaterial({ color: 0x2e4a2c, roughness: 1, flatShading: true }),
      pines.length * 2,
    );
    const leaves = new InstancedMesh(
      new IcosahedronGeometry(1, 0),
      new MeshStandardMaterial({ color: 0x4d6a2c, roughness: 1, flatShading: true }),
      Math.max(1, broad.length * 2),
    );
    SCENERY.trees.forEach((t, i) => {
      const y = getTerrainHeight(t.x, t.z) - 0.2;
      _dummy.quaternion.identity();
      _dummy.rotation.set(0, t.turn, 0);
      _dummy.position.set(t.x, y + t.height * 0.15, t.z);
      _dummy.scale.set(1, t.height * 0.3, 1);
      _dummy.updateMatrix();
      trunks.setMatrixAt(i, _dummy.matrix);
    });
    pines.forEach((t, i) => {
      const y = getTerrainHeight(t.x, t.z) - 0.2;
      _dummy.rotation.set(0, t.turn, 0);
      _dummy.position.set(t.x, y + t.height * 0.52, t.z);
      _dummy.scale.set(t.width, t.height * 0.65, t.width);
      _dummy.updateMatrix();
      needles.setMatrixAt(i * 2, _dummy.matrix);
      _dummy.position.set(t.x, y + t.height * 0.82, t.z);
      _dummy.scale.set(t.width * 0.7, t.height * 0.45, t.width * 0.7);
      _dummy.updateMatrix();
      needles.setMatrixAt(i * 2 + 1, _dummy.matrix);
    });
    broad.forEach((t, i) => {
      const y = getTerrainHeight(t.x, t.z) - 0.2;
      _dummy.rotation.set(0.2, t.turn, 0.1);
      _dummy.position.set(t.x, y + t.height * 0.62, t.z);
      _dummy.scale.set(t.width * 1.5, t.height * 0.32, t.width * 1.4);
      _dummy.updateMatrix();
      leaves.setMatrixAt(i * 2, _dummy.matrix);
      _dummy.position.set(t.x + t.width * 0.4, y + t.height * 0.8, t.z - t.width * 0.3);
      _dummy.scale.set(t.width * 1.0, t.height * 0.24, t.width * 1.1);
      _dummy.updateMatrix();
      leaves.setMatrixAt(i * 2 + 1, _dummy.matrix);
    });
    for (const m of [trunks, needles, leaves]) {
      m.castShadow = true;
      m.receiveShadow = true;
      scene.add(m);
    }
    this.trees = { trunks, needles, leaves };
  }

  /** Grass tufts and wild flowers, densest on the meadow where the fighting is. */
  _grass(scene) {
    const rng = createRng(21);
    const blades = [];
    for (let b = 0; b < 5; b++) {
      const g = new ConeGeometry(0.025, 0.42 + b * 0.04, 3);
      g.translate(0, 0.21, 0);
      g.rotateZ((b - 2) * 0.22);
      g.rotateY(b * 1.3);
      blades.push(g);
    }
    const tuft = mergeGeometries(blades, false);
    const count = 6000;
    const mesh = new InstancedMesh(tuft, new MeshStandardMaterial({ color: 0xffffff, roughness: 1 }), count);
    const colour = new Color();
    const base = new Color(0x5f7434);
    const dry = new Color(0x9c9a55);
    let placed = 0;
    for (let i = 0; i < count * 3 && placed < count; i++) {
      // Biased toward the centre: r ∝ u² over 0..95 m.
      const u = rng();
      const r = 2 + u * u * 93;
      const a = rng() * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      getTerrainNormal(x, z, _n);
      if (_n.y < 0.9) continue; // not on steep banks
      const s = 0.55 + rng() * 0.9;
      _dummy.position.set(x, getTerrainHeight(x, z) - 0.02, z);
      _dummy.quaternion.setFromUnitVectors(WORLD_UP, _n);
      _dummy.rotateY(rng() * 6.28);
      _dummy.scale.set(s, s * (0.7 + rng() * 0.6), s);
      _dummy.updateMatrix();
      mesh.setMatrixAt(placed, _dummy.matrix);
      mesh.setColorAt(placed, colour.copy(base).lerp(dry, rng() * 0.6));
      placed++;
    }
    mesh.count = placed;
    mesh.receiveShadow = true;
    scene.add(mesh);
    this.grass = mesh;

    // Flowers: tiny coloured heads on the meadow.
    const flowers = new InstancedMesh(new IcosahedronGeometry(0.035, 0), new MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }), 900);
    const palette = [0xf2efe6, 0xe8d24a, 0xb878c8, 0xe06b4a];
    for (let i = 0; i < 900; i++) {
      const u = rng();
      const r = SPAWN_CLEAR * 0.3 + u * 60;
      const a = rng() * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      _dummy.position.set(x, getTerrainHeight(x, z) + 0.28 + rng() * 0.1, z);
      _dummy.quaternion.identity();
      _dummy.scale.setScalar(0.8 + rng() * 0.6);
      _dummy.updateMatrix();
      flowers.setMatrixAt(i, _dummy.matrix);
      flowers.setColorAt(i, colour.set(palette[Math.floor(rng() * palette.length)]));
    }
    scene.add(flowers);
    this.flowers = flowers;
  }

  /** Banners on tall poles: at each ruin and on the hilltops. They stir in the wind. */
  _banners(scene) {
    const wood = new MeshStandardMaterial({ color: 0x4b3a29, roughness: 0.9 });
    const cloth = {
      red: new MeshStandardMaterial({ color: 0x8e2a22, roughness: 0.85, side: DoubleSide }),
      blue: new MeshStandardMaterial({ color: 0x23407a, roughness: 0.85, side: DoubleSide }),
    };
    const poles = [];
    for (const b of SCENERY.banners) {
      const y = getTerrainHeight(b.x, b.z) - 0.3;
      const pole = new CylinderGeometry(0.05, 0.07, b.height + 0.3, 6).toNonIndexed();
      pole.translate(b.x, y + (b.height + 0.3) / 2, b.z);
      poles.push(pole);
      const bar = new CylinderGeometry(0.03, 0.03, 1.3, 5).toNonIndexed();
      bar.rotateZ(Math.PI / 2);
      bar.translate(b.x + 0.55, y + b.height + 0.05, b.z);
      poles.push(bar);
      const banner = createBanner(cloth[b.colour], 1.0, 2.4);
      banner.position.set(b.x + 0.6, y + b.height, b.z + 0.05);
      scene.add(banner);
      this.banners.push({ object: banner, phase: b.phase, amount: 0.12 });
    }
    const merged = mergeGeometries(poles, false);
    for (const g of poles) g.dispose();
    const mesh = new Mesh(merged, wood);
    mesh.castShadow = true;
    scene.add(mesh);
  }

  /** Per frame: wind in the banners; sky and shadows travel with the viewer. */
  update(time, camera, focus) {
    for (const { object, phase, amount } of this.banners) {
      object.rotation.x = Math.sin(time * 1.1 + phase) * amount * 0.6;
      object.rotation.z = Math.sin(time * 1.7 + phase * 1.3) * amount * 0.4;
    }
    if (camera) this.sky.position.copy(camera.position);
    if (focus) this.followShadow(focus);
  }
}

/**
 * A cloth banner with a gentle curve, built as a subdivided plane; it sways as a rigid
 * piece (so motion blur sees it move correctly).
 */
function createBanner(material, width, height) {
  const g = new PlaneGeometry(width, height, 6, 8);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    pos.setZ(i, Math.sin((y / height + 0.5) * Math.PI) * 0.05 + Math.sin(x * 4) * 0.015);
  }
  g.translate(0, -height / 2, 0);
  g.computeVertexNormals();
  const mesh = new Mesh(g, material);
  mesh.castShadow = true;
  const holder = new Group();
  holder.add(mesh);
  const hem = new Mesh(new BoxGeometry(width, 0.06, 0.02), new MeshStandardMaterial({ color: new Color(0x1d1b19) }));
  hem.position.set(0, -height + 0.03, 0.01);
  holder.add(hem);
  return holder;
}
