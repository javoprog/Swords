import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createIntent } from '../src/core/intent.js';
import {
  CONTROL,
  DEFAULT_DIFFICULTY,
  DEFAULT_ENEMIES,
  Match,
  OUTCOME,
  PHASE,
  RESTART_DELAY,
  spawnPoint,
} from '../src/game/Match.js';
import { DIFFICULTY } from '../src/warrior/SparringAI.js';
import { WORLD_TERRAIN, getTerrainHeight } from '../src/world/terrain.js';

const DT = 1 / 120;

function runFor(m, seconds, sampler) {
  const seen = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    m.tick(DT, sampler);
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

const idle = () => {
  const it = createIntent();
  it.crouch = 0.12;
  return () => it;
};

test('the game starts straight into a 1v5 on the open battlefield — no rounds, no score', () => {
  const m = new Match();
  assert.equal(DEFAULT_ENEMIES, 5);
  assert.equal(m.enemyCount, 5);
  assert.equal(m.fighters.length, 6);
  assert.equal(m.terrain, WORLD_TERRAIN);
  assert.equal(m.difficulty, DEFAULT_DIFFICULTY);
  assert.equal(m.phase, PHASE.FIGHT, 'the fight is on from the first tick');
  assert.deepEqual(
    m.events.filter((e) => e.type === 'fight').map((e) => e.enemies),
    [5],
  );
  for (const gone of ['score', 'roundNumber', 'roundsToWin', 'countdown']) assert.equal(m[gone], undefined, gone);

  // Everyone stands on the ground, spread out around the player, facing in.
  const p = m.player.curr.rootPos;
  for (const w of m.fighters) {
    const r = w.curr.rootPos;
    assert.ok(Math.abs(r.y - getTerrainHeight(r.x, r.z)) < 1e-9, `${w.name} on the ground`);
  }
  const bearings = [];
  for (const e of m.enemies) {
    const r = e.curr.rootPos;
    const d = Math.hypot(r.x - p.x, r.z - p.z);
    assert.ok(d > 3 && d < 9, `${e.name} starts ${d.toFixed(1)} m away`);
    bearings.push(Math.atan2(r.x - p.x, r.z - p.z));
    const facing = new Vector3(-Math.sin(e.curr.yaw), 0, -Math.cos(e.curr.yaw));
    const toPlayer = new Vector3(p.x - r.x, 0, p.z - r.z).normalize();
    assert.ok(facing.dot(toPlayer) > 0.7, `${e.name} faces the player`);
  }
  for (let i = 0; i < m.enemies.length; i++) {
    for (let j = i + 1; j < m.enemies.length; j++) {
      assert.ok(m.enemies[i].distanceTo(m.enemies[j]) > 1.5, 'enemies start apart');
    }
  }
  bearings.sort((a, b) => a - b);
  assert.ok(bearings[bearings.length - 1] - bearings[0] > Math.PI / 2, 'they come at you from a wide arc');
  // Spawn points are deterministic.
  const a = new Vector3();
  const b = new Vector3();
  assert.equal(spawnPoint(3, 5, a), spawnPoint(3, 5, b));
  assert.ok(a.equals(b));
});

test('defeat: when the player falls the encounter ends, then restarts 1v5 after a brief moment', () => {
  const m = new Match({ seed: 4 });
  runFor(m, 1, idle());
  knockOut(m.player);
  const events = runFor(m, DT, idle());
  assert.equal(m.phase, PHASE.OVER);
  assert.equal(m.outcome, OUTCOME.DEFEAT);
  const over = events.find((e) => e.type === 'over');
  assert.ok(over && over.outcome === OUTCOME.DEFEAT && over.encounter === 1);

  runFor(m, RESTART_DELAY - 0.3, idle());
  assert.equal(m.phase, PHASE.OVER, 'a brief moment to see what happened');
  const restart = runFor(m, 0.5, idle());
  assert.equal(m.phase, PHASE.FIGHT);
  assert.equal(m.encounter, 2);
  assert.ok(restart.some((e) => e.type === 'fight' && e.encounter === 2 && e.enemies === 5));
  assert.equal(m.fighters.length, 6);
  for (const w of m.fighters) {
    assert.ok(!w.down, `${w.name} back on their feet`);
    assert.equal(w.vitals.health, 100);
  }
});

test('victory: felling all five wins, then the 1v5 starts over', () => {
  const m = new Match({ seed: 9 });
  runFor(m, 0.5, idle());
  for (const e of m.enemies) {
    knockOut(e);
    runFor(m, 0.25, idle());
    if (e !== m.enemies[m.enemies.length - 1]) assert.equal(m.phase, PHASE.FIGHT, 'the fight goes on while any enemy stands');
  }
  assert.equal(m.enemiesLeft, 0);
  assert.equal(m.phase, PHASE.OVER);
  assert.equal(m.outcome, OUTCOME.VICTORY);
  const events = runFor(m, RESTART_DELAY + 0.1, idle());
  assert.equal(m.phase, PHASE.FIGHT);
  assert.equal(m.enemiesLeft, 5);
  assert.ok(events.some((e) => e.type === 'fight'));
});

test('R restarts the encounter immediately, mid-fight or after it', () => {
  const m = new Match({ seed: 2 });
  runFor(m, 2, idle());
  m.player.vitals.health = 40;
  knockOut(m.enemies[0]);
  runFor(m, 0.1, idle());
  m.restart();
  assert.equal(m.phase, PHASE.FIGHT);
  assert.equal(m.encounter, 2);
  assert.equal(m.enemiesLeft, 5);
  assert.equal(m.player.vitals.health, 100);
  assert.ok(m.events.some((e) => e.type === 'fight' && e.encounter === 2));

  // And with auto restart off, the field stays decided until R.
  const manual = new Match({ seed: 2, autoRestart: false });
  knockOut(manual.player);
  runFor(manual, RESTART_DELAY * 2, idle());
  assert.equal(manual.phase, PHASE.OVER);
  manual.restart();
  assert.equal(manual.phase, PHASE.FIGHT);
});

test('the pack really fights: a player who only stands in guard is beaten quickly', () => {
  for (const difficulty of ['normal', 'hard', 'nightmare']) {
    const m = new Match({ seed: 3, difficulty, autoRestart: false });
    const events = runFor(m, 20, idle());
    const over = events.find((e) => e.type === 'over');
    assert.ok(over && over.outcome === OUTCOME.DEFEAT, `${difficulty}: the pack wins`);
    assert.ok(over.duration < 15, `${difficulty}: in ${over.duration.toFixed(1)} s`);
    const attackers = new Set(events.filter((e) => (e.type === 'hit' || e.type === 'clash' || e.type === 'miss') && e.attacker !== m.player).map((e) => e.attacker));
    assert.ok(attackers.size >= 2, `${difficulty}: ${attackers.size} different enemies pressed attacks`);
  }
});

test('enemy count and difficulty can be switched', () => {
  for (const n of [1, 2, 3, 5, 6]) {
    const m = new Match({ enemies: n });
    assert.equal(m.fighters.length, n + 1);
    assert.equal(m.pairs.length, ((n + 1) * n) / 2, 'one combat system per pair of fighters');
    // Steel always collides; only foes wound each other.
    for (const pair of m.pairs) {
      const [a, b] = pair.fighters;
      assert.equal(pair.bodyHits, (a === m.player) !== (b === m.player));
    }
  }
  const m = new Match({ difficulty: 'normal' });
  m.setDifficulty('nightmare');
  assert.equal(m.difficulty, 'nightmare');
  for (const ai of m.ais) assert.equal(ai.tier, DIFFICULTY.nightmare);
  m.setDifficulty('no such tier');
  assert.equal(m.difficulty, 'nightmare');
});

test('spectator: the player\'s sword handed to the AI fights the pack on its own, soundly', () => {
  const m = new Match({ seed: 8, control: [CONTROL.AI], autoRestart: false, enemies: 2 });
  assert.equal(m.player.autoFace, true);
  let last = 0;
  let swings = 0;
  for (let i = 0; i < 20 / DT && m.phase === PHASE.FIGHT; i++) {
    m.tick(DT);
    m.events.length = 0;
    const id = m.player.controller.swingId;
    if (id > last) swings++;
    last = id;
    for (const w of m.fighters) if (!w.down) assert.ok(Number.isFinite(w.body.position.x + w.body.position.y + w.body.position.z));
  }
  assert.ok(swings >= 2, `the player's AI attacks (${swings})`);
  m.setControl(0, CONTROL.HUMAN);
  assert.equal(m.player.autoFace, false, 'back in your hands: free movement, no lock');
});
