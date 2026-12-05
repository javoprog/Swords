import { Vector2 } from 'three';
import { createIntent, resetIntentEdges } from '../core/intent.js';
import { clamp, createRng } from '../math/util.js';
import { Action } from './CombatController.js';

/** Practice modes (keys 1–6 in game). */
export const PRACTICE_MODES = Object.freeze([
  { id: 'full', label: 'Full sparring', hint: 'attacks, feints and parries' },
  { id: 'highCuts', label: 'High cuts only', hint: 'head-high horizontal cuts — duck with C' },
  { id: 'lunges', label: 'Lunges only', hint: 'lunging thrusts and cuts — lean back with Space + mouse' },
  { id: 'oberhau', label: 'Oberhau only', hint: 'diagonal cuts from above — parry with your guard' },
  { id: 'defend', label: 'Defend only', hint: 'parries your attacks, never attacks' },
  { id: 'passive', label: 'Passive dummy', hint: 'stands still in guard' },
]);

/**
 * Attack repertoire, in the attacker's own frame (x = their right, y = up).
 * setup: the guard taken just before winding (it sets the cut's line: high hands → high cut)
 * range: root-to-root distance at which the attack is launched
 */
export const ATTACKS = Object.freeze({
  oberhauR: { label: 'Oberhau (right)', kind: 'cut', dir: [0.72, 0.7], setup: [0.2, -0.2], range: 1.6, hold: [0.35, 0.6] },
  oberhauL: { label: 'Oberhau (left)', kind: 'cut', dir: [-0.72, 0.7], setup: [-0.1, -0.2], range: 1.6, hold: [0.35, 0.6] },
  highR: { label: 'High cut (right)', kind: 'cut', dir: [1, 0.06], setup: [0.3, 0.8], range: 1.58, hold: [0.35, 0.55] },
  highL: { label: 'High cut (left)', kind: 'cut', dir: [-1, 0.06], setup: [-0.2, 0.8], range: 1.58, hold: [0.35, 0.55] },
  unterR: { label: 'Unterhau (right)', kind: 'cut', dir: [0.72, -0.7], setup: [0.35, -0.6], range: 1.6, hold: [0.3, 0.5] },
  lungeCut: { label: 'Lunging cut', kind: 'cut', dir: [0.55, 0.8], setup: [0.15, -0.1], range: 2.0, hold: [0.3, 0.45], lunge: true },
  lungeThrust: { label: 'Lunging thrust', kind: 'thrust', setup: [0.0, 0.35], range: 2.3, lunge: true },
});

const MODE_ATTACKS = {
  full: ['oberhauR', 'oberhauL', 'highR', 'highL', 'unterR', 'lungeCut', 'lungeThrust'],
  highCuts: ['highR', 'highL'],
  lunges: ['lungeThrust', 'lungeThrust', 'lungeCut'],
  oberhau: ['oberhauR', 'oberhauL'],
  defend: [],
  passive: [],
};

const PARRY_SKILL = { full: 0.6, defend: 0.9 };
const NEUTRAL = new Vector2(0.15, -0.4);

/**
 * Sparring partner. It drives its fighter strictly through the same WarriorIntent a player
 * produces: it closes to real measure with footwork, throws the attacks its practice mode
 * allows (lunging when it attacks from further out), feints, reads your windup to parry
 * on the right side after a human reaction time — sometimes misreading it — and steps
 * out of distance to recover when its stamina runs low. Seeded and deterministic.
 */
export class SparringAI {
  constructor(seed = 1337) {
    this.seed = seed;
    this.rng = createRng(seed);
    this.intent = createIntent();
    this.mode = 'full';
    this.guard = new Vector2();
    this._dir = new Vector2();
    this._threatDir = new Vector2();
    this.reset();
  }

  setMode(id) {
    if (!PRACTICE_MODES.some((m) => m.id === id)) return;
    this.mode = id;
    this.reset();
  }

  /** Kept for the HUD toggle: passive dummy vs the previous mode. */
  get enabled() {
    return this.mode !== 'passive';
  }

  reset() {
    this.time = 0;
    this.guard.copy(NEUTRAL);
    this.ext = 0.35;
    this.attackTimer = 1.2 + this.rng() * 1.0;
    this.nextAttack = null;
    this.script = null;
    this.retreat = 0;
    this.resting = false;
    this.circle = 0;
    this.circleTimer = 1.5;
    this.threatKey = null;
    this.reactIn = 0;
    this.readsRight = true;
    this.duck = false;
    this.parryHold = 0;
    this._ripostedSwing = -1;
    this.status = 'measuring';
  }

