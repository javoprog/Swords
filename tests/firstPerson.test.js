import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { FirstPersonRig, renderFov } from '../src/camera/FirstPersonRig.js';
import { CAMERA_MODES, nextCameraMode } from '../src/game/cameraModes.js';
import { JOINT } from '../src/physics/Ragdoll.js';
import { barrelEdgeScale } from '../src/render/opticsMath.js';
import { SWORD } from '../src/warrior/Longsword.js';
import { createIntent, resetIntentEdges } from '../src/core/intent.js';
import { duel } from './helpers.js';
import { createRng } from '../src/math/util.js';
import { LensSettings, PRESETS } from '../src/render/LensSettings.js';

const DT = 1 / 120;
const ASPECT = 16 / 9;

function setup({ shake = 1 } = {}) {
  const match = duel({ mode: 'passive' });
  const settings = new LensSettings({ persist: false });
  settings.shake = shake;
  const camera = new PerspectiveCamera(70, ASPECT, 0.03, 400);
  const rig = new FirstPersonRig(camera, settings);
  const intent = createIntent();
  intent.crouch = 0.12;
  return { match, settings, camera, rig, intent };
}

/** Advance the simulation and render the camera at a fixed display rate. */
function play(ctx, seconds, hz = 60) {
  const { match, rig, intent } = ctx;
  const ticksPerFrame = 120 / hz;
  let acc = 0;
  for (let i = 0; i < seconds * 120; i++) {
    match.tick(DT, () => intent);
    match.events.length = 0;
    acc += 1;
    if (acc >= ticksPerFrame) {
      acc -= ticksPerFrame;
      match.player.present(1);
      match.partner.present(1);
      rig.update(1 / hz, match.player, ASPECT);
    }
  }
}

const finite = (v) => Number.isFinite(v.x + v.y + v.z);

test('the camera springs stay stable under hostile frame times and impulses', () => {
  const ctx = setup();
  play(ctx, 0.5);
  const rng = createRng(3);
  const { rig, match } = ctx;
  for (let i = 0; i < 400; i++) {
    // Anything from 2 kHz to a 0.5 s stall.
    const dt = i % 97 === 0 ? 0.5 : 0.0005 + rng() * 0.05;
    if (i % 23 === 0) rig.kick({ rotation: new Vector3(rng() * 8 - 4, rng() * 8 - 4, rng() * 8 - 4), translation: new Vector3(0, -2, 0), trauma: 0.8 });
    match.player.present(1);
    rig.update(dt, match.player, ASPECT);
    assert.ok(finite(rig.position) && finite(rig.angularVelocity) && Number.isFinite(rig.quaternion.w));
    assert.ok(Math.abs(rig.quaternion.length() - 1) < 1e-6);
    assert.ok(rig.position.distanceTo(match.player.anchor) < 1.0, 'never flies off the body');
  }
  // Left alone, it settles.
  for (let i = 0; i < 180; i++) {
    match.player.present(1);
    rig.update(1 / 60, match.player, ASPECT);
  }
  assert.ok(rig.angularVelocity.length() < 0.05, `still ringing at ${rig.angularVelocity.length().toFixed(3)} rad/s`);
  assert.ok(rig.velocity.length() < 0.01);
  assert.equal(rig.trauma, 0);
});

test('step response: an under-damped mount overshoots a little and settles', () => {
  const { rig } = setup({ shake: 1 });
  const target = new Vector3();
  const quat = new Quaternion();
  rig.position.set(0, 0, 0);
  rig.quaternion.identity();
  target.set(0.1, 0, 0);
  let peak = 0;
  for (let i = 0; i < 120; i++) {
    rig.step(1 / 120, target, quat);
    peak = Math.max(peak, rig.position.x);
  }
  assert.ok(peak > 0.1 && peak < 0.115, `overshoot ${(((peak - 0.1) / 0.1) * 100).toFixed(1)}%`);
  assert.ok(Math.abs(rig.position.x - 0.1) < 1e-3);

  // At zero shake the mount is stiff: no visible overshoot.
  const stiff = setup({ shake: 0 }).rig;
  stiff.position.set(0, 0, 0);
  let stiffPeak = 0;
  for (let i = 0; i < 120; i++) {
    stiff.step(1 / 120, target, quat);
    stiffPeak = Math.max(stiffPeak, stiff.position.x);
  }
  assert.ok(stiffPeak < peak);
});

