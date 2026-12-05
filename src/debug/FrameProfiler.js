/**
 * Frame timing for the debug telemetry: frame time (smoothed and worst of the last
 * second), simulation time and ticks per frame, per-render-pass CPU time and — where the
 * browser exposes EXT_disjoint_timer_query_webgl2 — real GPU time per pass, plus draw
 * calls and triangles for the whole frame (shadows and post passes included).
 *
 * Sections are timed with begin(name) / end(name). GPU queries resolve a few frames
 * later and are read without stalling. Profiling costs nothing while disabled.
 */

const SMOOTH = 0.1; // EMA weight per sample
const WORST_WINDOW = 1; // s

export function ema(previous, sample, weight = SMOOTH) {
  if (!Number.isFinite(sample)) return previous;
  return previous === undefined || !Number.isFinite(previous) ? sample : previous + (sample - previous) * weight;
}

export class FrameProfiler {
  constructor(renderer = null, now = () => performance.now()) {
    this.renderer = renderer;
    this.now = now;
    this.enabled = false;
    this.frameMs = undefined;
    this.worstMs = 0;
    this._worstWindow = 0;
    this._worstAccum = 0;
    this.simMs = undefined;
    this.ticks = 0;
    this._simAccum = 0;
    this._ticksAccum = 0;
    this.cpu = {};
    this.gpu = {};
    this.order = [];
    this.calls = 0;
    this.triangles = 0;
    this._open = new Map();

    const gl = renderer?.getContext?.();
    this.gl = gl && typeof gl.createQuery === 'function' ? gl : null;
    this.timer = this.gl ? this.gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    this._pool = [];
    this._pending = [];
    this._gpuActive = null;
  }

  get gpuTiming() {
    return !!this.timer;
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (this.renderer) this.renderer.info.autoReset = !this.enabled;
    if (!this.enabled) {
      this.cpu = {};
      this.gpu = {};
      this.order.length = 0;
    }
  }

  /** Start of a rendered frame. */
  beginFrame() {
    if (!this.enabled) return;
    this._pollGpu();
    this.renderer?.info.reset();
  }

  /** A simulation tick took `ms`. */
  addSim(ms) {
    this._simAccum += ms;
    this._ticksAccum++;
  }

  begin(name) {
    if (!this.enabled) return;
    if (!this.order.includes(name)) this.order.push(name);
    this._open.set(name, this.now());
    if (this.timer && !this._gpuActive) {
      const q = this._pool.pop() ?? this.gl.createQuery();
      this.gl.beginQuery(this.timer.TIME_ELAPSED_EXT, q);
      this._gpuActive = { name, q };
    }
  }

  end(name) {
    if (!this.enabled) return;
    const t0 = this._open.get(name);
    if (t0 !== undefined) this.cpu[name] = ema(this.cpu[name], this.now() - t0);
    this._open.delete(name);
    if (this._gpuActive?.name === name) {
      this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this._pending.push(this._gpuActive);
      this._gpuActive = null;
    }
  }

  /** End of a rendered frame that lasted `frameDt` seconds. */
  endFrame(frameDt) {
    const ms = frameDt * 1000;
    this.frameMs = ema(this.frameMs, ms);
    this._worstAccum = Math.max(this._worstAccum, ms);
    this._worstWindow += frameDt;
    if (this._worstWindow >= WORST_WINDOW) {
      this.worstMs = this._worstAccum;
      this._worstAccum = 0;
      this._worstWindow = 0;
    }
    this.simMs = ema(this.simMs, this._simAccum);
    this.ticks = this._ticksAccum;
    this._simAccum = 0;
    this._ticksAccum = 0;
    if (this.enabled && this.renderer) {
      this.calls = this.renderer.info.render.calls;
      this.triangles = this.renderer.info.render.triangles;
    }
  }

  _pollGpu() {
    if (!this.timer || this._pending.length === 0) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT);
    while (this._pending.length) {
      const { name, q } = this._pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      this._pending.shift();
      if (!disjoint) this.gpu[name] = ema(this.gpu[name], gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      this._pool.push(q);
    }
  }

  /** One-line summary for the telemetry panel. */
  summary() {
    const f = (v) => (v === undefined ? '—' : v.toFixed(v < 10 ? 2 : 1));
    const passes = this.order
      .map((name) => `${name} ${f(this.gpu[name] ?? this.cpu[name])}`)
      .join(' · ');
    const fps = this.frameMs ? Math.round(1000 / this.frameMs) : 0;
    return [
      `frame ${f(this.frameMs)} ms (${fps} fps, worst ${f(this.worstMs)}) · sim ${f(this.simMs)} ms / ${this.ticks} tick${this.ticks === 1 ? '' : 's'}`,
      `${this.timer ? 'gpu' : 'cpu'} ms: ${passes || '—'}`,
      `${this.calls} draw calls · ${(this.triangles / 1000).toFixed(0)}k triangles`,
    ];
  }
}
