import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { OUTCOME, PHASE, RESTART_DELAY } from '../src/game/Match.js';
import { duel } from './helpers.js';
import { quatFromYX } from '../src/ik/TwoBoneIK.js';
import { Action } from '../src/warrior/CombatController.js';
import { SWORD, SWORD_POINTS } from '../src/warrior/Longsword.js';

const DT = 1 / 120;

function settle(m, seconds = 0.4) {
  for (let i = 0; i < seconds / DT; i++) m.tick(DT);
  m.events.length = 0;
}

/** Put a sword body on a straight, one-tick path between two poses at a given velocity. */
function sweepBody(body, from, to, quat, velocity) {
  body.prevPosition.copy(from);
  body.prevQuaternion.copy(quat);
  body.position.copy(to);
  body.quaternion.copy(quat);
  body.velocity.copy(velocity);
  body.angularVelocity.set(0, 0, 0);
}

/** Force an attacker into the active part of a fresh swing. */
function beginSwing(attacker) {
  const c = attacker.controller;
  c.action = Action.STRIKE;
  c.stateTime = 0.2;
  c.strike.u = 0.5;
  c.strike.charge = 0.5;
  c.swingId++;
}

function centre(box) {
  return new Vector3().addVectors(box.currA, box.currB).multiplyScalar(0.5);
}

/**
 * A horizontal blade swept sideways through `target` at `speed`, its middle crossing the
 * target point. edgeFirst = true leads with the true edge (a cut), false with the flat.
 */
function sweepThrough(body, target, speed, edgeFirst = true) {
  const axis = new Vector3(0, 0, 1); // blade lies along z (toward the victim)
  const motion = new Vector3(1, 0, 0); // and sweeps along +x
  const quat = quatFromYX(axis, edgeFirst ? motion : new Vector3(0, 1, 0), new Quaternion());
  const mid = (SWORD.bladeStart + SWORD.tipY) / 2;
  const travel = speed * DT;
  const from = target.clone().addScaledVector(axis, -mid).addScaledVector(motion, -travel * 0.6);
  const to = from.clone().addScaledVector(motion, travel);
  sweepBody(body, from, to, quat, motion.clone().multiplyScalar(speed));
}

test('a blade swept through the head registers one head hit — once per swing', () => {
  const m = duel({ mode: 'passive' });
  settle(m);
  const att = m.partner;
  const def = m.player;
  const head = centre(def.hitboxes.boxes.find((b) => b.name === 'head'));

  beginSwing(att);
  sweepThrough(att.body, head, 9);
  m.combat._bodyHits(att, def);
  const hits = m.combat.events.filter((e) => e.type === 'hit');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].zone, 'head');
  assert.equal(hits[0].kind, 'cut');
  assert.ok(hits[0].alignment > 0.95);
  assert.ok(hits[0].damage > 10 && !hits[0].lethal, `light cut, ${hits[0].damage.toFixed(1)} dmg`);
  assert.ok(def.vitals.health < 100);

  // The blade stopped at the head instead of passing through it.
  assert.ok(att.body.position.x < head.x, 'rewound to the moment of impact');

  // Same swing, second pass: no double hit.
  m.combat.events.length = 0;
  att.controller.action = Action.STRIKE;
  att.controller.strike.u = 0.6;
  sweepThrough(att.body, head, 9);
  m.combat._bodyHits(att, def);
  assert.equal(m.combat.events.filter((e) => e.type === 'hit').length, 0);

  // A new swing can wound again.
  beginSwing(att);
  sweepThrough(att.body, head, 9);
  m.combat._bodyHits(att, def);
  assert.equal(m.combat.events.filter((e) => e.type === 'hit').length, 1);
});

test('a full-speed edge cut to the head is lethal; the flat only bruises', () => {
  const edge = duel({ mode: 'passive' });
  settle(edge);
  beginSwing(edge.partner);
  sweepThrough(edge.partner.body, centre(edge.player.hitboxes.boxes[0]), 21, true);
  edge.combat._bodyHits(edge.partner, edge.player);
  const cut = edge.combat.events.find((e) => e.type === 'hit');
  assert.ok(cut.lethal && edge.player.down, 'head taken off');

  const flat = duel({ mode: 'passive' });
  settle(flat);
  beginSwing(flat.partner);
  sweepThrough(flat.partner.body, centre(flat.player.hitboxes.boxes[0]), 21, false);
  flat.combat._bodyHits(flat.partner, flat.player);
  const slap = flat.combat.events.find((e) => e.type === 'hit');
  assert.equal(slap.kind, 'slap');
  assert.ok(slap.damage < cut.damage / 3, `flat ${slap.damage.toFixed(0)} vs edge ${cut.damage.toFixed(0)}`);
  assert.ok(!flat.player.down);
});

