import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import {
  AUDIO_LIMITS,
  bodyHitParams,
  breathParams,
  clashParams,
  footstepParams,
  groundImpactParams,
  scrapeParams,
  spatial,
  whooshParams,
} from '../src/audio/audioParams.js';
import { CombatAudio } from '../src/audio/CombatAudio.js';

const NASTY = [0, -5, 1e-9, 3, 12, 25, 80, 1e9, NaN, Infinity, -Infinity, undefined];

/** Walk a parameter tree and check every number against the synthesis limits. */
function assertBounded(params, where) {
  const walk = (v, path) => {
    if (typeof v === 'number') {
      assert.ok(Number.isFinite(v), `${where}${path} is finite (${v})`);
      const key = path.split('.').pop();
      if (key === 'gain' || key === 'dust') assert.ok(v >= 0 && v <= AUDIO_LIMITS.maxGain, `${where}${path} gain ${v}`);
      if (key === 'freq') assert.ok(v >= AUDIO_LIMITS.minFreq && v <= AUDIO_LIMITS.maxFreq, `${where}${path} freq ${v}`);
      if (key === 'decay') assert.ok(v >= AUDIO_LIMITS.minDecay && v <= AUDIO_LIMITS.maxDecay, `${where}${path} decay ${v}`);
      if (key === 'q') assert.ok(v > 0 && v <= 12, `${where}${path} q ${v}`);
      if (key === 'pan') assert.ok(v >= -1 && v <= 1, `${where}${path} pan ${v}`);
      return;
    }
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(params, '');
}

test('audio parameters stay finite and inside the synthesis limits for any input', () => {
  for (const a of NASTY) {
    for (const b of [0, 0.5, 1, -3, 7, NaN]) {
      assertBounded(clashParams({ speed: a, edgeAlignment: b, leverage: b, contact: b }), `clash(${a},${b})`);
      assertBounded(scrapeParams({ slide: a, pressure: b, edge: b }), `scrape(${a},${b})`);
      assertBounded(bodyHitParams({ damage: a, zone: b > 0.5 ? 'head' : 'nowhere', kind: b > 0 ? 'thrust' : 'cut' }), `body(${a})`);
      assertBounded(footstepParams(a, b), `step(${a},${b})`);
      assertBounded(breathParams(a, b * 10, b > 0.5), `breath(${a},${b})`);
    }
    assertBounded(whooshParams(a), `whoosh(${a})`);
    assertBounded(groundImpactParams(a), `ground(${a})`);
  }
  assertBounded(clashParams(), 'clash()');
  assertBounded(scrapeParams(), 'scrape()');
  assertBounded(bodyHitParams(), 'body()');
});

test('loudness follows the physics: faster clashes, harder blows and faster blades are louder', () => {
  const speeds = [2, 6, 10, 16, 24];
  const clash = speeds.map((speed) => clashParams({ speed, edgeAlignment: 0.8, leverage: 0.6 }).gain);
  const whoosh = [4, 8, 12, 18, 26].map((v) => whooshParams(v).gain);
  const blow = [5, 15, 35, 60].map((damage) => bodyHitParams({ damage }).thud.gain);
  for (const series of [clash, whoosh, blow]) {
    for (let i = 1; i < series.length; i++) assert.ok(series[i] >= series[i - 1], `monotonic: ${series.join(', ')}`);
  }
  assert.equal(whooshParams(2).gain, 0, 'a blade at rest is silent');
  assert.ok(whooshParams(24).gain > 0.3, 'a full cut is clearly audible');
  assert.equal(scrapeParams({ slide: 0, pressure: 1 }).gain, 0, 'blades pressed but not sliding do not scrape');

  // Edge on edge rings brighter and longer than flat on flat; the strong rings longer than the weak.
  const edge = clashParams({ speed: 12, edgeAlignment: 1, leverage: 0.5 });
  const flat = clashParams({ speed: 12, edgeAlignment: 0, leverage: 0.5 });
  assert.ok(edge.partials[0].decay > flat.partials[0].decay);
  assert.ok(edge.transient.freq > flat.transient.freq);
  const strong = clashParams({ speed: 12, edgeAlignment: 0.6, leverage: 0.9 });
  const weak = clashParams({ speed: 12, edgeAlignment: 0.6, leverage: 0.1 });
  assert.ok(strong.partials[0].decay > weak.partials[0].decay);

  // Partials ring inharmonically (steel), each higher one dying faster.
  const p = edge.partials;
  for (let i = 1; i < p.length; i++) {
    assert.ok(p[i].freq > p[i - 1].freq && p[i].decay < p[i - 1].decay);
    assert.notEqual(Math.round(p[i].freq / p[0].freq), p[i].freq / p[0].freq);
  }
});

test('breathing is silent when fresh, fast and loud when spent', () => {
  let freshPeak = 0;
  let tiredPeak = 0;
  for (let t = 0; t < 6; t += 0.01) {
    freshPeak = Math.max(freshPeak, breathParams(100, t).gain);
    tiredPeak = Math.max(tiredPeak, breathParams(5, t).gain);
  }
  assert.equal(freshPeak, 0);
  assert.ok(tiredPeak > 0.1);
  assert.ok(breathParams(5, 0).rate > breathParams(40, 0).rate);
  assert.ok(breathParams(100, 0, true).rate > 0.8, 'a broken posture gasps regardless of the stamina number');
});

test('spatialisation pans by side and attenuates with distance', () => {
  const ear = new Vector3(0, 1.7, 0);
  const right = new Vector3(1, 0, 0);
  const l = spatial(ear, right, new Vector3(-2, 1.7, 0));
  const r = spatial(ear, right, new Vector3(2, 1.7, 0));
  const c = spatial(ear, right, new Vector3(0, 1.7, -2));
  assert.ok(l.pan < -0.5 && r.pan > 0.5 && Math.abs(c.pan) < 1e-9);
  assert.ok(spatial(ear, right, new Vector3(0, 1.7, -30)).gain < c.gain);
  assert.equal(spatial(ear, right, ear).pan, 0, 'a source at the ear does not divide by zero');
  assertBounded(spatial(ear, right, new Vector3(NaN, Infinity, 3)), 'spatial(NaN)');
});

test('CombatAudio is a silent no-op without Web Audio (Node, old browsers)', () => {
  const audio = new CombatAudio();
  assert.equal(audio.available, false);
  assert.doesNotThrow(() => {
    audio.unlock();
    audio.setVolume(2);
    audio.toggleMute();
    audio.onEvent({ type: 'clash', speed: 20, point: new Vector3() });
    audio.update(1 / 60, null);
  });
  assert.equal(audio.running, false);
  assert.equal(audio.volume, 1, 'volume is clamped');
  assert.equal(audio.muted, true);
});
