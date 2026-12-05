import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { Action } from '../src/warrior/CombatController.js';
import { SWORD_POINTS } from '../src/warrior/Longsword.js';
import { SparringAI } from '../src/warrior/SparringAI.js';
import { Warrior } from '../src/warrior/Warrior.js';
import { ARM_REACH, BODY, LEG_REACH } from '../src/warrior/WarriorRig.js';

const DT = 1 / 120;

/** Headless duel: both fighters simulated exactly as in the game, minus the renderer. */
function createDuel() {
  const player = new Warrior({ name: 'P', position: new Vector3(0, 0, 2.2), yaw: 0 });
  const partner = new Warrior({ name: 'Q', position: new Vector3(0, 0, -2.2), yaw: Math.PI });
  player.opponent = partner;
  partner.opponent = player;
  const idle = createIntent();
  idle.crouch = 0.12;
  let time = 0;
  const run = (seconds, intent, each) => {
    const steps = Math.round(seconds / DT);
    for (let i = 0; i < steps; i++) {
      time += DT;
      player.tick(DT, intent, time);
      partner.tick(DT, idle, time);
      each?.(player);
      resetIntentEdges(intent);
    }
  };
  return { player, partner, run };
}

function assertFinitePose(w) {
  const p = w.curr;
  for (const v of [p.rootPos, p.swordPos, p.feet[0].pos, p.feet[1].pos]) {
    assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z), 'non-finite pose');
  }
  assert.ok(Number.isFinite(p.swordQuat.w));
}

function assertHandsReachable(w) {
  const reach = ARM_REACH * 0.985 + 0.03 + 1e-3;
  const g = new Vector3();
  const s = new Vector3();
  w.body.pointWorld(SWORD_POINTS.rightGrip, g);
  w.rig.getShoulder(1, s);
  assert.ok(g.distanceTo(s) <= reach, `right grip ${g.distanceTo(s).toFixed(3)} m from shoulder`);
  w.body.pointWorld(SWORD_POINTS.leftGrip, g);
  w.rig.getShoulder(0, s);
  assert.ok(g.distanceTo(s) <= reach, `left grip ${g.distanceTo(s).toFixed(3)} m from shoulder`);
}

test('a charged cut runs chamber → strike → recover → guard at realistic speed', () => {
  const { player, run } = createDuel();
  const intent = createIntent();
  intent.crouch = 0.12;
  const seen = new Set();
  let peak = 0;
  const check = (w) => {
    seen.add(w.controller.action);
    peak = Math.max(peak, w.tipSpeed);
    assertFinitePose(w);
    assertHandsReachable(w);
  };

  run(0.5, intent, check);
  intent.attack = true;
  // Drag up and to the right while winding: an Oberhau from the right shoulder.
  for (let i = 0; i < 20; i++) {
    intent.guardDelta.set(0.02, 0.02);
    run(DT, intent, check);
  }
  run(0.5, intent, check);
  assert.equal(player.controller.action, Action.CHAMBER);
  assert.ok(player.controller.chamberDir.x > 0.3 && player.controller.chamberDir.y > 0.3);
  intent.attack = false;
  run(1.5, intent, check);

  for (const a of [Action.CHAMBER, Action.STRIKE, Action.RECOVER, Action.GUARD]) assert.ok(seen.has(a), `never entered ${a}`);
  assert.equal(player.controller.action, Action.GUARD);
  assert.ok(peak > 8 && peak < 40, `peak tip speed ${peak.toFixed(1)} m/s`);
});

test('a feint aborts the windup without ever striking', () => {
  const { player, run } = createDuel();
  const intent = createIntent();
  const seen = new Set();
  run(0.3, intent);
  intent.attack = true;
  run(0.3, intent, (w) => seen.add(w.controller.action));
  intent.feint = true;
  run(DT, intent, (w) => seen.add(w.controller.action));
  assert.equal(player.controller.action, Action.FEINT);
  intent.attack = false; // releasing after a feint must not throw the cut
  run(0.6, intent, (w) => seen.add(w.controller.action));
  assert.ok(!seen.has(Action.STRIKE));
  assert.equal(player.controller.action, Action.GUARD);
});

