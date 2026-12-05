import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createIntent } from '../src/core/intent.js';
import { CONTROL, KO_PAUSE, Match, PHASE } from '../src/game/Match.js';
import { Action } from '../src/warrior/CombatController.js';

const DT = 1 / 120;

function runFor(m, seconds, sampler, partnerSampler) {
  const seen = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    m.tick(DT, sampler, partnerSampler);
    for (const e of m.events) seen.push(e);
    m.events.length = 0;
  }
  return seen;
}

function knockOut(w) {
  const box = w.hitboxes.boxes[0];
  const head = new Vector3().addVectors(box.currA, box.currB).multiplyScalar(0.5);
  w.receiveHit({ point: head, direction: new Vector3(1, 0, 0), speed: 20, damage: 120, zone: 'head', lethal: true });
}

/** Holds the attack button and walks forward: what a player mashing during a countdown does. */
function eager() {
  const it = createIntent();
  it.crouch = 0.12;
  it.attack = true;
  it.move.set(0, 1);
  let calls = 0;
  const sample = () => {
    calls++;
    return it;
  };
  sample.calls = () => calls;
  return sample;
}

test('READY counts down with inputs locked (but drained), then the bell starts the FIGHT', () => {
  const m = new Match({ seed: 5, mode: 'full', countdown: 1.5 });
  assert.equal(m.phase, PHASE.READY);
  assert.ok(m.locked);
  assert.deepEqual(m.events.map((e) => e.type), ['ready']);
  m.events.length = 0;

  const player = eager();
  const start = m.player.curr.rootPos.clone();
  const events = runFor(m, 1.4, player);
  assert.equal(m.phase, PHASE.READY);
  assert.ok(player.calls() > 150, 'the input source is still drained every tick');
  assert.equal(m.player.controller.action, Action.GUARD, 'no windup during the countdown');
  assert.equal(m.partner.controller.action, Action.GUARD, 'the AI waits too');
  assert.ok(m.player.curr.rootPos.distanceTo(start) < 0.02, 'nobody walks during the countdown');
  assert.ok(!events.some((e) => e.type === 'fight'));

  const after = runFor(m, 0.2, player);
  assert.equal(m.phase, PHASE.FIGHT);
  assert.equal(after.filter((e) => e.type === 'fight').length, 1);
  runFor(m, 0.4, player);
  assert.equal(m.player.controller.action, Action.CHAMBER, 'inputs act as soon as the round starts');
});

test('rounds: KO → ROUND_OVER → next round, first to N takes the MATCH, R rematches instantly', () => {
  const m = new Match({ seed: 2, mode: 'passive', countdown: 1, roundsToWin: 2 });
  runFor(m, 1.2);
  assert.equal(m.phase, PHASE.FIGHT);

  knockOut(m.partner);
  let events = runFor(m, DT);
  assert.equal(m.phase, PHASE.ROUND_OVER);
  assert.deepEqual(m.score, [1, 0]);
  const ko = events.find((e) => e.type === 'ko');
  assert.equal(ko.winner, m.player);
  assert.equal(ko.decisive, false);

  events = runFor(m, KO_PAUSE + 0.1);
  assert.equal(m.phase, PHASE.READY);
  assert.equal(m.roundNumber, 2);
  assert.ok(!m.partner.down && m.partner.vitals.health === 100, 'both back on their marks, fresh');
  assert.deepEqual(events.map((e) => e.type).filter((t) => t !== 'thud' && t !== 'step'), ['round', 'ready']);
  runFor(m, 1.1);
  assert.equal(m.phase, PHASE.FIGHT);

  knockOut(m.partner);
  events = runFor(m, DT);
  assert.equal(events.find((e) => e.type === 'ko').decisive, true);
  assert.deepEqual(m.score, [2, 0]);
  events = runFor(m, KO_PAUSE + 0.1);
  assert.equal(m.phase, PHASE.MATCH_OVER);
  const over = events.find((e) => e.type === 'match');
  assert.equal(over.winner, m.player);
  assert.deepEqual(over.score, [2, 0]);

  // The match stays over (inputs locked) until a rematch.
  const player = eager();
  runFor(m, 4, player);
  assert.equal(m.phase, PHASE.MATCH_OVER);
  assert.ok(m.partner.down, 'the loser stays down');
  assert.equal(m.player.controller.action, Action.GUARD);

  m.rematch();
  assert.equal(m.roundNumber, 1);
  assert.deepEqual(m.score, [0, 0]);
  assert.equal(m.matchWinner, null);
  assert.equal(m.phase, PHASE.READY);
  assert.ok(m.warriors.every((w) => !w.down && w.vitals.health === 100));
});

test('a double knockout scores nobody', () => {
  const m = new Match({ seed: 2, mode: 'passive' });
  runFor(m, 0.5);
  knockOut(m.player);
  knockOut(m.partner);
  const events = runFor(m, DT);
  assert.equal(m.phase, PHASE.ROUND_OVER);
  assert.deepEqual(m.score, [0, 0]);
  assert.equal(events.find((e) => e.type === 'ko').winner, null);
});

test('AI vs AI spectator: both sides fence on their own, soundly', () => {
  const m = new Match({ seed: 8, mode: 'full', control: [CONTROL.AI, CONTROL.AI] });
  const swings = [0, 0];
  const last = [0, 0];
  const events = [];
  for (let i = 0; i < 40 / DT; i++) {
    m.tick(DT);
    events.push(...m.events);
    m.events.length = 0;
    m.warriors.forEach((w, k) => {
      const id = w.controller.swingId;
      if (id > last[k]) swings[k]++;
      last[k] = id; // resets to 0 each round
      if (!w.down) assert.ok(Number.isFinite(w.body.position.x + w.body.position.y + w.body.position.z));
    });
  }
  assert.ok(swings[0] >= 3 && swings[1] >= 3, `both sides attack (${swings})`);
  const exchanges = events.filter((e) => e.type === 'clash' || e.type === 'hit');
  for (const w of m.warriors) assert.ok(exchanges.some((e) => e.attacker === w), `${w.name} pressed an attack home`);
});

test('local 2P: the second input source drives the partner; control can be handed back to the AI', () => {
  const m = new Match({ seed: 8, mode: 'full', control: [CONTROL.HUMAN, CONTROL.HUMAN] });
  const idle = createIntent();
  idle.crouch = 0.12;
  const advance = createIntent();
  advance.crouch = 0.12;
  advance.move.set(0, 1);
  const before = m.partner.distanceTo(m.player);
  runFor(m, 0.8, () => idle, () => advance);
  assert.ok(m.partner.distanceTo(m.player) < before - 0.5, 'the partner walks in on the second pad');
  assert.equal(m.partner.controller.swingId, 0, 'no AI attacks while a human holds the partner');

  m.setControl(1, CONTROL.AI);
  runFor(m, 12, () => idle);
  assert.ok(m.partner.controller.swingId > 0, 'the AI takes over and attacks');
});
