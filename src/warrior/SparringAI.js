import { Vector2 } from 'three';
import { createIntent, resetIntentEdges } from '../core/intent.js';
import { clamp, createRng, damp } from '../math/util.js';
import { Action } from './CombatController.js';

const GUARDS = [
  { x: 0.25, y: -0.45, ext: 0.3 }, // Pflug
  { x: 0.55, y: 0.75, ext: 0.25 }, // Ochs
  { x: 0.05, y: -0.98, ext: 0.4 }, // Alber
  { x: 0.0, y: -0.15, ext: 1.0 }, // Langort
  { x: 0.1, y: -0.25, ext: 0.55 }, // Mittelhut
];

const KEEP_DISTANCE = 2.9; // shadow-fence just out of measure
const MIN_ATTACK_DISTANCE = 2.3;

/**
 * Sparring partner for Step 1. It produces the same WarriorIntent a player does: it keeps
 * its distance, circles, drifts between the classical guards and shadow-fences — cuts,
 * feints and thrusts thrown out of measure so they never pass through you.
 * Seeded and deterministic.
 */
export class SparringAI {
  constructor(seed = 1337) {
    this.rng = createRng(seed);
    this.intent = createIntent();
    this.enabled = true;
    this.time = 0;
    this.guard = new Vector2(0.2, -0.4);
    this.goal = GUARDS[0];
    this.ext = 0.3;
    this.guardTimer = 1.5;
    this.attackTimer = 3.0;
    this.circleTimer = 2.0;
    this.circle = 0;
    this.script = null;
  }

  sample(dt, self, foe) {
    const it = this.intent;
    const rng = this.rng;
    this.time += dt;
    resetIntentEdges(it);
    it.guardAbsActive = true;

    if (!this.enabled) {
      it.move.set(0, 0);
      it.attack = false;
      it.thrustHeld = false;
      it.guardAbs.copy(this.guard);
      return it;
    }

    // ---- Distance and circling ----------------------------------------------------------
    const a = self.curr.rootPos;
    const b = foe.curr.rootPos;
    const distance = Math.hypot(b.x - a.x, b.z - a.z);
    this.circleTimer -= dt;
    if (this.circleTimer <= 0) {
      this.circle = [-1, 0, 0, 1][Math.floor(rng() * 4)];
      this.circleTimer = 1.8 + rng() * 3;
    }
    it.move.set(this.circle * 0.35, clamp((distance - KEEP_DISTANCE) * 1.2, -1, 1) * 0.6);

    // ---- Guard drift ----------------------------------------------------------------------
    this.guardTimer -= dt;
    if (this.guardTimer <= 0) {
      this.goal = GUARDS[Math.floor(rng() * GUARDS.length)];
      this.guardTimer = 2.2 + rng() * 2.8;
    }
    const k = damp(2.2, dt);
    this.guard.x += (this.goal.x - this.guard.x) * k;
    this.guard.y += (this.goal.y - this.guard.y) * k;
    it.extendDelta = (this.goal.ext - self.controller.extension) * damp(2.0, dt);
    it.guardAbs.copy(this.guard);

    // ---- Posture: a little bounce in the knees, a little sway ---------------------------
    it.crouch = 0.14 + 0.08 * Math.sin(this.time * 0.7);
    it.lean.set(0.15 * Math.sin(this.time * 0.43), 0.1 * Math.sin(this.time * 0.31));

    // ---- Shadow-fencing script ----------------------------------------------------------
    this.attackTimer -= dt;
    if (!this.script && this.attackTimer <= 0 && self.controller.action === Action.GUARD && distance > MIN_ATTACK_DISTANCE) {
      const angle = Math.floor(rng() * 8) * (Math.PI / 4) + Math.PI / 8;
      this.script = {
        phase: rng() < 0.15 ? 'thrust' : 'chamber',
        t: 0,
        dir: new Vector2(Math.cos(angle), Math.sin(angle)),
        hold: 0.3 + rng() * 0.35,
        feint: rng() < 0.3,
      };
      this.attackTimer = 3.5 + rng() * 3.5;
    }

    it.attack = false;
    it.thrustHeld = false;
    const sc = this.script;
    if (sc) {
      sc.t += dt;
      switch (sc.phase) {
        case 'thrust':
          if (sc.t <= dt) it.thrust = true;
          it.thrustHeld = sc.t < 0.35;
          if (sc.t > 0.8) this.script = null;
          break;
        case 'chamber':
          it.attack = true;
          it.guardAbs.copy(sc.dir).multiplyScalar(0.9);
          if (sc.t >= sc.hold) {
            if (sc.feint) {
              it.feint = true;
              sc.feint = false;
              sc.phase = 'reset';
              sc.t = 0;
              sc.dir.negate().rotateAround(new Vector2(), (rng() - 0.5) * 0.8);
            } else {
              it.attack = false; // release → strike
              sc.phase = 'done';
              sc.t = 0;
            }
          }
          break;
        case 'reset':
          it.guardAbs.copy(sc.dir).multiplyScalar(0.9);
          if (sc.t > 0.15) {
            sc.phase = 'chamber';
            sc.t = 0;
            sc.hold = 0.25 + rng() * 0.2;
          }
          break;
        case 'done':
          if (sc.t > 0.9) this.script = null;
          break;
      }
    }
    return it;
  }
}