  sample(dt, self, foe) {
    const it = this.intent;
    const rng = this.rng;
    this.time += dt;
    resetIntentEdges(it);
    it.guardAbsActive = true;
    it.attack = false;
    it.thrustHeld = false;
    it.move.set(0, 0);
    it.lean.set(0, 0);
    it.crouch = 0.12;

    if (self.down || foe.down || this.mode === 'passive') {
      this.script = null;
      this.guard.copy(NEUTRAL);
      it.guardAbs.copy(this.guard);
      it.extendDelta = (0.35 - self.controller.extension) * 0.05;
      this.status = this.mode === 'passive' ? 'passive' : 'waiting';
      return it;
    }

    const d = self.distanceTo(foe);
    const ctl = self.controller;
    if (self.vitals.stamina < 25 || self.vitals.broken) this.resting = true;
    else if (self.vitals.stamina > 70) this.resting = false;
    if (ctl.action === Action.STAGGER) this.script = null;

    // ---- Defence: read the opponent's windup ---------------------------------------------
    const defending = this._defend(dt, foe, d, it);

    // ---- Riposte: answer a parried attack before the attacker recovers --------------------
    const fc = foe.controller;
    if (
      this.mode === 'full' &&
      !defending &&
      !this.script &&
      !this.resting &&
      fc.deflected &&
      fc.action === Action.RECOVER &&
      this._ripostedSwing !== fc.swingId &&
      d < 2.0
    ) {
      this._ripostedSwing = fc.swingId;
      if (rng() < 0.55) this._startScript(ATTACKS[rng() < 0.6 ? 'oberhauR' : 'unterR'], true);
    }

    // ---- Offence ------------------------------------------------------------------------
    const attacks = MODE_ATTACKS[this.mode];
    if (!defending && this.script) {
      this._runScript(dt, it, ctl);
    } else if (!defending) {
      if (this.retreat > 0) {
        this.retreat -= dt;
        it.move.y = clamp((d - 2.7) * 2, -1, 0);
        this.status = 'recovering';
      } else if (this.resting || attacks.length === 0) {
        const want = this.resting ? 3.5 : 1.95;
        it.move.y = clamp((d - want) * 1.5, -1, 1) * 0.8;
        this.status = this.resting ? 'catching breath' : 'holding measure';
      } else {
        if (!this.nextAttack) this.nextAttack = attacks[Math.floor(rng() * attacks.length)];
        const atk = ATTACKS[this.nextAttack];
        this.attackTimer -= dt;
        const want = this.attackTimer > 0 ? Math.max(atk.range + 0.45, 2.3) : atk.range;
        it.move.y = clamp((d - want) * 2, -1, 1);
        this.status = this.attackTimer > 0 ? 'measuring' : `closing for ${atk.label}`;
        if (this.attackTimer <= 0 && d <= atk.range + 0.06 && ctl.action === Action.GUARD) this._startScript(atk);
      }
      // Circle a little while waiting.
      this.circleTimer -= dt;
      if (this.circleTimer <= 0) {
        this.circle = [-1, 0, 0, 1][Math.floor(rng() * 4)];
        this.circleTimer = 1.5 + rng() * 2.5;
      }
      if (!this.script) it.move.x = this.circle * 0.3;
      // Drift the guard while nothing else is happening.
      if (!this.script) this.guard.lerp(NEUTRAL, 0.02);
    }

    if (!this.script || this.script.phase === 'setup') it.guardAbs.copy(this.guard);
    it.extendDelta = (this.ext - ctl.extension) * 0.06;
    if (this.duck) it.crouch = 1;
    return it;
  }

  /** Parry (or duck, or step out) when the opponent winds up within reach. */
  _defend(dt, foe, d, it) {
    this.parryHold = Math.max(0, this.parryHold - dt);
    const skill = PARRY_SKILL[this.mode];
    const threat = skill ? this._threat(foe, d) : null;
    if (!threat) {
      this.threatKey = null;
      if (this.parryHold > 0) {
        it.guardAbs.copy(this.guard);
        return true;
      }
      this.duck = false;
      this.ext = 0.35;
      return false;
    }
    const switched = threat.kind === 'cut' && this.threatKey === threat.key && threat.dir.dot(this._threatDir) < 0.3;
    if (threat.key !== this.threatKey || switched) {
      // A new threat — or the windup swung to the other side (a feint): read it afresh.
      this.threatKey = threat.key;
      this.reactIn = 0.14 + this.rng() * 0.14; // human reaction time
      if (!switched) this.readsRight = this.rng() < skill;
      this.duck = threat.kind === 'cut' && threat.line > 0.5 && this.rng() < 0.4;
    }
    if (threat.dir) this._threatDir.copy(threat.dir);
    this.reactIn -= dt;
    if (this.reactIn > 0) {
      // Still reading it: hold whatever parry we already had up.
      if (this.parryHold > 0) {
        it.guardAbs.copy(this.guard);
        return true;
      }
      return false;
    }

    // Abort our own windup rather than trade blows.
    if (this.script) {
      if (this.script.phase === 'chamber') it.feint = true;
      this.script = null;
    }
    if (threat.kind === 'thrust') {
      // Beat the point offline and give ground.
      this.guard.set(this.readsRight ? -0.55 : 0.55, -0.15);
      it.move.y = -1;
      this.status = 'parrying the thrust';
    } else {
      // The attacker's right is our left: meet the cut on that side, high enough for its line.
      const side = this.readsRight ? -threat.dir.x : threat.dir.x;
      this.guard.set(side * 0.82, clamp(0.12 + threat.dir.y * 0.75 + threat.line * 0.35, -0.75, 0.9));
      this.status = this.duck ? 'ducking' : this.readsRight ? 'parrying' : 'parrying (misread)';
    }
    this.ext = 0.3;
    this.parryHold = 0.3;
    it.guardAbs.copy(this.guard);
    return true;
  }