test('a fighter is never hit by their own blade, and inactive blades do not wound', () => {
  const m = duel({ mode: 'passive' });
  settle(m);
  const att = m.partner;
  // Own head: the combat system only ever tests the opponent's capsules.
  beginSwing(att);
  sweepThrough(att.body, centre(att.hitboxes.boxes[0]), 18);
  m.combat._bodyHits(att, m.player);
  assert.ok(!m.combat.events.some((e) => e.type === 'hit'));
  assert.equal(att.vitals.health, 100);

  // Resting blade (guard, not attacking) through the opponent: no wound.
  att.controller.action = Action.GUARD;
  sweepThrough(att.body, centre(m.player.hitboxes.boxes[0]), 18);
  m.combat._bodyHits(att, m.player);
  assert.ok(!m.combat.events.some((e) => e.type === 'hit'));
});

test('blade on blade at 25 m/s: caught, pushed apart, never passed through', () => {
  const m = duel({ mode: 'passive' });
  settle(m);
  const A = m.player.body;
  const B = m.partner.body;
  // A holds still: blade along x at a fixed spot.
  const parryQuat = quatFromYX(new Vector3(1, 0, 0), new Vector3(0, -1, 0), new Quaternion());
  const anchor = new Vector3(-0.55, 1.4, 0);
  sweepBody(A, anchor, anchor, parryQuat, new Vector3());
  // B's blade lies along z and drops through A's line from above at 25 m/s in one tick.
  const cutQuat = quatFromYX(new Vector3(0, 0, 1), new Vector3(0, -1, 0), new Quaternion());
  const target = new Vector3(0, 1.4, 0); // the crossing point on A's blade
  const mid = (SWORD.bladeStart + SWORD.tipY) / 2;
  const travel = 25 * DT;
  const from = target.clone().add(new Vector3(0, travel * 0.55, -mid));
  const to = from.clone().add(new Vector3(0, -travel, 0));
  sweepBody(B, from, to, cutQuat, new Vector3(0, -25, 0));
  m.player.controller.action = Action.GUARD;

  m.combat._blades(m.player, m.partner, DT);
  const clash = m.combat.events.find((e) => e.type === 'clash');
  assert.ok(clash, 'the clash was detected');
  assert.ok(clash.speed > 20, `approach ${clash.speed.toFixed(1)} m/s`);

  // B's blade is still above A's blade and moving away from it.
  const bMid = B.pointWorld(new Vector3(0, mid, 0), new Vector3());
  assert.ok(bMid.y > target.y, 'blade B stayed on its side');
  const vB = B.pointVelocity(new Vector3(0, mid, 0), new Vector3());
  const vA = A.pointVelocity(new Vector3(0, 0.55, 0), new Vector3());
  assert.ok(vB.y - vA.y >= -1e-6, 'separating after the impulse');
  // Contact point lies on both blades.
  assert.ok(Math.abs(clash.point.y - target.y) < 0.03);
  assert.ok(clash.leverage >= 0 && clash.leverage <= 1);
});

function scriptedPlayer(m, { crouch = 0.12, lean = [0, 0] } = {}) {
  const it = createIntent();
  it.crouch = crouch;
  it.lean.set(lean[0], lean[1]);
  return () => it;
}

function runAgainst(mode, playerSetup, seconds, seed = 21) {
  const m = duel({ seed, mode });
  const sample = scriptedPlayer(m, playerSetup);
  const hits = [];
  const misses = [];
  let clashes = 0;
  for (let i = 0; i < seconds / DT; i++) {
    m.tick(DT, sample);
    for (const e of m.events) {
      if (e.type === 'hit' && e.target === m.player) hits.push(e);
      if (e.type === 'miss' && e.target === m.player) misses.push(e);
      if (e.type === 'clash') clashes++;
    }
    m.events.length = 0;
  }
  return { hits, misses, clashes, m };
}

const VITAL = new Set(['head', 'neck', 'torso', 'abdomen']);

test('evasion: ducking under high cuts misses cleanly; standing gets your head taken', () => {
  const standing = runAgainst('highCuts', {}, 30);
  assert.ok(standing.hits.some((h) => h.zone === 'head'), 'high cuts take a standing head');

  const ducking = runAgainst('highCuts', { crouch: 1 }, 30);
  assert.equal(ducking.hits.filter((h) => VITAL.has(h.zone)).length, 0, 'no phantom hits on a ducked head/torso');
  const ducked = ducking.misses.filter((e) => e.reason === 'ducked');
  assert.ok(ducked.length >= 4, `${ducked.length} cuts ducked`);
  for (const e of ducked) assert.ok(e.margin > 0.05 && e.margin < 0.35, `margin ${e.margin.toFixed(3)} m`);
});