test('neck stabilisation: a calm lean tilts the horizon partly, a violent one fully', () => {
  const calm = setup();
  play(calm, 0.5);
  calm.intent.lean.set(1, 0); // lean right
  play(calm, 1.5);
  const calmRoll = calm.rig.horizonRoll;
  assert.ok(Math.abs(calmRoll) > 0.03, `calm lean shows on the horizon (${((calmRoll * 180) / Math.PI).toFixed(1)}°)`);

  const raw = setup();
  play(raw, 0.5);
  raw.intent.lean.set(1, 0);
  play(raw, 1.5);
  raw.rig.agitation = 1; // as after a heavy blow
  raw.match.player.present(1);
  raw.rig.computeTarget(raw.match.player, new Vector3(), new Quaternion());
  const rawRoll = raw.rig.horizonRoll;
  assert.equal(Math.sign(rawRoll), Math.sign(calmRoll));
  assert.ok(Math.abs(rawRoll) > 2.2 * Math.abs(calmRoll), `raw ${rawRoll.toFixed(3)} vs calm ${calmRoll.toFixed(3)}`);

  // With shake/sway at zero the horizon is held level (comfort setting).
  const level = setup({ shake: 0 });
  play(level, 0.5);
  level.intent.lean.set(1, 0);
  play(level, 1.5);
  assert.ok(Math.abs(level.rig.horizonRoll) < 1e-9);
});

test('crouching physically drops the lens; leaning back pulls it back', () => {
  const ctx = setup();
  play(ctx, 1);
  const standing = ctx.camera.position.clone();
  ctx.intent.crouch = 1;
  play(ctx, 1.5);
  assert.ok(standing.y - ctx.camera.position.y > 0.2, `dropped ${(standing.y - ctx.camera.position.y).toFixed(2)} m`);
  ctx.intent.crouch = 0.12;
  play(ctx, 1.5);
  const before = ctx.camera.position.clone();
  ctx.intent.lean.set(0, -1);
  play(ctx, 1.5);
  const fwd = new Vector3(0, 0, -1); // the player faces −z
  assert.ok(before.clone().sub(ctx.camera.position).dot(fwd) > 0.1, 'moved back with the trunk');
});

test('footfalls jolt the mount and die away', () => {
  const ctx = setup();
  play(ctx, 0.5);
  const { rig } = ctx;
  rig.footfall(0, 1.2);
  assert.ok(rig.velocity.y < -0.1 && Math.abs(rig.angularVelocity.length()) > 0.1);
  play(ctx, 1.0);
  assert.ok(Math.abs(rig.velocity.y) < 0.01);
});

test('a downed fighter takes the lens with them', () => {
  const ctx = setup();
  play(ctx, 0.5);
  const p = ctx.match.player;
  p.receiveHit({ point: p.anchor.clone(), direction: new Vector3(0, 0, 1), speed: 20, damage: 120, zone: 'head', lethal: true });
  play(ctx, 2.0);
  assert.ok(p.down);
  assert.ok(ctx.camera.position.y < 0.7, `lens at ${ctx.camera.position.y.toFixed(2)} m`);
  assert.ok(finite(ctx.camera.position));
  // Lying there, the eyes are above the grass and look across it — never a screen of dirt.
  assert.ok(ctx.camera.position.y > 0.08, `lens above the ground (${ctx.camera.position.y.toFixed(3)} m)`);
  const gaze = new Vector3(0, 0, -1).applyQuaternion(ctx.camera.quaternion);
  assert.ok(gaze.y > -0.5, `gaze ${((Math.asin(gaze.y) * 180) / Math.PI).toFixed(0)}° from the horizon`);
});

test('face down on a hillside, the downed lens lifts its gaze and stays out of the slope', () => {
  const slope = (x, z) => 0.3 * x + 0.1 * z;
  const rig = new FirstPersonRig(new PerspectiveCamera(70, ASPECT, 0.03, 400), new LensSettings({ persist: false }), { ground: slope });
  // A ragdoll lying face down along +z, head sunk into the hill.
  const joints = Array.from({ length: 32 }, () => new Vector3());
  joints[JOINT.HEAD].set(0, slope(0, 0) - 0.05, 0);
  joints[JOINT.CHEST].set(0, slope(0, 0) - 0.1, -0.4);
  joints[JOINT.SHOULDER_L].set(0.2, -0.08, -0.35);
  joints[JOINT.SHOULDER_R].set(-0.2, -0.08, -0.35);
  const fallen = { down: true, _viewJoints: joints, vitals: { stamina: 100 }, posture: {}, controller: {} };
  for (let i = 0; i < 60; i++) rig.update(1 / 60, fallen, ASPECT);
  const cam = rig.camera;
  assert.ok(cam.position.y > slope(cam.position.x, cam.position.z) + 0.08, 'above the slope');
  const gaze = new Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
  assert.ok(gaze.y > -0.42, `looking across the grass, not into it (${gaze.y.toFixed(2)})`);
  assert.ok(gaze.z > 0.5, 'still looking the way the head lies');
});

