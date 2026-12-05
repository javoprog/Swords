import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
} from 'three';
import { BLUR, shutterScale } from './opticsMath.js';

/**
 * First-person lens post-processing pipeline (custom passes on WebGLRenderTargets):
 *
 *   1. scene      → HDR target (half float, 4× MSAA, linear — no tone mapping yet)
 *   2. velocity   → per-object + camera screen-space motion and view depth, with the
 *                   combat-readability response applied (velocity buffer)
 *   3. tile max   → largest motion per tile;  4. neighbour max → over 3×3 tiles
 *   5. reconstruct→ depth-aware directional blur along the dominant motion
 *                   (McGuire et al. 2012), so a blade streaks across a still background
 *   6. metering   → centre-weighted log-average luminance → eye-like adaptation (1×1)
 *   7. lens       → barrel distortion, edge chromatic aberration, auto-exposure, then the
 *                   renderer's ACES Filmic tone mapping and sRGB output, then grading,
 *                   vignette and sensor grain — straight to the screen.
 */

const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

class FullscreenPass {
  constructor(material) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.material = material;
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  render(renderer, target) {
    renderer.setRenderTarget(target);
    renderer.render(this.mesh, this.camera);
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

const pass = (fragmentShader, uniforms, extra = {}) =>
  new FullscreenPass(
    new ShaderMaterial({
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader,
      uniforms,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      ...extra,
    }),
  );

// ---- 2. Velocity -------------------------------------------------------------------------

const VELOCITY_VERTEX = /* glsl */ `
  uniform mat4 prevModelMatrix;
  uniform mat4 prevViewMatrix;
  varying vec4 vCurr;
  varying vec4 vPrevTotal;
  varying vec4 vPrevObject;
  varying float vViewZ;
  void main() {
    vec4 local = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      local = instanceMatrix * local;
    #endif
    vec4 mv = viewMatrix * (modelMatrix * local);
    vec4 prevWorld = prevModelMatrix * local;
    vCurr = projectionMatrix * mv;
    vPrevTotal = projectionMatrix * prevViewMatrix * prevWorld; // object + camera motion
    vPrevObject = projectionMatrix * viewMatrix * prevWorld;   // object motion only
    vViewZ = -mv.z;
    gl_Position = vCurr;
  }`;

// Mirrors opticsMath.screenVelocity / shutterScale / blurResponse.
const VELOCITY_FRAGMENT = /* glsl */ `
  uniform vec2 resolution;
  uniform float shutterScale;
  uniform float objectBlur;
  uniform float cameraBlur;
  uniform float deadzone;
  uniform float knee;
  uniform float maxStreak;
  varying vec4 vCurr;
  varying vec4 vPrevTotal;
  varying vec4 vPrevObject;
  varying float vViewZ;
  vec2 toPixels(vec4 a, vec4 b) {
    if (a.w <= 1e-5 || b.w <= 1e-5) return vec2(0.0);
    return (a.xy / a.w - b.xy / b.w) * 0.5 * resolution;
  }
  void main() {
    vec2 total = toPixels(vCurr, vPrevTotal);
    vec2 object = toPixels(vCurr, vPrevObject);
    vec2 streak = (object * objectBlur + (total - object) * cameraBlur) * shutterScale;
    float len = length(streak);
    float x = max(0.0, len - deadzone) / knee;
    float drawn = maxStreak * (1.0 - exp(-x * x));
    vec2 radius = len > 1e-4 ? streak / len * drawn * 0.5 : vec2(0.0);
    gl_FragColor = vec4(radius, vViewZ, 1.0);
  }`;

// ---- 3–4. Tile max / neighbour max ---------------------------------------------------------

const TILE_MAX_FRAGMENT = /* glsl */ `
  uniform sampler2D tVelocity;
  uniform float tileSize;
  uniform vec2 size;
  void main() {
    int tile = int(tileSize);
    ivec2 base = ivec2(gl_FragCoord.xy) * tile;
    ivec2 last = ivec2(size) - 1;
    vec2 best = vec2(0.0);
    float bestLen = 0.0;
    for (int y = 0; y < 48; y++) {
      if (y >= tile) break;
      for (int x = 0; x < 48; x++) {
        if (x >= tile) break;
        vec2 v = texelFetch(tVelocity, min(base + ivec2(x, y), last), 0).xy;
        float l = dot(v, v);
        if (l > bestLen) { bestLen = l; best = v; }
      }
    }
    gl_FragColor = vec4(best, 0.0, 1.0);
  }`;

const NEIGHBOR_MAX_FRAGMENT = /* glsl */ `
  uniform sampler2D tTileMax;
  uniform vec2 tiles;
  void main() {
    ivec2 c = ivec2(gl_FragCoord.xy);
    ivec2 last = ivec2(tiles) - 1;
    vec2 best = vec2(0.0);
    float bestLen = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 v = texelFetch(tTileMax, clamp(c + ivec2(x, y), ivec2(0), last), 0).xy;
        float l = dot(v, v);
        if (l > bestLen) { bestLen = l; best = v; }
      }
    }
    gl_FragColor = vec4(best, 0.0, 1.0);
  }`;

// ---- 5. Reconstruction (McGuire, Hennessy, Bukowski, Osman 2012) -------------------------

const RECONSTRUCT_FRAGMENT = /* glsl */ `
  #define SAMPLES ${BLUR.samples}
  #define SOFT_Z 0.06
  uniform sampler2D tColor;
  uniform sampler2D tVelocity;
  uniform sampler2D tNeighborMax;
  uniform vec2 size;
  uniform float tileSize;
  uniform float frame;
  varying vec2 vUv;
  float cone(float d, float r) { return clamp(1.0 - d / r, 0.0, 1.0); }
  float cylinder(float d, float r) { return 1.0 - smoothstep(0.95 * r, 1.05 * r, d); }
  // 1 when depth a is in front of depth b.
  float softDepth(float a, float b) { return clamp(1.0 - (a - b) / SOFT_Z, 0.0, 1.0); }
  float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
  void main() {
    ivec2 px = ivec2(gl_FragCoord.xy);
    vec4 c0 = texture2D(tColor, vUv);
    vec2 vn = texelFetch(tNeighborMax, px / int(tileSize), 0).xy;
    float lenN = length(vn);
    if (lenN < 0.5) { gl_FragColor = c0; return; }
    vec3 v0 = texelFetch(tVelocity, px, 0).xyz;
    float len0 = max(length(v0.xy), 0.5);
    float w0 = 1.0 / len0;
    vec3 sum = c0.rgb * w0;
    float wsum = w0;
    float j = ign(gl_FragCoord.xy + frame * 5.588238) - 0.5;
    ivec2 last = ivec2(size) - 1;
    for (int i = 0; i < SAMPLES; i++) {
      float t = mix(-1.0, 1.0, (float(i) + j + 1.0) / float(SAMPLES + 1));
      vec2 offset = vn * t;
      ivec2 py = clamp(px + ivec2(round(offset)), ivec2(0), last);
      vec3 vy = texelFetch(tVelocity, py, 0).xyz;
      float d = length(offset);
      float lenY = max(length(vy.xy), 0.5);
      float f = softDepth(vy.z, v0.z); // sample in front of the centre: its blur covers us
      float b = softDepth(v0.z, vy.z); // sample behind: visible through our own blur
      float a = f * cone(d, lenY) + b * cone(d, len0) + cylinder(d, lenY) * cylinder(d, len0) * 2.0;
      sum += texelFetch(tColor, py, 0).rgb * a;
      wsum += a;
    }
    gl_FragColor = vec4(sum / wsum, 1.0);
  }`;

// ---- 6. Metering and adaptation ------------------------------------------------------------

const LUMA_FRAGMENT = /* glsl */ `
  uniform sampler2D tColor;
  varying vec2 vUv;
  void main() {
    // 4×4 samples per cell of a 64×64 grid; centre-weighted like a camera's meter.
    vec2 cell = vec2(1.0 / 64.0);
    vec2 origin = floor(vUv * 64.0) / 64.0;
    float logSum = 0.0;
    for (int y = 0; y < 4; y++) {
      for (int x = 0; x < 4; x++) {
        vec2 uv = origin + (vec2(x, y) + 0.5) * cell / 4.0;
        vec3 c = texture2D(tColor, uv).rgb;
        logSum += log(dot(c, vec3(0.2126, 0.7152, 0.0722)) + 1e-4);
      }
    }
    float w = mix(0.35, 1.0, 1.0 - smoothstep(0.1, 0.75, length(vUv - 0.5)));
    gl_FragColor = vec4(logSum / 16.0 * w, w, 0.0, 1.0);
  }`;

const AVERAGE_FRAGMENT = /* glsl */ `
  uniform sampler2D tLuma;
  void main() {
    vec2 acc = vec2(0.0);
    for (int y = 0; y < 64; y++) {
      for (int x = 0; x < 64; x++) acc += texelFetch(tLuma, ivec2(x, y), 0).xy;
    }
    gl_FragColor = vec4(exp(acc.x / max(acc.y, 1e-4)), 0.0, 0.0, 1.0);
  }`;

// Mirrors opticsMath.adaptLuminance.
const ADAPT_FRAGMENT = /* glsl */ `
  uniform sampler2D tTarget;
  uniform sampler2D tPrevious;
  uniform float dt;
  uniform float rateUp;
  uniform float rateDown;
  uniform float initialised;
  void main() {
    float target = texelFetch(tTarget, ivec2(0), 0).r;
    float previous = texelFetch(tPrevious, ivec2(0), 0).r;
    float rate = target > previous ? rateUp : rateDown;
    float adapted = previous + (target - previous) * (1.0 - exp(-dt * rate));
    gl_FragColor = vec4(initialised > 0.5 ? adapted : target, 0.0, 0.0, 1.0);
  }`;

// ---- 7. Lens, exposure, tone mapping, grading ----------------------------------------------

// Barrel mapping mirrors opticsMath.barrelSourceUV; exposure mirrors exposureFor.
const LENS_FRAGMENT = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tLuminance;
  uniform float aspect;
  uniform float k1;
  uniform float k2;
  uniform float chromatic;
  uniform float trauma;
  uniform float autoExposure;
  uniform float exposureKey;
  uniform float exposureMin;
  uniform float exposureMax;
  uniform float exposureComp;
  uniform float contrast;
  uniform float saturation;
  uniform float vignette;
  uniform float grain;
  uniform float time;
  uniform vec2 size;
  varying vec2 vUv;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

  void main() {
    vec2 asp = vec2(aspect, 1.0);
    vec2 p = (vUv - 0.5) * asp;
    float r2 = dot(p, p);
    float rmax2 = dot(0.5 * asp, 0.5 * asp);
    float fmax = 1.0 + k1 * rmax2 + k2 * rmax2 * rmax2;
    vec2 src = p * ((1.0 + k1 * r2 + k2 * r2 * r2) / fmax);
    float rn = sqrt(r2 / rmax2); // 0 centre … 1 corner

    // Lateral chromatic aberration: radial R/B split concentrated in the outer lens,
    // opened up by heavy trauma.
    float edge = smoothstep(0.55, 1.0, rn);
    float ca = chromatic * (0.0045 + trauma * 0.008) * edge * edge;
    vec2 uvG = clamp(src / asp + 0.5, 0.0, 1.0);
    vec2 uvR = clamp(src * (1.0 + ca) / asp + 0.5, 0.0, 1.0);
    vec2 uvB = clamp(src * (1.0 - ca) / asp + 0.5, 0.0, 1.0);
    vec3 col = vec3(texture2D(tColor, uvR).r, texture2D(tColor, uvG).g, texture2D(tColor, uvB).b);

    float adapted = texture2D(tLuminance, vec2(0.5)).r;
    float auto = clamp(exposureKey / max(adapted, 1e-4), exposureMin, exposureMax);
    col *= mix(1.0, auto, autoExposure) * exp2(exposureComp);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>

    // Display-space grade: punchy contrast, slightly muted colour, cool shadows.
    vec3 c = gl_FragColor.rgb;
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(luma), c, saturation);
    c = mix(c, c * c * (3.0 - 2.0 * c), contrast);
    c += vec3(-0.012, 0.0, 0.018) * (1.0 - smoothstep(0.0, 0.45, luma));
    // Optical vignetting.
    c *= 1.0 - vignette * 0.5 * pow(smoothstep(0.35, 1.05, rn), 1.4);
    // Sensor grain: animated, stronger in the shadows.
    float n = hash(floor(vUv * size) + fract(time * 7.13) * vec2(91.7, 37.3)) - 0.5;
    c += n * grain * 0.055 * mix(1.35, 0.45, luma);
    gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
  }`;

const CLEAR_VELOCITY = new Color(0, 0, 10000);

export class LensPipeline {
  static isSupported(renderer) {
    const ext = renderer.extensions;
    return ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
  }

  constructor(renderer, settings) {
    /** Optional FrameProfiler: per-pass timings for the debug telemetry. */
    this.profiler = null;
    this.renderer = renderer;
    this.settings = settings;
    this.width = 1;
    this.height = 1;
    this.frame = 0;
    this.time = 0;
    this.trauma = 0;
    /** Objects that must not write motion (particles, trails, debug helpers). */
    this.excluded = new Set();
    this._prevWorld = new Map();
    this._rendered = [];
    this._prevView = new Matrix4();
    this._hasHistory = false;
    this._lumaInitialised = false;
    this._savedClear = new Color();

    const half = { type: HalfFloatType, depthBuffer: false };
    this.sceneRT = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    this.velocityRT = new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: NearestFilter, magFilter: NearestFilter });
    this.tileRT = new WebGLRenderTarget(1, 1, { ...half, minFilter: NearestFilter, magFilter: NearestFilter });
    this.neighborRT = new WebGLRenderTarget(1, 1, { ...half, minFilter: NearestFilter, magFilter: NearestFilter });
    this.blurRT = new WebGLRenderTarget(1, 1, { ...half, minFilter: LinearFilter, magFilter: LinearFilter });
    this.lumaRT = new WebGLRenderTarget(64, 64, { ...half, minFilter: NearestFilter, magFilter: NearestFilter });
    this.avgRT = new WebGLRenderTarget(1, 1, { ...half, minFilter: NearestFilter, magFilter: NearestFilter });
    this.adaptRT = [0, 1].map(() => new WebGLRenderTarget(1, 1, { ...half, minFilter: NearestFilter, magFilter: NearestFilter }));
    this._adaptIndex = 0;

    const prevModel = new Matrix4();
    this.velocityMaterial = new ShaderMaterial({
      vertexShader: VELOCITY_VERTEX,
      fragmentShader: VELOCITY_FRAGMENT,
      side: DoubleSide,
      toneMapped: false,
      uniforms: {
        prevModelMatrix: { value: prevModel },
        prevViewMatrix: { value: new Matrix4() },
        resolution: { value: new Vector2() },
        shutterScale: { value: 1 },
        objectBlur: { value: 1 },
        cameraBlur: { value: 1 },
        deadzone: { value: BLUR.deadzone },
        knee: { value: BLUR.knee },
        maxStreak: { value: BLUR.maxStreak },
      },
    });
    // Per-object previous transform, set just before each object is drawn.
    this.velocityMaterial.onBeforeRender = (renderer, scene, camera, geometry, object) => {
      prevModel.copy(this._prevWorld.get(object) ?? object.matrixWorld);
      this.velocityMaterial.uniformsNeedUpdate = true;
      this._rendered.push(object);
    };

    this.tilePass = pass(TILE_MAX_FRAGMENT, { tVelocity: { value: null }, tileSize: { value: 16 }, size: { value: new Vector2() } });
    this.neighborPass = pass(NEIGHBOR_MAX_FRAGMENT, { tTileMax: { value: null }, tiles: { value: new Vector2() } });
    this.reconstructPass = pass(RECONSTRUCT_FRAGMENT, {
      tColor: { value: null },
      tVelocity: { value: null },
      tNeighborMax: { value: null },
      size: { value: new Vector2() },
      tileSize: { value: 16 },
      frame: { value: 0 },
    });
    this.lumaPass = pass(LUMA_FRAGMENT, { tColor: { value: null } });
    this.averagePass = pass(AVERAGE_FRAGMENT, { tLuma: { value: this.lumaRT.texture } });
    this.adaptPass = pass(ADAPT_FRAGMENT, {
      tTarget: { value: this.avgRT.texture },
      tPrevious: { value: null },
      dt: { value: 0 },
      rateUp: { value: 2.6 },
      rateDown: { value: 1.4 },
      initialised: { value: 0 },
    });
    this.lensPass = pass(
      LENS_FRAGMENT,
      {
        tColor: { value: null },
        tLuminance: { value: null },
        aspect: { value: 1 },
        k1: { value: 0 },
        k2: { value: 0 },
        chromatic: { value: 1 },
        trauma: { value: 0 },
        autoExposure: { value: 1 },
        exposureKey: { value: 0.32 },
        exposureMin: { value: 0.6 },
        exposureMax: { value: 1.75 },
        exposureComp: { value: 0 },
        contrast: { value: 0.22 },
        saturation: { value: 0.92 },
        vignette: { value: 1 },
        grain: { value: 1 },
        time: { value: 0 },
        size: { value: new Vector2() },
      },
      { toneMapped: true },
    );
  }

  setSize(width, height, pixelRatio) {
    const w = Math.max(1, Math.floor(width * pixelRatio));
    const h = Math.max(1, Math.floor(height * pixelRatio));
    this.width = w;
    this.height = h;
    this.aspect = width / Math.max(1, height);
    this.scale = h / 1080; // readability constants are tuned at 1080 lines
    this.tileSize = Math.min(48, Math.max(8, Math.ceil((BLUR.maxStreak * this.scale) / 2)));
    this.tiles = new Vector2(Math.ceil(w / this.tileSize), Math.ceil(h / this.tileSize));
    for (const rt of [this.sceneRT, this.velocityRT, this.blurRT]) rt.setSize(w, h);
    this.tileRT.setSize(this.tiles.x, this.tiles.y);
    this.neighborRT.setSize(this.tiles.x, this.tiles.y);
    this.resetHistory();
  }

  /** Forget motion history (camera cuts, teleports, round resets). */
  resetHistory() {
    this._hasHistory = false;
    this._prevWorld.clear();
  }

  exclude(object) {
    this.excluded.add(object);
  }

  /** Undo exclude() (an object leaving the scene). */
  include(object) {
    this.excluded.delete(object);
    this._prevWorld.delete(object);
  }

  /**
   * lens: true applies the first-person optics (distortion, aberration, grain); inspection
   * views pass false and get motion blur, exposure and grading through a clean lens.
   */
  render(scene, camera, frameDt, { trauma = 0, lens = true } = {}) {
    const r = this.renderer;
    const s = this.settings;
    this.frame++;
    this.time += frameDt;

    const prof = this.profiler;

    // 1. Scene → HDR.
    prof?.begin('scene');
    r.shadowMap.needsUpdate = true;
    r.setRenderTarget(this.sceneRT);
    r.render(scene, camera);
    r.shadowMap.needsUpdate = false;
    prof?.end('scene');

    let color = this.sceneRT.texture;
    const blurOn = s.motionBlur > 0.001;
    if (blurOn) {
      prof?.begin('velocity');
      this._velocity(scene, camera, frameDt);
      prof?.end('velocity');
      prof?.begin('blur');
      color = this._reconstruct(color);
      prof?.end('blur');
    } else {
      this._hasHistory = false;
    }

    // 6. Metering and adaptation (on the unblurred image).
    prof?.begin('exposure');
    this.lumaPass.material.uniforms.tColor.value = this.sceneRT.texture;
    this.lumaPass.render(r, this.lumaRT);
    this.averagePass.render(r, this.avgRT);
    const prev = this.adaptRT[this._adaptIndex];
    const next = this.adaptRT[1 - this._adaptIndex];
    const au = this.adaptPass.material.uniforms;
    au.tPrevious.value = prev.texture;
    au.dt.value = Math.min(frameDt, 0.1);
    au.initialised.value = this._lumaInitialised ? 1 : 0;
    this.adaptPass.render(r, next);
    this._adaptIndex = 1 - this._adaptIndex;
    this._lumaInitialised = true;
    prof?.end('exposure');

    // 7. Lens → screen.
    prof?.begin('lens');
    const lu = this.lensPass.material.uniforms;
    lu.tColor.value = color;
    lu.tLuminance.value = next.texture;
    lu.aspect.value = this.aspect;
    lu.k1.value = lens ? s.distortion : 0;
    lu.k2.value = lens ? s.distortion * 0.45 : 0;
    lu.chromatic.value = lens ? s.chromatic : 0;
    lu.trauma.value = trauma;
    lu.autoExposure.value = s.autoExposure ? 1 : 0;
    lu.exposureComp.value = s.exposureComp;
    lu.vignette.value = lens ? s.vignette : 0.3;
    lu.grain.value = lens ? s.grain : 0;
    lu.time.value = this.time;
    lu.size.value.set(this.width, this.height);
    this.lensPass.render(r, null);
    prof?.end('lens');
  }

  _velocity(scene, camera, frameDt) {
    const r = this.renderer;
    const s = this.settings;
    const u = this.velocityMaterial.uniforms;
    u.prevViewMatrix.value.copy(this._hasHistory ? this._prevView : camera.matrixWorldInverse);
    u.resolution.value.set(this.width, this.height);
    u.shutterScale.value = shutterScale(BLUR.shutter, frameDt);
    u.objectBlur.value = s.motionBlur;
    u.cameraBlur.value = s.motionBlur * s.cameraBlur;
    u.deadzone.value = BLUR.deadzone * this.scale;
    u.knee.value = BLUR.knee * this.scale;
    u.maxStreak.value = BLUR.maxStreak * this.scale;

    const hidden = [];
    for (const o of this.excluded) {
      if (o.visible) {
        o.visible = false;
        hidden.push(o);
      }
    }
    const background = scene.background;
    scene.background = null;
    scene.overrideMaterial = this.velocityMaterial;
    r.getClearColor(this._savedClear);
    const savedAlpha = r.getClearAlpha();
    r.setClearColor(CLEAR_VELOCITY, 1);
    this._rendered.length = 0;

    r.setRenderTarget(this.velocityRT);
    r.clear();
    r.render(scene, camera);

    r.setClearColor(this._savedClear, savedAlpha);
    scene.overrideMaterial = null;
    scene.background = background;
    for (const o of hidden) o.visible = true;

    // History for the next frame.
    for (const o of this._rendered) {
      let m = this._prevWorld.get(o);
      if (!m) this._prevWorld.set(o, (m = new Matrix4()));
      m.copy(o.matrixWorld);
    }
    this._prevView.copy(camera.matrixWorldInverse);
    this._hasHistory = true;
  }

  _reconstruct(color) {
    const r = this.renderer;
    const tu = this.tilePass.material.uniforms;
    tu.tVelocity.value = this.velocityRT.texture;
    tu.tileSize.value = this.tileSize;
    tu.size.value.set(this.width, this.height);
    this.tilePass.render(r, this.tileRT);

    const nu = this.neighborPass.material.uniforms;
    nu.tTileMax.value = this.tileRT.texture;
    nu.tiles.value.copy(this.tiles);
    this.neighborPass.render(r, this.neighborRT);

    const ru = this.reconstructPass.material.uniforms;
    ru.tColor.value = color;
    ru.tVelocity.value = this.velocityRT.texture;
    ru.tNeighborMax.value = this.neighborRT.texture;
    ru.size.value.set(this.width, this.height);
    ru.tileSize.value = this.tileSize;
    ru.frame.value = this.frame % 64;
    this.reconstructPass.render(r, this.blurRT);
    return this.blurRT.texture;
  }

  /** Metered (adapted) scene luminance, read back from the GPU (diagnostics, calibration). */
  readAdaptedLuminance() {
    const r = this.renderer;
    const gl = r.getContext();
    const buf = new Float32Array(4);
    r.setRenderTarget(this.adaptRT[this._adaptIndex]);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, buf);
    r.setRenderTarget(null);
    return buf[0];
  }
}