test('evasion: leaning back voids lunging thrusts; standing still is run through', () => {
  const standing = runAgainst('lunges', {}, 40);
  assert.ok(standing.hits.some((h) => h.kind === 'thrust'), 'thrusts land on a static target');

  const leaning = runAgainst('lunges', { lean: [0, -1] }, 40);
  const vitalThrusts = leaning.hits.filter((h) => h.kind === 'thrust' && VITAL.has(h.zone));
  assert.equal(vitalThrusts.length, 0, 'no thrust reaches the body of a fencer leaning back');
  assert.ok(leaning.misses.filter((e) => e.reason === 'leaned back').length >= 3);
});

test('parries: the defending partner meets cuts with steel, strong against weak', () => {
  const m = duel({ seed: 11, mode: 'defend' });
  const it = createIntent();
  it.crouch = 0.12;
  let phase = 'approach';
  let t = 0;
  let attacks = 0;
  const clashes = [];
  let vitalHits = 0;
  let binds = 0;
  for (let i = 0; i < 60 / DT && attacks < 10; i++) {
    resetIntentEdges(it);
    t += DT;
    const d = m.player.distanceTo(m.partner);
    it.move.set(0, 0);
    if (phase === 'approach') {
      it.move.y = d > 1.62 ? 1 : 0;
      if (d < 1.75 && m.player.controller.action === Action.GUARD && t > 0.6) {
        phase = 'wind';
        t = 0;
        it.attack = true;
      }
    } else if (phase === 'wind') {
      it.attack = true;
      if (t < 0.2) it.guardDelta.set(attacks % 2 ? -0.045 : 0.03, attacks % 2 ? 0.02 : 0.03);
      if (t > 0.55) {
        it.attack = false;
        phase = 'cut';
        t = 0;
        attacks++;
      }
    } else if (t > 1.0) {
      phase = 'approach';
      t = 0;
    }
    m.tick(DT, () => it);
    for (const e of m.events) {
      if (e.type === 'clash' && e.defender === m.partner) clashes.push(e);
      if (e.type === 'hit' && e.attacker === m.player && VITAL.has(e.zone)) vitalHits++;
      if (e.type === 'bind') binds++;
    }
    m.events.length = 0;
  }
  assert.ok(attacks >= 8);
  assert.ok(clashes.length >= attacks * 0.6, `${clashes.length} parries of ${attacks} cuts`);
  assert.ok(vitalHits <= 2, `${vitalHits} cuts got through to the body`);
  // Heavy blows are caught on the defender's strong, against the attacker's weak.
  const heavy = clashes.filter((c) => c.speed > 8);
  assert.ok(heavy.length >= 2, `${heavy.length} heavy parries`);
  const meanLeverage = heavy.reduce((s, c) => s + c.leverage, 0) / heavy.length;
  assert.ok(meanLeverage > 0.65, `heavy parries made with the strong (mean leverage ${meanLeverage.toFixed(2)})`);
  assert.ok(binds > 0, 'some parries settle into binds');
  // Being parried strong-on-weak, again and again, wears the attacker down.
  assert.ok(m.player.vitals.stamina < 60);
});

test('a lethal blow drops the fighter into a ragdoll, then the encounter restarts cleanly', () => {
  const m = duel({ mode: 'passive' });
  settle(m);
  const victim = m.partner;
  const head = centre(victim.hitboxes.boxes[0]);
  victim.receiveHit({ point: head, direction: new Vector3(1, 0, 0), speed: 20, damage: 110, zone: 'head', lethal: true });
  assert.ok(victim.down);
  m.tick(DT);
  assert.equal(m.phase, PHASE.OVER);
  assert.equal(m.outcome, OUTCOME.VICTORY);

  // The ragdoll falls and settles above the ground with its bones intact.
  for (let i = 0; i < 2.0 / DT; i++) m.tick(DT);
  const r = victim.ragdoll;
  for (const p of r.pos) assert.ok(p.y >= 0.04 && Number.isFinite(p.x + p.y + p.z));
  assert.ok(r.pos[0].y < 0.45, `pelvis on the ground (${r.pos[0].y.toFixed(2)} m)`);
  const shin = r.pos[11].distanceTo(r.pos[13]);
  assert.ok(Math.abs(shin - 0.43) < 0.03, `shin length kept (${shin.toFixed(3)})`);
  assert.ok(r.sword.pos[1].y >= 0.011 && r.sword.pos[0].distanceTo(r.sword.pos[1]) > 1.0, 'sword dropped, intact');

  for (let i = 0; i < (RESTART_DELAY - 2.0 + 0.1) / DT; i++) m.tick(DT);
  assert.equal(m.phase, PHASE.FIGHT);
  assert.equal(m.encounter, 2);
  for (const w of m.warriors) {
    assert.ok(!w.down);
    assert.equal(w.vitals.health, 100);
  }
});

