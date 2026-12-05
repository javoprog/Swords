import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { CONTROL, Match, OUTCOME, PHASE } from '../src/game/Match.js';
import { duel } from './helpers.js';
import {
  INPUT_FRAME_BYTES,
  SNAPSHOT_VERSION,
  applySnapshot,
  createSnapshot,
  decodeInputFrame,
  encodeInputFrame,
  quantizeIntent,
} from '../src/net/serialization.js';

const DT = 1 / 120;

/** A deterministic human-ish fencer: a function of the tick only, so any replay is exact. */
function scriptedIntent(tick, out = createIntent()) {
  resetIntentEdges(out);
  const t = tick * DT;
  const cycle = t % 1.6;
  out.move.set(Math.sin(t * 0.7) * 0.4, cycle < 0.5 ? 0.7 : cycle < 1.0 ? 0 : -0.3);
  out.lean.set(Math.sin(t * 1.3) * 0.3, Math.cos(t * 0.9) * 0.2);
  out.crouch = 0.12 + 0.2 * Math.max(0, Math.sin(t * 0.5));
  out.guardDelta.set(Math.sin(t * 3.1) * 0.012, Math.cos(t * 2.3) * 0.01);
  out.extendDelta = Math.sin(t * 0.8) * 0.002;
  out.attack = cycle > 0.55 && cycle < 0.95;
  out.thrust = tick % 557 === 0;
  out.thrustHeld = tick % 557 < 40;
  out.feint = tick % 911 === 0;
  out.bodyMode = false;
  out.guardAbsActive = false;
  return out;
}

const fingerprint = (m) => JSON.stringify(createSnapshot(m));

function run(m, ticks, startTick = m.tickCount) {
  const it = createIntent();
  for (let i = 0; i < ticks; i++) {
    const tick = startTick + i;
    m.tick(DT, () => quantizeIntent(scriptedIntent(tick), it));
    m.events.length = 0;
  }
}

// ---- Input frames ------------------------------------------------------------------------

test('input frames: 27 bytes, flags exact, axes quantised within one step', () => {
  const it = createIntent();
  it.move.set(0.7071, -0.31);
  it.lean.set(-0.2, 0.95);
  it.guardAbs.set(0.123456, -0.654321);
  it.crouch = 0.4321;
  it.guardDelta.set(0.0123, -0.0456);
  it.extendDelta = -0.0011;
  for (let flags = 0; flags < 64; flags++) {
    it.attack = !!(flags & 1);
    it.feint = !!(flags & 2);
    it.thrust = !!(flags & 4);
    it.thrustHeld = !!(flags & 8);
    it.guardAbsActive = !!(flags & 16);
    it.bodyMode = !!(flags & 32);
    const bytes = encodeInputFrame(it, 123456 + flags);
    assert.equal(bytes.byteLength, INPUT_FRAME_BYTES);
    const { tick, intent } = decodeInputFrame(bytes);
    assert.equal(tick, 123456 + flags);
    for (const k of ['attack', 'feint', 'thrust', 'thrustHeld', 'guardAbsActive', 'bodyMode']) assert.equal(intent[k], it[k], k);
    for (const k of ['move', 'lean', 'guardAbs']) {
      assert.ok(Math.abs(intent[k].x - it[k].x) <= 0.5 / 32767 + 1e-12, k);
      assert.ok(Math.abs(intent[k].y - it[k].y) <= 0.5 / 32767 + 1e-12, k);
    }
    assert.ok(Math.abs(intent.crouch - it.crouch) <= 0.5 / 65535 + 1e-12);
    assert.ok(Math.abs(intent.guardDelta.x - it.guardDelta.x) <= 0.5 / 8192 + 1e-12);
    assert.ok(Math.abs(intent.extendDelta - it.extendDelta) <= 0.5 / 8192 + 1e-12);
  }
});

test('input frames: quantisation is idempotent, garbage is clamped, short frames rejected', () => {
  for (let tick = 0; tick < 3000; tick += 37) {
    const once = quantizeIntent(scriptedIntent(tick));
    const twice = quantizeIntent(once);
    assert.deepEqual(encodeInputFrame(twice, tick), encodeInputFrame(once, tick));
    assert.deepEqual(JSON.stringify(twice), JSON.stringify(once));
  }
  const bad = createIntent();
  bad.move.set(NaN, 7);
  bad.lean.set(-Infinity, 0.5);
  bad.crouch = 3;
  bad.guardDelta.set(1e9, -1e9);
  bad.extendDelta = NaN;
  const { intent } = decodeInputFrame(encodeInputFrame(bad, 2 ** 32 + 5));
  for (const v of [intent.move.x, intent.move.y, intent.lean.x, intent.lean.y, intent.crouch, intent.guardDelta.x, intent.extendDelta]) {
    assert.ok(Number.isFinite(v));
  }
  assert.equal(intent.move.x, 0);
  assert.equal(intent.move.y, 1);
  assert.equal(intent.crouch, 1);
  assert.ok(intent.guardDelta.x > 3.9 && intent.guardDelta.y < -3.9);
  assert.equal(decodeInputFrame(encodeInputFrame(bad, 2 ** 32 + 5)).tick, 5, 'tick wraps as u32');
  assert.throws(() => decodeInputFrame(new Uint8Array(10)), RangeError);
});

