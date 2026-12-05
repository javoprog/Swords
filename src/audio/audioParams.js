/**
 * Synthesis parameters for every combat sound, as pure functions of what happened in the
 * simulation. CombatAudio turns these into Web Audio nodes; keeping the mapping here means
 * it can be tested without an AudioContext, and every output is finite and bounded no
 * matter what the physics hands in (NaN, Infinity, negative speeds…).
 */

export const AUDIO_LIMITS = Object.freeze({
  maxGain: 1,
  minFreq: 30,
  maxFreq: 12000,
  maxDecay: 2.5,
  minDecay: 0.005,
});

const num = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, num(v, lo)));
const clamp01 = (v) => clamp(v, 0, 1);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
const freq = (f) => clamp(f, AUDIO_LIMITS.minFreq, AUDIO_LIMITS.maxFreq);
const gain = (g) => clamp(g, 0, AUDIO_LIMITS.maxGain);
const decay = (d) => clamp(d, AUDIO_LIMITS.minDecay, AUDIO_LIMITS.maxDecay);

/** Inharmonic partial ratios of a struck bar — what makes steel ring rather than beep. */
const BLADE_PARTIALS = [1, 2.32, 4.25, 6.63, 9.38];

/**
 * Steel on steel. Louder with impact speed; edge meeting edge rings brighter and longer
 * than flat meeting flat; a blade struck out toward its tip rings lower; a parry taken on
 * the strong (high leverage) rings clean, one taken on the weak buzzes short.
 *
 * { speed m/s, edgeAlignment 0..1, leverage 0..1, contact 0 (forte) … 1 (foible) }
 */
export function clashParams({ speed = 0, edgeAlignment = 0.5, leverage = 0.5, contact = 0.5 } = {}) {
  const loud = smooth((num(speed) - 1.5) / 20);
  const edge = clamp01(edgeAlignment);
  const lev = clamp01(leverage);
  const base = freq(lerp(980, 560, clamp01(contact)) * (1 + 0.12 * edge));
  const ring = decay(lerp(0.28, 1.25, edge) * lerp(0.55, 1.0, lev) * lerp(0.7, 1.15, loud));
  return {
    gain: gain(0.06 + 0.8 * loud),
    partials: BLADE_PARTIALS.map((ratio, i) => ({
      freq: freq(base * ratio),
      gain: gain((1 / (i + 1)) * lerp(0.6, 1, edge)),
      decay: decay(ring / (1 + i * 0.55)),
    })),
    transient: {
      freq: freq(lerp(2600, 5200, edge)),
      q: clamp(lerp(0.7, 2.2, edge), 0.3, 12),
      gain: gain(0.35 + 0.55 * loud),
      decay: decay(lerp(0.03, 0.09, loud)),
    },
  };
}

/** Blades grinding in a bind: a filtered hiss that follows sliding speed and pressure. */
export function scrapeParams({ slide = 0, pressure = 0, edge = 0.5 } = {}) {
  const s = smooth(num(slide) / 2.5);
  const p = clamp01(num(pressure));
  return {
    gain: gain(0.32 * s * lerp(0.4, 1, p)),
    freq: freq(lerp(1800, 5200, clamp01(edge)) * lerp(0.85, 1.2, s)),
    q: clamp(lerp(1.2, 4, clamp01(edge)), 0.3, 12),
  };
}

/** A blade cutting the air: silent below windup speeds, a rising swish toward a full cut. */
export function whooshParams(tipSpeed = 0) {
  const v = Math.max(0, num(tipSpeed));
  const a = smooth((v - 5) / 17);
  return {
    gain: gain(0.5 * a * a),
    freq: freq(lerp(260, 2300, smooth(v / 26))),
    q: clamp(lerp(0.8, 2.4, a), 0.3, 12),
  };
}

const ZONE_ARMOUR = { head: 1, neck: 0.6, torso: 1, abdomen: 0.4, pelvis: 0.5, upperArm: 0.8, forearm: 0.9, thigh: 0.9, shin: 0.9 };

/**
 * A blow landing on a body: a low thud through the gambeson plus a clank where it meets
 * plate (helm, breastplate, cuisses ring; the belly mostly thumps). Thrusts thud more and
 * clank less than cuts.
 */
export function bodyHitParams({ damage = 0, zone = 'torso', kind = 'cut' } = {}) {
  const hard = smooth(num(damage) / 70);
  const plate = ZONE_ARMOUR[zone] ?? 0.6;
  const thrust = kind === 'thrust' ? 1 : 0;
  return {
    thud: {
      freq: freq(lerp(140, 58, hard)),
      gain: gain(0.25 + 0.7 * hard),
      decay: decay(lerp(0.12, 0.32, hard)),
      drop: clamp(0.45, 0.1, 0.9),
    },
    clank: {
      freq: freq(lerp(1250, 760, hard) * (zone === 'head' ? 1.25 : 1)),
      gain: gain(plate * lerp(0.15, 0.6, hard) * (1 - 0.6 * thrust)),
      decay: decay(lerp(0.12, 0.5, plate)),
    },
  };
}

/** Feet on packed sand: a short gritty crunch, heavier when stepping fast. */
export function footstepParams(speed = 0, variation = 0.5) {
  const v = smooth(num(speed) / 2.4);
  const r = clamp01(variation);
  return {
    gain: gain(0.05 + 0.16 * v),
    freq: freq(lerp(520, 980, r) * lerp(1, 0.8, v)),
    q: clamp(0.8 + r * 0.6, 0.3, 12),
    decay: decay(lerp(0.06, 0.12, v)),
  };
}

/** A body hitting the ground (ragdoll), or a fighter losing their footing. */
export function groundImpactParams(speed = 0) {
  const v = smooth(num(speed) / 5);
  return {
    freq: freq(lerp(85, 48, v)),
    gain: gain(0.2 + 0.7 * v),
    decay: decay(lerp(0.18, 0.45, v)),
    dust: gain(0.1 + 0.35 * v),
  };
}

/**
 * Laboured breathing when stamina runs low: faster and louder the more tired, silent
 * when fresh. Returns the breath rate (Hz) and the envelope level at `time`.
 */
export function breathParams(stamina = 100, time = 0, broken = false) {
  const fatigue = broken ? 1 : clamp01((45 - num(stamina, 100)) / 45);
  const rate = clamp(lerp(0.32, 0.95, fatigue), 0.1, 2);
  const phase = (num(time) * rate) % 1;
  // In-breath (0–0.4) quieter and brighter, out-breath (0.45–0.95) louder and darker.
  const inhale = phase < 0.4 ? Math.sin((phase / 0.4) * Math.PI) : 0;
  const exhale = phase > 0.45 && phase < 0.95 ? Math.sin(((phase - 0.45) / 0.5) * Math.PI) : 0;
  return {
    rate,
    gain: gain(fatigue * (0.1 * inhale + 0.17 * exhale)),
    freq: freq(inhale > exhale ? 1500 : 900),
  };
}

/** Stereo position and distance attenuation of a source relative to the listener. */
export function spatial(listener, right, source) {
  const dx = num(source.x) - num(listener.x);
  const dy = num(source.y) - num(listener.y);
  const dz = num(source.z) - num(listener.z);
  const d = Math.hypot(dx, dy, dz);
  const side = d > 1e-6 ? (dx * num(right.x) + dy * num(right.y) + dz * num(right.z)) / d : 0;
  return {
    pan: clamp(side * 0.85, -1, 1),
    gain: gain(1 / (1 + Math.max(0, d - 1.2) * 0.22)),
  };
}