test('an early strike can be feinted, a committed one cannot', () => {
  const { player, run } = createDuel();
  const intent = createIntent();
  intent.attack = true;
  run(0.4, intent);
  intent.attack = false;
  run(0.05, intent);
  assert.equal(player.controller.action, Action.STRIKE);
  intent.feint = true;
  run(DT, intent);
  assert.equal(player.controller.action, Action.FEINT);

  run(0.5, intent);
  intent.attack = true;
  run(0.4, intent);
  intent.attack = false;
  run(0.25, intent);
  assert.ok(player.controller.committed);
  intent.feint = true;
  run(DT, intent);
  assert.equal(player.controller.action, Action.STRIKE);
});

test('thrust extends the point toward the opponent and returns to guard', () => {
  const { player, run } = createDuel();
  const intent = createIntent();
  run(0.4, intent);
  const before = player.body.pointWorld(SWORD_POINTS.tip, new Vector3()).z;
  intent.thrust = true;
  intent.thrustHeld = true;
  run(0.35, intent);
  assert.equal(player.controller.action, Action.THRUST);
  const extended = player.body.pointWorld(SWORD_POINTS.tip, new Vector3()).z;
  assert.ok(before - extended > 0.12, `tip only advanced ${(before - extended).toFixed(3)} m`);
  intent.thrustHeld = false;
  run(0.8, intent);
  assert.equal(player.controller.action, Action.GUARD);
});

test('footwork walks with planted, stepping feet and legs that can always reach', () => {
  const { player, run } = createDuel();
  const intent = createIntent();
  intent.move.set(0.6, 0.6);
  const start = player.curr.rootPos.clone();
  let steps = 0;
  const wasStepping = [false, false];
  run(1.5, intent, (w) => {
    w.footwork.feet.forEach((f, i) => {
      if (f.stepping && !wasStepping[i]) steps++;
      wasStepping[i] = f.stepping;
    });
    for (const f of w.curr.feet) {
      const d = Math.hypot(f.pos.x - w.curr.rootPos.x, f.pos.z - w.curr.rootPos.z);
      assert.ok(d < 0.7, `foot strayed ${d.toFixed(2)} m from the body`);
    }
    w.present(1);
    for (const leg of w.rig.legs) {
      const hip = leg.thigh.getWorldPosition(new Vector3());
      const ankle = leg.foot.getWorldPosition(new Vector3());
      assert.ok(hip.distanceTo(ankle) <= LEG_REACH + 1e-4);
    }
  });
  assert.ok(player.curr.rootPos.distanceTo(start) > 1, 'did not travel');
  assert.ok(steps >= 3, `only ${steps} steps taken`);
});

test('crouching lowers the hips while the feet stay planted', () => {
  const { player, run } = createDuel();
  const intent = createIntent();
  intent.crouch = 0;
  run(0.8, intent);
  player.present(1);
  const standing = player.rig.pelvis.getWorldPosition(new Vector3()).y;
  const feet = player.curr.feet.map((f) => f.pos.clone());
  intent.crouch = 1;
  run(1.2, intent);
  player.present(1);
  const crouched = player.rig.pelvis.getWorldPosition(new Vector3()).y;
  assert.ok(standing - crouched > BODY.crouchDrop * 0.8, `hips only dropped ${(standing - crouched).toFixed(3)} m`);
  player.curr.feet.forEach((f, i) => assert.ok(f.pos.distanceTo(feet[i]) < 0.12));
  assertHandsReachable(player);
});

test('the sparring AI fights for a minute without numerical trouble', () => {
  const { player, partner } = createDuel();
  const ai = new SparringAI(5);
  const idle = createIntent();
  const actions = new Set();
  let time = 0;
  for (let i = 0; i < 60 / DT; i++) {
    time += DT;
    player.tick(DT, idle, time);
    partner.tick(DT, ai.sample(DT, partner, player), time);
    actions.add(partner.controller.action);
    assertFinitePose(partner);
    assertHandsReachable(partner);
  }
  for (const a of [Action.CHAMBER, Action.STRIKE, Action.RECOVER]) assert.ok(actions.has(a), `AI never used ${a}`);
});