test('stamina: wild swings drain it until posture breaks; rest restores it', () => {
  const m = duel({ mode: 'passive' });
  settle(m);
  const p = m.player;
  const it = createIntent();
  it.crouch = 0.12;
  let swings = 0;
  let sawBroken = false;
  let attackDuringBroken = false;
  for (let i = 0; i < 20 / DT && !sawBroken; i++) {
    resetIntentEdges(it);
    const c = p.controller;
    it.attack = c.action === Action.GUARD || c.action === Action.CHAMBER ? !(c.action === Action.CHAMBER && c.stateTime > 0.5) : false;
    m.tick(DT, () => it);
    if (m.events.some((e) => e.type === 'broken' && e.who === p)) sawBroken = true;
    if (m.events.some((e) => e.type === 'miss' && e.attacker === p)) swings++;
    m.events.length = 0;
  }
  assert.ok(sawBroken, 'posture broke');
  assert.ok(swings >= 3 && swings <= 8, `${swings} wild swings`);
  it.attack = false;
  m.tick(DT, () => it); // the controller learns of it on the next tick
  assert.ok(p.vitals.broken && p.controller.exhausted);
  assert.equal(p.controller.action, Action.STAGGER);
  // While broken, pressing attack does nothing.
  for (let i = 0; i < 0.5 / DT; i++) {
    resetIntentEdges(it);
    it.attack = i % 20 < 10;
    m.tick(DT, () => it);
    if (p.controller.action === Action.CHAMBER) attackDuringBroken = true;
  }
  assert.ok(!attackDuringBroken);
  // Rest in guard: it comes back.
  it.attack = false;
  for (let i = 0; i < 6 / DT; i++) m.tick(DT, () => it);
  assert.ok(!p.vitals.broken);
  assert.ok(p.vitals.stamina > 90, `stamina ${p.vitals.stamina.toFixed(0)}`);
});

test('the simulation is deterministic: same seed and inputs → identical state', () => {
  const run = () => {
    const m = duel({ seed: 99, mode: 'full' });
    const it = createIntent();
    it.crouch = 0.12;
    for (let i = 0; i < 12 / DT; i++) {
      resetIntentEdges(it);
      it.move.set(Math.sin(i * 0.01) * 0.5, i % 600 < 300 ? 0.6 : -0.4);
      it.guardDelta.set(Math.sin(i * 0.05) * 0.01, Math.cos(i * 0.03) * 0.01);
      it.attack = i % 140 < 60;
      m.tick(DT, () => it);
      m.events.length = 0;
    }
    const s = (w) => [
      ...w.curr.rootPos.toArray(),
      ...w.body.position.toArray(),
      ...w.body.quaternion.toArray(),
      w.vitals.health,
      w.vitals.stamina,
      w.controller.action,
      w.controller.swingId,
    ];
    return JSON.stringify([m.tickCount, m.encounter, m.outcome, s(m.player), s(m.partner)]);
  };
  assert.equal(run(), run());
});

test('a match in full sparring stays numerically sound for two minutes', () => {
  const m = duel({ seed: 4, mode: 'full' });
  const it = createIntent();
  it.crouch = 0.12;
  const g = new Vector3();
  const counts = {};
  for (let i = 0; i < 120 / DT; i++) {
    m.tick(DT, () => it);
    for (const e of m.events) counts[e.type] = (counts[e.type] || 0) + 1;
    m.events.length = 0;
    for (const w of m.warriors) {
      if (w.down) continue;
      for (const v of [w.curr.rootPos, w.body.position, w.anchor]) assert.ok(Number.isFinite(v.x + v.y + v.z));
      w.body.pointWorld(SWORD_POINTS.tip, g);
      assert.ok(g.y > 0, 'steel above the sand');
    }
  }
  for (const type of ['hit', 'down', 'over', 'fight']) assert.ok(counts[type] > 0, `no ${type} in two minutes`);
});
