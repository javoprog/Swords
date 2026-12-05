import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIntent } from '../src/core/intent.js';
import { Match } from '../src/game/Match.js';
import { Action } from '../src/warrior/CombatController.js';
import { ATTACKS, DIFFICULTY, DIFFICULTY_ORDER, SparringAI } from '../src/warrior/SparringAI.js';
import { duel } from './helpers.js';

const DT = 1 / 120;
const KEY_OF = new Map(Object.entries(ATTACKS).map(([k, v]) => [v, k]));

/** A player who winds up and just holds it there, aiming at the AI. */
function holdWindup() {
  const it = createIntent();
  it.crouch = 0.12;
  it.attack = true;
  return () => it;
}

/** Seconds until the AI starts its first attack (Infinity if it never does). */
function firstAttack(m, sampler, limit = 10) {
  for (let i = 0; i < limit / DT; i++) {
    m.tick(DT, sampler);
    m.events.length = 0;
    if (m.partner.controller.swingId > 0) return m.time;
  }
  return Infinity;
}

test('difficulty tiers escalate: faster reads, surer parries, less patience, more attackers', () => {
  assert.deepEqual(DIFFICULTY_ORDER, ['normal', 'hard', 'nightmare']);
  for (let i = 1; i < DIFFICULTY_ORDER.length; i++) {
    const a = DIFFICULTY[DIFFICULTY_ORDER[i - 1]];
    const b = DIFFICULTY[DIFFICULTY_ORDER[i]];
    assert.ok(b.reaction[1] < a.reaction[1], `${b.id} reacts faster`);
    assert.ok(b.parry > a.parry, `${b.id} parries more surely`);
    assert.ok(b.punishAfter[1] < a.punishAfter[1], `${b.id} waits less`);
    assert.ok(b.attackGap[1] < a.attackGap[1], `${b.id} attacks more often`);
    assert.ok(b.tokens > a.tokens, `${b.id} lets more of the pack attack at once`);
  }
  assert.equal(DIFFICULTY.nightmare.label, 'Nightmare');
});

test('stalemate breaker: a held windup aimed at the AI is punished, not stared at forever', () => {
  const limits = { normal: 3.6, hard: 2.9, nightmare: 2.4 };
  const means = {};
  for (const difficulty of DIFFICULTY_ORDER) {
    const times = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const m = duel({ seed, difficulty, autoRestart: false });
      const t = firstAttack(m, holdWindup());
      assert.ok(t < limits[difficulty], `${difficulty} seed ${seed}: attacked after ${t.toFixed(2)} s`);
      assert.equal(m.player.controller.action, Action.CHAMBER, 'the windup was still being held');
      times.push(t);
    }
    means[difficulty] = times.reduce((s, t) => s + t, 0) / times.length;
  }
  assert.ok(means.nightmare < means.hard && means.hard < means.normal, `faster with each tier ${JSON.stringify(means)}`);
});

test('the punishes are varied: fast thrusts, low cuts under high hands, the opposite high line', () => {
  const kinds = new Set();
  let feints = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const m = duel({ seed, difficulty: 'hard', autoRestart: false });
    const it = createIntent();
    it.crouch = 0.12;
    let seen = null;
    for (let i = 0; i < 12 / DT && !m.player.down; i++) {
      it.attack = i % 600 < 560; // hold, release now and then, wind again
      it.guardDelta.set(Math.sin(i * 0.01) * 0.004, 0);
      m.tick(DT, () => it);
      m.events.length = 0;
      const s = m.ai.script;
      if (s && s.punish && s !== seen) {
        kinds.add(KEY_OF.get(s.atk));
        if (s.feint) feints++;
      }
      seen = s;
    }
  }
  assert.ok(kinds.has('snapThrust') || kinds.has('lungeThrust'), 'thrusts into the opened centre');
  assert.ok(kinds.has('lowR') || kinds.has('lowL'), 'low cuts under raised hands');
  assert.ok(kinds.has('highR') || kinds.has('highL'), 'the line the windup left open');
  assert.ok(kinds.size >= 4, `${kinds.size} different punishes: ${[...kinds]}`);
  assert.ok(feints >= 1, 'some come as a feint into the opposite line');
});

test('passive waiting in measure is broken too — the AI never just holds defence', () => {
  for (const difficulty of DIFFICULTY_ORDER) {
    for (const seed of [1, 2, 3]) {
      const m = duel({ seed, difficulty, autoRestart: false });
      const it = createIntent();
      it.crouch = 0.12;
      const t = firstAttack(m, () => it);
      assert.ok(t < 4, `${difficulty} seed ${seed}: attacked an idle guard after ${t.toFixed(2)} s`);
    }
  }
});

test('a bind that goes nowhere is pushed: the AI drives in with the point or winds out', () => {
  const self = duel({ seed: 1 });
  const ai = new SparringAI(5, 'nightmare');
  ai.setMode('full');
  const bind = { active: true, control: null, ticks: 60 };
  const seen = new Set();
  for (let k = 0; k < 12; k++) {
    bind.control = k % 2 ? self.partner : null;
    ai._punish(self.partner, self.player, 1.4, { allies: [], slot: null, mayAttack: true, bind });
    assert.equal(ai.status, 'pushing the bind');
    assert.ok(ai.script.punish);
    seen.add(KEY_OF.get(ai.script.atk));
    if (bind.control === self.partner) assert.equal(KEY_OF.get(ai.script.atk), 'snapThrust', 'holding the centre: thrust in');
    ai._endScript();
  }
  assert.ok(seen.size >= 2, `bind pushes vary (${[...seen]})`);
});

test('the pack: attack tokens cap simultaneous attackers by tier; flank slots surround; nobody stacks', () => {
  for (const difficulty of DIFFICULTY_ORDER) {
    const m = new Match({ seed: 5, difficulty, autoRestart: false });
    const it = createIntent();
    it.crouch = 0.12;
    const tokens = DIFFICULTY[difficulty].tokens;
    let most = 0;
    let closest = Infinity;
    let widest = 0;
    for (let i = 0; i < 8 / DT && !m.player.down; i++) {
      m.tick(DT, () => it);
      m.events.length = 0;
      let attacking = 0;
      for (let k = 1; k < m.fighters.length; k++) if (m.ais[k].attacking) attacking++;
      most = Math.max(most, attacking);
      const standing = m.enemies.filter((e) => !e.down);
      for (let a = 0; a < standing.length; a++) {
        for (let b = a + 1; b < standing.length; b++) closest = Math.min(closest, standing[a].distanceTo(standing[b]));
      }
      // The arc they cover around the player (360° minus the widest empty gap).
      const p = m.player.curr.rootPos;
      const bearings = standing.map((e) => Math.atan2(e.curr.rootPos.x - p.x, e.curr.rootPos.z - p.z)).sort((x, y) => x - y);
      let gap = 0;
      for (let k = 0; k < bearings.length; k++) {
        const next = k + 1 < bearings.length ? bearings[k + 1] : bearings[0] + 2 * Math.PI;
        gap = Math.max(gap, next - bearings[k]);
      }
      widest = Math.max(widest, 2 * Math.PI - gap);
    }
    assert.ok(most >= 1 && most <= tokens, `${difficulty}: at most ${tokens} attacking at once (saw ${most})`);
    assert.ok(closest > 0.9, `${difficulty}: enemies keep apart (closest ${closest.toFixed(2)} m)`);
    assert.ok(widest > Math.PI * 0.9, `${difficulty}: they spread around the player (${((widest * 180) / Math.PI).toFixed(0)}°)`);
  }
});