test('lockstep: two peers fed the same frame bytes simulate identical matches', () => {
  // Peer A samples its fencer and sends frames; peer B only ever sees the bytes.
  const a = duel({ seed: 21, mode: 'full' });
  const b = duel({ seed: 21, mode: 'full' });
  const wire = [];
  const ia = createIntent();
  const ib = createIntent();
  for (let i = 0; i < 8 / DT; i++) {
    const frame = encodeInputFrame(scriptedIntent(i), i);
    wire.push(frame);
    a.tick(DT, () => decodeInputFrame(frame, ia).intent);
    a.events.length = 0;
  }
  for (const frame of wire) {
    b.tick(DT, () => decodeInputFrame(frame, ib).intent);
    b.events.length = 0;
  }
  assert.equal(fingerprint(a), fingerprint(b));
});

// ---- Snapshots ---------------------------------------------------------------------------

test('snapshots are plain JSON and restore into a fresh match that continues bit-identically', () => {
  const original = duel({ seed: 7, mode: 'full' });
  run(original, 6.5 / DT);
  const snap = createSnapshot(original);
  assert.equal(snap.version, SNAPSHOT_VERSION);
  const json = JSON.stringify(snap);
  assert.ok(json.length < 400_000, `compact enough to send (${(json.length / 1024).toFixed(0)} KB)`);
  assert.deepEqual(JSON.parse(json), snap, 'survives a JSON round trip');

  // A different seed, mode and history: the snapshot overrides all of it.
  const copy = duel({ seed: 99, mode: 'passive' });
  run(copy, 1.1 / DT, 0);
  applySnapshot(copy, JSON.parse(json));
  assert.equal(fingerprint(copy), json, 'restored state reads back identically');
  assert.equal(copy.ai.mode, 'full');

  run(original, 7 / DT);
  run(copy, 7 / DT);
  assert.equal(fingerprint(copy), fingerprint(original), 'seven more seconds of sparring, bit-identical');
});

test('rollback: rewinding a match to a snapshot and replaying the same inputs reproduces it', () => {
  const m = duel({ seed: 3, mode: 'full', control: [CONTROL.AI, CONTROL.AI] });
  for (let i = 0; i < 9 / DT; i++) m.tick(DT);
  const snap = createSnapshot(m);
  for (let i = 0; i < 4 / DT; i++) m.tick(DT);
  const first = fingerprint(m);
  applySnapshot(m, snap);
  for (let i = 0; i < 4 / DT; i++) m.tick(DT);
  assert.equal(fingerprint(m), first);
});

test('snapshots capture ragdolls, the encounter flow and the RNG mid-knockout', () => {
  const m = duel({ seed: 11, mode: 'full' });
  run(m, 2 / DT);
  const victim = m.partner;
  const head = new Vector3().addVectors(victim.hitboxes.boxes[0].currA, victim.hitboxes.boxes[0].currB).multiplyScalar(0.5);
  victim.receiveHit({ point: head, direction: new Vector3(1, 0, -0.3).normalize(), speed: 18, damage: 120, zone: 'head', lethal: true });
  run(m, 0.6 / DT);
  assert.equal(m.phase, PHASE.OVER);
  assert.ok(victim.down);
  const snap = JSON.parse(JSON.stringify(createSnapshot(m)));

  const copy = duel({ seed: 1, mode: 'passive' });
  applySnapshot(copy, snap);
  assert.ok(copy.partner.down && copy.phase === PHASE.OVER && copy.outcome === OUTCOME.VICTORY);
  // Through the fall, the restart and into the next fight.
  run(m, 5 / DT);
  run(copy, 5 / DT);
  assert.equal(fingerprint(copy), fingerprint(m));
  assert.equal(m.encounter, 2);
  assert.equal(m.phase, PHASE.FIGHT);
});

test('applying a snapshot from another version or shape fails loudly', () => {
  const m = duel();
  const snap = createSnapshot(m);
  assert.throws(() => applySnapshot(m, { ...snap, version: 999 }), /version/);
  assert.throws(() => applySnapshot(m, { ...snap, fighters: [snap.fighters[0]] }), /fighter count/);
});

test('input frames carry the step 5 controls: run, soft focus and turning', () => {
  const it = createIntent();
  for (const [sprint, focus, turn] of [
    [true, false, 0.0123],
    [false, true, -0.25],
    [true, true, 0],
    [false, false, 3.9],
  ]) {
    it.sprint = sprint;
    it.focus = focus;
    it.turn = turn;
    const { intent } = decodeInputFrame(encodeInputFrame(it, 7));
    assert.equal(intent.sprint, sprint);
    assert.equal(intent.focus, focus);
    assert.ok(Math.abs(intent.turn - turn) <= 0.5 / 8192 + 1e-12, `turn ${turn}`);
  }
});

test('1v5 on the hills: a snapshot mid-melee continues bit-identically (lockstep-ready)', () => {
  const play = (m, ticks) => {
    const it = createIntent();
    for (let i = 0; i < ticks; i++) {
      const tick = m.tickCount;
      const q = quantizeIntent(scriptedIntent(tick), it);
      q.sprint = tick % 900 < 200;
      q.turn = Math.sin(tick * 0.01) * 0.01;
      q.focus = tick % 700 === 0;
      m.tick(DT, () => q);
      m.events.length = 0;
    }
  };
  const original = new Match({ seed: 31 });
  assert.equal(original.fighters.length, 6);
  play(original, 6 / DT);
  const snap = JSON.parse(JSON.stringify(createSnapshot(original)));
  const copy = new Match({ seed: 2, difficulty: 'normal' });
  applySnapshot(copy, snap);
  assert.equal(copy.difficulty, original.difficulty);
  play(original, 6 / DT);
  play(copy, 6 / DT);
  assert.equal(fingerprint(copy), fingerprint(original));
  assert.throws(() => applySnapshot(new Match({ enemies: 3 }), snap), /fighter count/);
});
