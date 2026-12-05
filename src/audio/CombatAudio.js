import { Vector3 } from 'three';
import { SWORD_POINTS } from '../warrior/Longsword.js';
import {
  bodyHitParams,
  breathParams,
  clashParams,
  footstepParams,
  groundImpactParams,
  scrapeParams,
  spatial,
  whooshParams,
} from './audioParams.js';

const STORAGE_KEY = 'swords.audio.v1';
const MAX_VOICES = 28;

const _tip = new Vector3();

/**
 * Procedural combat foley — zero audio assets. Everything is synthesised with Web Audio:
 * inharmonic partials for ringing steel, filtered noise for scrapes, whooshes, breath and
 * turf, pitched-down sines for thuds, a generated impulse response for the open valley's
 * faint echo. The AudioContext is created on the first user gesture (browser autoplay rules);
 * until then — and wherever Web Audio is unavailable — every call is a silent no-op.
 */
export class CombatAudio {
  constructor() {
    this.available = typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
    this.ctx = null;
    this.volume = 0.8;
    this.muted = false;
    this.voices = 0;
    this.listener = new Vector3();
    this.listenerRight = new Vector3(1, 0, 0);
    this.time = 0;
    this._lastStep = 0;
    this._load();
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Call from a user gesture (click / key). Safe to call repeatedly. */
  unlock() {
    if (!this.available) return;
    if (!this.ctx) this._build();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, Number(v) || 0));
    this._applyMaster();
    this._save();
  }

  setMuted(m) {
    this.muted = !!m;
    this._applyMaster();
    this._save();
  }

  toggleMute() {
    this.setMuted(!this.muted);
  }

  setListener(camera) {
    this.listener.copy(camera.position);
    this.listenerRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
  }

  // ---- Graph -------------------------------------------------------------------------------

  _build() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 8;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.18;
    this.master.connect(comp).connect(ctx.destination);

    // Dry bus and a light open-air reverb send (the far slopes answering back).
    this.bus = ctx.createGain();
    this.bus.connect(this.master);
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this._impulse(1.8, 3.4);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.12;
    this.bus.connect(this.reverbSend).connect(this.reverb).connect(this.master);

    // Two seconds of white noise, shared by every noise-based voice.
    const len = Math.floor(ctx.sampleRate * 2);
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    // Continuous voices: one whoosh per sword (made as fighters appear), the bind scrape,
    // the player's breath.
    this.whooshes = [];
    this.scrape = this._loop('bandpass');
    this.breath = this._loop('bandpass');
    this._applyMaster();
  }

  _applyMaster() {
    if (!this.ctx) return;
    const target = this.muted ? 0 : this.volume * 0.9;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03);
  }

  /** Exponentially decaying stereo noise with sparse early reflections. */
  _impulse(seconds, decayPower) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // A few early reflections off the walls, then the diffuse tail.
        const early = i % Math.floor(ctx.sampleRate * (0.021 + ch * 0.004)) === 0 ? 0.6 : 0;
        d[i] = ((Math.random() * 2 - 1) * 0.5 + early) * Math.pow(1 - t, decayPower);
      }
    }
    return buf;
  }

  _loop(filterType) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    const g = ctx.createGain();
    g.gain.value = 0;
    const pan = ctx.createStereoPanner();
    src.connect(filter).connect(g).connect(pan).connect(this.bus);
    src.start(0, Math.random() * 1.5);
    return { src, filter, gain: g, pan };
  }

  _panner(pan) {
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    p.connect(this.bus);
    return p;
  }

  _voice(seconds) {
    if (this.voices >= MAX_VOICES) return false;
    this.voices++;
    setTimeout(() => {
      this.voices = Math.max(0, this.voices - 1);
    }, seconds * 1000 + 50);
    return true;
  }

  /** Decaying sine partials (ringing metal). */
  _ring(partials, level, pan) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const longest = Math.max(...partials.map((p) => p.decay));
    if (!this._voice(longest)) return;
    const out = this._panner(pan);
    for (const p of partials) {
      const osc = ctx.createOscillator();
      osc.frequency.value = p.freq * (1 + (Math.random() - 0.5) * 0.01);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, p.gain * level * 0.35), t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + p.decay);
      osc.connect(g).connect(out);
      osc.start(t);
      osc.stop(t + p.decay + 0.05);
    }
  }

  /** Filtered noise burst (transients, crunches, dust). */
  _burst({ freq, q = 1, gain, decay }, pan, type = 'bandpass', attack = 0.002) {
    const ctx = this.ctx;
    if (!this._voice(decay)) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    src.connect(filter).connect(g).connect(this._panner(pan));
    src.start(t, Math.random() * 1.5, decay + 0.05);
  }

  /** Low sine whose pitch falls (thuds). */
  _thud({ freq, gain, decay, drop = 0.5 }, pan) {
    const ctx = this.ctx;
    if (!this._voice(decay)) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * drop), t + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    osc.connect(g).connect(this._panner(pan));
    osc.start(t);
    osc.stop(t + decay + 0.05);
  }

  /** A small bronze bell: three inharmonic partials, long ring. */
  _bell(freq, level) {
    if (!this.running) return;
    this._ring(
      [
        { freq, gain: 1, decay: 2.2 },
        { freq: freq * 2.76, gain: 0.45, decay: 1.4 },
        { freq: freq * 5.4, gain: 0.2, decay: 0.8 },
      ],
      level,
      -0.2,
    );
  }

  _where(point) {
    return spatial(this.listener, this.listenerRight, point);
  }

  // ---- Simulation events → one-shots --------------------------------------------------------

  onEvent(e) {
    if (!this.running) return;
    switch (e.type) {
      case 'clash': {
        const s = this._where(e.point);
        const contact = e.defenderContact === 'foible' ? 0.85 : e.defenderContact === 'middle' ? 0.5 : e.defenderContact === 'crossguard' ? 0 : 0.15;
        const p = clashParams({ speed: e.speed, edgeAlignment: e.edgeAlignment, leverage: e.leverage, contact });
        this._ring(p.partials, p.gain * s.gain, s.pan);
        this._burst({ ...p.transient, gain: p.transient.gain * s.gain }, s.pan, 'bandpass', 0.001);
        break;
      }
      case 'hit': {
        const s = this._where(e.point);
        const p = bodyHitParams({ damage: e.damage, zone: e.zone, kind: e.kind });
        this._thud({ ...p.thud, gain: p.thud.gain * s.gain }, s.pan);
        if (p.clank.gain > 0.02) {
          this._ring(
            [
              { freq: p.clank.freq, gain: 1, decay: p.clank.decay },
              { freq: p.clank.freq * 2.7, gain: 0.5, decay: p.clank.decay * 0.6 },
            ],
            p.clank.gain * s.gain,
            s.pan,
          );
        }
        break;
      }
      case 'broken': {
        const s = this._where(e.who.anchor);
        this._thud({ freq: 90, gain: 0.45 * s.gain, decay: 0.3, drop: 0.6 }, s.pan);
        this._burst({ freq: 700, q: 0.7, gain: 0.25 * s.gain, decay: 0.45 }, s.pan, 'bandpass', 0.06); // a hard exhale
        break;
      }
      case 'thud': {
        const s = this._where(e.point);
        const p = groundImpactParams(e.speed);
        this._thud({ freq: p.freq, gain: p.gain * s.gain, decay: p.decay, drop: 0.55 }, s.pan);
        this._burst({ freq: 420, q: 0.6, gain: p.dust * s.gain, decay: p.decay * 1.3 }, s.pan, 'lowpass', 0.01);
        break;
      }
      case 'step': {
        const now = this.ctx.currentTime;
        if (now - this._lastStep < 0.05) return;
        this._lastStep = now;
        const foot = e.who.curr.feet[e.foot].pos;
        const s = this._where(foot);
        const p = footstepParams(e.speed, Math.random());
        this._burst({ ...p, gain: p.gain * s.gain }, s.pan, 'bandpass', 0.004);
        break;
      }
      case 'fight':
        this._bell(620, 0.3); // a bell across the valley: the fight is on
        break;
      case 'over':
        if (e.outcome === 'victory') {
          this._bell(520, 0.4);
          setTimeout(() => this._bell(660, 0.32), 380);
          setTimeout(() => this._bell(780, 0.26), 760);
        } else {
          this._bell(330, 0.36);
          setTimeout(() => this._bell(262, 0.3), 700);
        }
        break;
      default:
        break;
    }
  }

  // ---- Continuous voices, once per rendered frame -------------------------------------------

  update(dt, match) {
    if (!this.running) return;
    this.time += dt;
    const t = this.ctx.currentTime;
    const smooth = 0.03;

    const fighters = match.fighters ?? match.warriors;
    while (this.whooshes.length < fighters.length) this.whooshes.push(this._loop('bandpass'));
    for (let i = fighters.length; i < this.whooshes.length; i++) this.whooshes[i].gain.gain.setTargetAtTime(0, t, smooth);
    fighters.forEach((w, i) => {
      const v = this.whooshes[i];
      const p = whooshParams(w.down ? 0 : w.tipSpeed);
      w.body.pointWorld(SWORD_POINTS.tip, _tip);
      const s = this._where(_tip);
      v.gain.gain.setTargetAtTime(p.gain * s.gain, t, smooth);
      v.filter.frequency.setTargetAtTime(p.freq, t, smooth);
      v.filter.Q.setTargetAtTime(p.q, t, smooth);
      v.pan.pan.setTargetAtTime(s.pan, t, smooth);
    });

    const bind = match.combat.bind;
    const c = match.combat.lastContact;
    const sp = bind.active && c ? scrapeParams({ slide: c.slide, pressure: 0.6, edge: c.edge }) : { gain: 0, freq: 3000, q: 2 };
    this.scrape.gain.gain.setTargetAtTime(sp.gain, t, 0.05);
    this.scrape.filter.frequency.setTargetAtTime(sp.freq, t, 0.05);
    this.scrape.filter.Q.setTargetAtTime(sp.q, t, 0.05);
    if (c) this.scrape.pan.pan.setTargetAtTime(this._where(c.point).pan, t, 0.05);

    const me = match.player;
    const b = breathParams(me.down ? 100 : me.vitals.stamina, this.time, me.vitals.broken);
    this.breath.gain.gain.setTargetAtTime(b.gain, t, 0.05);
    this.breath.filter.frequency.setTargetAtTime(b.freq, t, 0.1);
    this.breath.filter.Q.value = 0.9;
  }

  _load() {
    try {
      const data = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
      if (data && Number.isFinite(data.volume)) this.volume = Math.min(1, Math.max(0, data.volume));
      if (data && typeof data.muted === 'boolean') this.muted = data.muted;
    } catch {
      // No storage (Node, private mode): defaults.
    }
  }

  _save() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ volume: this.volume, muted: this.muted }));
    } catch {
      // Storage unavailable: settings simply don't persist.
    }
  }
}