test('rendering never touches the simulation: any frame rate, identical 120 Hz results', () => {
  const run = (withCamera) => {
    const match = duel({ seed: 77, mode: 'full' });
    const settings = new LensSettings({ persist: false });
    const rig = new FirstPersonRig(new PerspectiveCamera(70, ASPECT, 0.03, 400), settings);
    Object.assign(settings, PRESETS.raw);
    const rng = createRng(9);
    const it = createIntent();
    it.crouch = 0.12;
    for (let i = 0; i < 10 / DT; i++) {
      resetIntentEdges(it);
      it.attack = i % 150 < 60;
      it.move.y = i % 400 < 200 ? 0.5 : -0.3;
      match.tick(DT, () => it);
      if (withCamera && rng() < 0.6) {
        // Present and move the camera at an irregular display rate.
        match.player.present(rng());
        match.partner.present(rng());
        rig.update(0.004 + rng() * 0.03, match.player, ASPECT);
        for (const e of match.events) if (e.type === 'step' && e.who === match.player) rig.footfall(e.foot, e.speed);
      }
      match.events.length = 0;
    }
    const s = (w) => [...w.curr.rootPos.toArray(), ...w.body.position.toArray(), ...w.body.quaternion.toArray(), w.vitals.health];
    return JSON.stringify([match.tickCount, match.encounter, s(match.player), s(match.partner)]);
  };
  assert.equal(run(true), run(false));
});

test('the lens is mounted in the head: eye height, just in front of the visor', () => {
  const ctx = setup();
  play(ctx, 1);
  const p = ctx.match.player;
  const head = p.joints[JOINT.HEAD];
  const lens = ctx.camera.position;
  const facing = new Vector3(-Math.sin(p.curr.yaw), 0, -Math.cos(p.curr.yaw));
  const ahead = lens.clone().sub(head).dot(facing);
  assert.ok(ahead > 0.1 && ahead < 0.2, `lens ${ahead.toFixed(3)} m in front of the head centre`);
  assert.ok(Math.abs(lens.y - head.y) < 0.05, 'on the eye line');
  assert.ok(lens.y - p.anchor.y > 0.2, 'well above the shoulders (not a chest mount)');
});

test('first-person readability: ready guard keeps hand, cross and blade in frame', () => {
  for (const distance of [4.4, 1.7]) {
    const ctx = setup();
    Object.assign(ctx.settings, PRESETS.raw);
    ctx.match.partner.spawn(new Vector3(0, 0, 2.2 - distance), Math.PI);
    play(ctx, 2);
    const p = ctx.match.player;
    assert.equal(p.controller.stanceName, 'Mittelhut', 'ready guard is a raised middle guard');
    const ndc = (v) => v.clone().project(ctx.camera);
    const inFrame = (v, margin = 0.95) => Math.abs(v.x) < margin && Math.abs(v.y) < margin && v.z < 1;
    const hand = ndc(p.joints[JOINT.WRIST_R]);
    const cross = ndc(p.body.pointWorld(new Vector3(0, SWORD.guardY, 0), new Vector3()));
    const tip = ndc(p.body.pointWorld(new Vector3(0, SWORD.tipY, 0), new Vector3()));
    const foe = ndc(ctx.match.partner.joints[JOINT.HEAD]);
    assert.ok(inFrame(hand), `leading hand at ${hand.y.toFixed(2)}`);
    assert.ok(inFrame(cross), `crossguard at ${cross.y.toFixed(2)}`);
    assert.ok(inFrame(tip), 'blade tip in frame');
    assert.ok(inFrame(foe) && foe.y > 0.2, `opponent's head in the upper frame (${foe.y.toFixed(2)})`);
  }
});

test('render FOV compensates barrel distortion so the requested FOV holds', () => {
  const settings = new LensSettings({ persist: false });
  for (const k of [0, 0.14, 0.3]) {
    settings.distortion = k;
    settings.fov = 102;
    const v = renderFov(settings, ASPECT);
    const hRender = 2 * Math.atan(Math.tan((v * Math.PI) / 360) * ASPECT);
    const kept = Math.tan(hRender / 2) * barrelEdgeScale(ASPECT, k, k * 0.45);
    assert.ok(Math.abs(kept - Math.tan((102 * Math.PI) / 360)) < 1e-9, `distortion ${k}`);
  }
});

test('first-person is the default camera, named consistently', () => {
  assert.equal(CAMERA_MODES[0].id, 'firstPerson');
  assert.equal(CAMERA_MODES[0].label, 'First-person');
  assert.equal(CAMERA_MODES[1].label, 'Over-the-shoulder');
});

test('V cycles exactly two cameras: first-person ↔ over-the-shoulder (no free orbit)', () => {
  assert.deepEqual(
    CAMERA_MODES.map((m) => m.id),
    ['firstPerson', 'shoulder'],
  );
  let id = CAMERA_MODES[0].id;
  const seen = [];
  for (let i = 0; i < 6; i++) {
    id = nextCameraMode(id).id;
    seen.push(id);
  }
  assert.deepEqual(seen, ['shoulder', 'firstPerson', 'shoulder', 'firstPerson', 'shoulder', 'firstPerson']);
  assert.equal(nextCameraMode('orbit').id, 'firstPerson', 'a stale mode falls back to the head');
});
