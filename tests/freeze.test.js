import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { PHASE } from '../src/game/Match.js';
import { duel } from './helpers.js';
import { quatFromYX } from '../src/ik/TwoBoneIK.js';
import { Action } from '../src/warrior/CombatController.js';
import { SWORD } from '../src/warrior/Longsword.js';

const DT = 1 / 120;

/**
 * Regression for the mid-air sword freeze: a bind that began a tick already pressed
 * past half the contact radius was "resolved" by rewinding both swords to where the
 * tick began — every tick — so both blades hung in the air for seconds while the
 * fighters walked on and the stored velocities grew to ~11 m/s.
 */

/** A scripted fencer who cuts, then leans into the bind with the mouse for seconds. */
function presser() {
  const it = createIntent();
  it.crouch = 0.12;
  let phase = 'approach';
  let t = 0;
  let k = 0;
  return (m) => {
    resetIntentEdges(it);
    t += DT;
    const d = m.player.distanceTo(m.partner);
    it.move.set(0, 0);
    if (phase === 'approach') {
      it.move.y = d > 1.55 ? 1 : 0;
      if (d < 1.7 && m.player.controller.action === Action.GUARD && t > 0.4) {
        phase = 'wind';
        t = 0;
        k++;
      }
    } else if (phase === 'wind') {
      it.attack = true;
      if (t < 0.2) it.guardDelta.set(k % 2 ? -0.04 : 0.03, 0.025);
      if (t > 0.45) {
        it.attack = false;
        phase = 'cut';
        t = 0;
      }
    } else if (phase === 'cut') {
      if (t > 0.45) {
        phase = 'press';
        t = 0;
      }
    } else {
      const s = Math.sin(t * 2.5);
      it.guardDelta.set(0.006 * s * (k % 2 ? 1 : -1), 0.003 * Math.cos(t * 1.7));
      it.move.y = d > 1.4 ? 0.4 : 0;
      if (t > 3.0) {
        phase = 'approach';
        t = 0;
      }
    }
    return it;
  };
}

function audit(seed, mode, seconds) {
  const m = duel({ seed, mode });
  const drive = presser();
  const prev = m.warriors.map((w) => w.body.position.clone());
  let zeroRun = 0;
  let worstZero = 0;
  let pinnedRun = 0;
  let worstPinned = 0;
  let binds = 0;
  for (let i = 0; i < seconds / DT; i++) {
    const it = drive(m);
    m.tick(DT, () => it);
    binds += m.events.filter((e) => e.type === 'bind').length;
    m.events.length = 0;
    const skip = m.player.down || m.partner.down || m.hitstop > 0 || m.phase !== PHASE.FIGHT;
    const moved = m.warriors.map((w, j) => w.body.position.distanceTo(prev[j]));
    m.warriors.forEach((w, j) => prev[j].copy(w.body.position));
    if (skip) {
      zeroRun = 0;
      pinnedRun = 0;
      continue;
    }
    // Signature 1: both swords exactly motionless (rewound to the start of the tick).
    zeroRun = moved[0] < 1e-7 && moved[1] < 1e-7 ? zeroRun + 1 : 0;
    worstZero = Math.max(worstZero, zeroRun);
    // Signature 2: swords carrying real velocity while hardly moving (pinned in place).
    const pinned = m.warriors.every((w, j) => {
      const v = w.body.velocity.length();
      return v > 1 && moved[j] < 0.1 * v * DT;
    });
    pinnedRun = pinned ? pinnedRun + 1 : 0;
    worstPinned = Math.max(worstPinned, pinnedRun);
  }
  return { worstZero, worstPinned, binds };
}

test('swords never hang in mid-air through prolonged binds and clashes', () => {
  let totalBinds = 0;
  for (const [seed, mode] of [
    [2, 'full'],
    [3, 'full'],
    [5, 'defend'],
  ]) {
    const r = audit(seed, mode, 45);
    totalBinds += r.binds;
    assert.ok(r.worstZero <= 2, `seed ${seed}/${mode}: both swords frozen for ${r.worstZero} ticks`);
    assert.ok(r.worstPinned <= 6, `seed ${seed}/${mode}: swords pinned while moving for ${r.worstPinned} ticks`);
  }
  assert.ok(totalBinds >= 5, `the scenario must actually bind (${totalBinds} binds)`);
});

test('blades pressed through each other at the start of a tick slide apart instead of freezing', () => {
  const m = duel({ mode: 'passive' });
  for (let i = 0; i < 40; i++) m.tick(DT);
  m.events.length = 0;
  const A = m.player.body;
  const B = m.partner.body;
  const mid = (SWORD.bladeStart + SWORD.tipY) / 2;
  // A lies along x; B along z, crossing A from above but already 1 cm *through* it at
  // the start of the tick, and still being driven down and sideways during the tick.
  const qa = quatFromYX(new Vector3(1, 0, 0), new Vector3(0, -1, 0), new Quaternion());
  const qb = quatFromYX(new Vector3(0, 0, 1), new Vector3(0, -1, 0), new Quaternion());
  const crossing = new Vector3(0, 1.4, 0);
  const aPos = crossing.clone().add(new Vector3(-mid, 0, 0));
  A.prevPosition.copy(aPos);
  A.position.copy(aPos);
  A.prevQuaternion.copy(qa);
  A.quaternion.copy(qa);
  A.velocity.set(0, 0, 0);
  A.angularVelocity.set(0, 0, 0);
  const bStart = crossing.clone().add(new Vector3(0, 0.014, -mid)); // R = 0.024: 1 cm too close
  const bEnd = bStart.clone().add(new Vector3(0.03, -0.02, 0)); // pressing down, sliding along A
  B.prevPosition.copy(bStart);
  B.position.copy(bEnd);
  B.prevQuaternion.copy(qb);
  B.quaternion.copy(qb);
  B.velocity.set(3.6, -2.4, 0);
  B.angularVelocity.set(0, 0, 0);
  m.combat.touching = true; // a bind already in progress

  m.combat._blades(m.player, m.partner, DT);

  assert.ok(B.position.distanceTo(bStart) > 0.02, 'blade B was not rewound to where the tick began');
  assert.ok(Math.abs(B.position.x - bEnd.x) < 0.005, 'its slide along blade A was kept');
  // Separation is shared by mobility (A gives way a little too): measure blade to blade.
  const bMid = B.pointWorld(new Vector3(0, mid, 0), new Vector3());
  const aAxisY = A.pointWorld(new Vector3(0, mid, 0), new Vector3()).y;
  const gap = bMid.y - aAxisY;
  assert.ok(gap >= 0.024 - 1e-3, `pushed back out to touching distance above A (gap ${gap.toFixed(4)} m)`);
  // The contact points no longer approach each other (the impulse acts at mid-blade, so
  // part of it turns the blades rather than stopping their grips).
  const vB = B.pointVelocity(new Vector3(0, mid, 0), new Vector3());
  const vA = A.pointVelocity(new Vector3(0, mid, 0), new Vector3());
  assert.ok(vB.y - vA.y > -0.1, `approach speed left at the contact ${(vB.y - vA.y).toFixed(3)} m/s`);
});