  /** What the opponent's body is telegraphing, if it's a danger at this distance. */
  _threat(foe, d) {
    if (d > 2.9) return null;
    const c = foe.controller;
    if (c.action === Action.CHAMBER && c.stateTime > 0.04) {
      return { key: c.swingId + 1, kind: 'cut', dir: c.chamberDir, line: c.line };
    }
    if (c.action === Action.STRIKE && c.strike.u < 0.55) {
      return { key: c.swingId, kind: 'cut', dir: c.strike.dir, line: c.strike.line };
    }
    if (c.action === Action.THRUST) return { key: c.swingId, kind: 'thrust', dir: null, line: 0 };
    return null;
  }

  /** Begin an attack. A riposte skips the setup and winds short. */
  _startScript(atk, riposte = false) {
    const rng = this.rng;
    const key = Object.keys(ATTACKS).find((k) => ATTACKS[k] === atk);
    this.script = {
      key,
      atk,
      phase: riposte ? 'chamber' : 'setup',
      t: 0,
      dir: new Vector2(...(atk.dir || [0, 0])),
      hold: riposte ? 0.18 + rng() * 0.08 : atk.hold ? atk.hold[0] + rng() * (atk.hold[1] - atk.hold[0]) : 0,
      feint: !riposte && this.mode === 'full' && atk.kind === 'cut' && rng() < 0.25,
    };
    if (!riposte) this.guard.set(atk.setup[0], atk.setup[1]);
    this.nextAttack = null;
    this.attackTimer = this.mode === 'full' ? 1.8 + rng() * 1.8 : 1.3 + rng() * 1.1;
  }

  _runScript(dt, it, ctl) {
    const sc = this.script;
    const atk = sc.atk;
    sc.t += dt;
    this.status = atk.label;
    switch (sc.phase) {
      case 'setup':
        // Take the guard that sets up the line, then wind.
        if (sc.t > 0.2) {
          sc.phase = atk.kind === 'thrust' ? 'thrust' : 'chamber';
          sc.t = 0;
        }
        break;
      case 'chamber':
        it.attack = true;
        it.guardAbs.copy(sc.dir).multiplyScalar(0.95);
        if (sc.t >= sc.hold) {
          if (sc.feint) {
            it.feint = true;
            sc.feint = false;
            sc.phase = 'reset';
            sc.t = 0;
            sc.dir.x = -sc.dir.x; // show one side, cut from the other
            this.status = 'feint';
          } else {
            sc.phase = 'release';
            sc.t = 0;
          }
        }
        break;
      case 'reset':
        it.guardAbs.copy(sc.dir).multiplyScalar(0.95);
        if (sc.t > 0.12) {
          sc.phase = 'chamber';
          sc.t = 0;
          sc.hold = 0.22 + this.rng() * 0.15;
        }
        break;
      case 'release':
        // Releasing throws the cut; stepping in at the same time makes it a lunge.
        it.move.y = atk.lunge && sc.t < 0.32 ? 1 : 0;
        if (sc.t > 0.6 || (sc.t > 0.15 && ctl.action !== Action.STRIKE)) this._endScript();
        break;
      case 'thrust':
        it.thrust = sc.t <= dt + 1e-9;
        it.thrustHeld = sc.t < 0.3;
        it.move.y = atk.lunge && sc.t < 0.32 ? 1 : 0;
        if (sc.t > 0.55) this._endScript();
        break;
    }
  }

  _endScript() {
    this.script = null;
    this.retreat = 0.5;
    this.guard.copy(NEUTRAL);
  }
}
