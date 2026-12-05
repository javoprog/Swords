import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { FOCUS, Match } from '../src/game/Match.js';
import { LOCOMOTION } from '../src/warrior/Warrior.js';
import { FLAT_TERRAIN } from '../src/world/terrain.js';

const DT = 1 / 120;

/** You alone on a level field, foes placed where the test wants them, standing still. */
function field(foes = [new Vector3(60, 0, 60)], seed = 3) {
  const m = new Match({ enemies: foes.length, seed, terrain: FLAT_TERRAIN });
  m.setMode('passive');
  m.player.spawn(new Vector3(0, 0, 0), 0);
  foes.forEach((p, i) => m.enemies[i].spawn(p, Math.atan2(p.x, p.z)));
  return m;
}

function hold(m, seconds, it, onTick) {
  const steps = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    m.tick(DT, () => it);
    for (const e of m.events) if (e.type === 'step' && e.who === m.player) steps.push(m.time);
    m.events.length = 0;
    resetIntentEdges(it);
    onTick?.(i);
  }
  return steps;
}

const forward = (yaw) => new Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));

test('WASD moves freely relative to where you look — a nearby foe never steals your facing', () => {
  const m = field([new Vector3(3, 0, 0)]); // a foe right beside you
  const p = m.player;
  assert.equal(p.autoFace, false, 'the player is free (no lock-on)');
  const it = createIntent();
  it.crouch = 0.12;
  it.move.set(0, 1);
  hold(m, 1, it);
  assert.equal(p.curr.yaw, 0, 'still facing where you were looking');
  assert.ok(p.curr.rootPos.z < -0.9 && Math.abs(p.curr.rootPos.x) < 0.05, 'walked straight ahead');

  // Turn right (arrow key / stick), then W goes the new way.
  it.move.set(0, 0);
  it.turn = 0.02;
  hold(m, 0.5, it, () => (it.turn = 0.02));
  assert.ok(Math.abs(p.curr.yaw + 1.2) < 1e-9, `turned 1.2 rad (${p.curr.yaw.toFixed(3)})`);
  const before = p.curr.rootPos.clone();
  it.turn = 0;
  it.move.set(0, 1);
  hold(m, 1, it);
  const moved = p.curr.rootPos.clone().sub(before).normalize();
  assert.ok(moved.dot(forward(p.curr.yaw)) > 0.98, 'forward is wherever you face');
  // A strafe is sideways to the view.
  const side = p.curr.rootPos.clone();
  it.move.set(1, 0);
  hold(m, 1, it);
  const right = new Vector3(Math.cos(p.curr.yaw), 0, -Math.sin(p.curr.yaw));
  assert.ok(p.curr.rootPos.clone().sub(side).normalize().dot(right) > 0.95);
});

test('pushing the hands past the edge of the guard turns the body', () => {
  const m = field();
  const it = createIntent();
  it.crouch = 0.12;
  it.guardDelta.set(0.04, 0);
  hold(m, 1, it, () => it.guardDelta.set(0.04, 0));
  assert.ok(m.player.controller.turnOverflow > 0, 'the guard is at its edge');
  assert.ok(m.player.curr.yaw < -0.3, `turned right (${m.player.curr.yaw.toFixed(2)} rad)`);
  const yaw = m.player.curr.yaw;
  it.guardDelta.set(-0.004, 0); // back inside the guard: the turn stops
  hold(m, 0.5, it, () => it.guardDelta.set(-0.004, 0));
  assert.ok(Math.abs(m.player.curr.yaw - yaw) < 0.05);
});

test('Shift runs: faster, quicker footsteps, costs stamina, and gives out when spent', () => {
  const walk = field();
  const run = field();
  const w = createIntent();
  w.crouch = 0.12;
  w.move.set(0, 1);
  const r = createIntent();
  r.crouch = 0.12;
  r.move.set(0, 1);
  r.sprint = true;
  const walkSteps = hold(walk, 3, w);
  const runSteps = hold(run, 3, r, () => (r.sprint = true));
  const dWalk = -walk.player.curr.rootPos.z;
  const dRun = -run.player.curr.rootPos.z;
  assert.ok(run.player.sprinting);
  assert.ok(dRun > dWalk * 1.5, `ran ${dRun.toFixed(1)} m, walked ${dWalk.toFixed(1)} m`);
  const cadence = (s) => (s.length - 1) / (s[s.length - 1] - s[0]);
  assert.ok(cadence(runSteps) > cadence(walkSteps) * 1.2, `cadence ${cadence(runSteps).toFixed(1)} vs ${cadence(walkSteps).toFixed(1)} steps/s`);
  assert.ok(run.player.vitals.stamina < walk.player.vitals.stamina - 15, 'running is paid for in stamina');

  // Keep running until the legs give out; a breather is needed before the next run.
  hold(run, 20, r, () => (r.sprint = true));
  assert.equal(run.player.sprinting, false, 'out of breath');
  assert.ok(run.player.vitals.stamina <= LOCOMOTION.sprintStart);

  // Attacking (or winding up) ends a run at once.
  const atk = field();
  const a = createIntent();
  a.crouch = 0.12;
  a.move.set(0, 1);
  a.sprint = true;
  hold(atk, 1, a, () => (a.sprint = true));
  assert.ok(atk.player.sprinting);
  a.attack = true;
  hold(atk, 0.2, a, () => (a.sprint = true));
  assert.equal(atk.player.sprinting, false);
});

test('Tab: soft focus on the foe ahead turns the body gently; turning away lets go', () => {
  // One foe ahead to the right, one close but off to the side.
  const m = field([new Vector3(2, 0, -5), new Vector3(-3.2, 0, 0.5)]);
  const p = m.player;
  const ahead = m.enemies[0];
  const it = createIntent();
  it.crouch = 0.12;
  it.focus = true;
  hold(m, DT, it);
  assert.ok(p.focus === ahead, 'the foe nearest the centre of view, not the nearest one');
  assert.ok(Math.abs(p.curr.yaw) < 0.05, 'no snap');
  hold(m, 1.5, it);
  const to = ahead.curr.rootPos.clone().sub(p.curr.rootPos).setY(0).normalize();
  assert.ok(forward(p.curr.yaw).dot(to) > 0.97, 'the body has turned toward the focused foe');
  assert.equal(p.autoFace, false, 'still free: nothing is locked');

  // You can still turn while focused; turn hard away and the focus lets go.
  const lost = [];
  for (let i = 0; i < 1.5 / DT && p.focus; i++) {
    it.turn = 0.04;
    m.tick(DT, () => it);
    for (const e of m.events) if (e.type === 'focus') lost.push(e);
    m.events.length = 0;
  }
  assert.ok(p.focus === null, 'turning away released the focus');
  assert.ok(lost.some((e) => e.lost && e.target === null));

  // Nothing in view: Tab focuses nothing. Pressing it again clears a focus.
  const empty = field([new Vector3(0, 0, 8)]); // behind you
  const t = createIntent();
  t.focus = true;
  hold(empty, DT, t);
  assert.ok(empty.player.focus === null, 'nothing in view, nothing focused');
  assert.ok(FOCUS.range > 8 && FOCUS.release > FOCUS.range);
  const again = field([new Vector3(0, 0, -4)]);
  again.toggleFocus(0);
  assert.ok(again.player.focus === again.enemies[0]);
  again.toggleFocus(0);
  assert.ok(again.player.focus === null);
});
