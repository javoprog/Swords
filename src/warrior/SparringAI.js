import { Vector2 } from 'three';
import { createIntent, resetIntentEdges } from '../core/intent.js';
import { clamp, createRng, wrapAngle } from '../math/util.js';
import { Action } from './CombatController.js';

/** Practice modes (single-opponent drills; the battle uses 'full'). */
export const PRACTICE_MODES = Object.freeze([
  { id: 'full', label: 'Full fight', hint: 'attacks, feints, parries and punishes' },
  { id: 'highCuts', label: 'High cuts only', hint: 'head-high horizontal cuts — duck with C' },
  { id: 'lunges', label: 'Lunges only', hint: 'lunging thrusts and cuts — lean back with Space + mouse' },
  { id: 'oberhau', label: 'Oberhau only', hint: 'diagonal cuts from above — parry with your guard' },
  { id: 'defend', label: 'Defend only', hint: 'parries your attacks, never attacks' },
  { id: 'passive', label: 'Passive dummy', hint: 'stands still in guard' },
]);

/**
 * How ruthless the enemies are. reaction: s to read a windup; parry: chance to read it on
 * the right side; punishAfter: s of a held windup / held point / passive standoff before
 * they stop waiting and attack into it; attackGap: s between attacks; tokens: how many
 * may attack the same target at once.
 */
export const DIFFICULTY = Object.freeze({
  normal: Object.freeze({
    id: 'normal',
    label: 'Normal',
    reaction: [0.15, 0.28],
    parry: 0.6,
    punishAfter: [0.9, 1.4],
    attackGap: [1.5, 3.0],
    feint: 0.22,
    riposte: 0.55,
    tokens: 1,
  }),
  hard: Object.freeze({
    id: 'hard',
    label: 'Hard',
    reaction: [0.11, 0.2],
    parry: 0.75,
    punishAfter: [0.55, 0.9],
    attackGap: [0.9, 2.0],
    feint: 0.32,
    riposte: 0.75,
    tokens: 2,
  }),
  nightmare: Object.freeze({
    id: 'nightmare',
    label: 'Nightmare',
    reaction: [0.07, 0.12],
    parry: 0.9,
    punishAfter: [0.28, 0.5],
    attackGap: [0.4, 1.0],
    feint: 0.42,
    riposte: 0.95,
    tokens: 3,
  }),
});
export const DIFFICULTY_ORDER = Object.freeze(['normal', 'hard', 'nightmare']);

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
  lowR: { label: 'Low cut (right)', kind: 'cut', dir: [0.95, -0.3], setup: [0.4, -0.75], range: 1.5, hold: [0.18, 0.3] },
  lowL: { label: 'Low cut (left)', kind: 'cut', dir: [-0.95, -0.3], setup: [-0.35, -0.75], range: 1.5, hold: [0.18, 0.3] },
  lungeCut: { label: 'Lunging cut', kind: 'cut', dir: [0.55, 0.8], setup: [0.15, -0.1], range: 2.0, hold: [0.3, 0.45], lunge: true },
  lungeThrust: { label: 'Lunging thrust', kind: 'thrust', setup: [0.0, 0.35], range: 2.3, lunge: true },
  snapThrust: { label: 'Snap thrust', kind: 'thrust', setup: [0.0, 0.1], range: 1.85 },
});

const MODE_ATTACKS = {
  full: ['oberhauR', 'oberhauL', 'highR', 'highL', 'unterR', 'lowR', 'lowL', 'lungeCut', 'lungeThrust', 'snapThrust'],
  highCuts: ['highR', 'highL'],
  lunges: ['lungeThrust', 'lungeThrust', 'lungeCut'],
  oberhau: ['oberhauR', 'oberhauL'],
  defend: [],
  passive: [],
};

const NEUTRAL = new Vector2(0.15, -0.4);
const SEPARATION = 1.7; // m: allies closer than this steer apart
const NO_CONTEXT = Object.freeze({ allies: Object.freeze([]), slot: null, mayAttack: true, bind: null });

const pick = (rng, [lo, hi]) => lo + rng() * (hi - lo);

/**
 * Enemy / sparring brain. It drives its fighter strictly through the same WarriorIntent a
 * player produces: it closes to real measure with footwork, takes a flank slot around its
 * target and keeps clear of its allies, throws the attacks its mode allows (lunging from
 * further out) when the pack gives it an attack token, feints, reads your windup to parry
 * on the right side after a reaction time — sometimes misreading it — ripostes, and steps
 * out of distance to recover when its stamina runs low.
 *
 * It never lets a standoff freeze: a windup held at it, a point held on it, a bind or a
 * passive opponent is punished after a short, difficulty-dependent wait — snap thrusts
 * into the opened centre, low cuts under high hands, a feint into the opposite line, or a
 * bind push. Seeded and deterministic.
 */
export class SparringAI {
  constructor(seed = 1337, difficulty = 'normal') {
    this.seed = seed;
    this.rng = createRng(seed);
    this.intent = createIntent();
    this.mode = 'full';
    this.difficulty = DIFFICULTY[difficulty] ? difficulty : 'normal';
    this.guard = new Vector2();
    this._dir = new Vector2();
    this._threatDir = new Vector2();
    this.reset();
  }

  get tier() {
    return DIFFICULTY[this.difficulty];
  }

  setMode(id) {
    if (!PRACTICE_MODES.some((m) => m.id === id)) return;
    this.mode = id;
    this.reset();
  }

  setDifficulty(id) {
    if (DIFFICULTY[id]) this.difficulty = id;
  }

  /** Kept for the HUD toggle: passive dummy vs the previous mode. */
  get enabled() {
    return this.mode !== 'passive';
  }

  /** True while an attack of its own is on the way (it holds an attack token). */
  get attacking() {
    return !!this.script;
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
    // Stalemate breaking: how long the current standoff has lasted, and the patience left.
    this.standoff = 0;
    this.patience = pick(this.rng, this.tier.punishAfter);
    this.punishes = 0;
    this.status = 'measuring';
  }

  sample(dt, self, foe, ctx = NO_CONTEXT) {
    const it = this.intent;
    const rng = this.rng;
    this.time += dt;
    resetIntentEdges(it);
    it.guardAbsActive = true;
    it.attack = false;
    it.thrustHeld = false;
    it.sprint = false;
    it.move.set(0, 0);
    it.lean.set(0, 0);
    it.crouch = 0.12;

    if (self.down || !foe || foe.down || this.mode === 'passive') {
      this.script = null;
      this.guard.copy(NEUTRAL);
      it.guardAbs.copy(this.guard);
      it.extendDelta = (0.35 - self.controller.extension) * 0.05;
      this.status = this.mode === 'passive' ? 'passive' : foe?.down ? 'standing over the fallen' : 'waiting';
      if (foe && !self.down && this.mode !== 'passive') this._steer(dt, it, self, foe, ctx, 3.2);
      return it;
    }

    const d = self.distanceTo(foe);
    const ctl = self.controller;
    if (self.vitals.stamina < 25 || self.vitals.broken) this.resting = true;
    else if (self.vitals.stamina > 70) this.resting = false;
    if (ctl.action === Action.STAGGER) this.script = null;
    const fighting = this.mode === 'full';

    // ---- Stalemate breaker: a windup held at us, a point held on us, a bind, or a foe ---
    // ---- just waiting in measure is answered with an attack, not with endless guard. ----
    this._watchStandoff(dt, self, foe, d, ctx);
    // In a pack only the fighters holding an attack token may break it (no dogpiles).
    if (fighting && !this.script && ctx.mayAttack && this.standoff > this.patience && ctl.action === Action.GUARD && !self.vitals.broken) {
      this._punish(self, foe, d, ctx);
    }

    // ---- Defence: read the opponent's windup ---------------------------------------------
    const defending = this._defend(dt, foe, d, it);

    // ---- Riposte: answer a parried attack before the attacker recovers --------------------
    const fc = foe.controller;
    if (
      fighting &&
      !defending &&
      !this.script &&
      !this.resting &&
      fc.deflected &&
      fc.action === Action.RECOVER &&
      this._ripostedSwing !== fc.swingId &&
      d < 2.0
    ) {
      this._ripostedSwing = fc.swingId;
      if (rng() < this.tier.riposte) this._startScript(ATTACKS[rng() < 0.6 ? 'oberhauR' : rng() < 0.5 ? 'unterR' : 'snapThrust'], true);
    }

    // ---- Offence ------------------------------------------------------------------------
    const attacks = MODE_ATTACKS[this.mode];
    if (!defending && this.script) {
      this._runScript(dt, it, ctl, d);
    } else if (!defending) {
      let want;
      if (this.retreat > 0) {
        this.retreat -= dt;
        want = 2.7;
        this.status = 'recovering';
      } else if (this.resting || attacks.length === 0) {
        want = this.resting ? 3.5 : 1.95;
        this.status = this.resting ? 'catching breath' : 'holding measure';
      } else {
        if (!this.nextAttack) this.nextAttack = attacks[Math.floor(rng() * attacks.length)];
        const atk = ATTACKS[this.nextAttack];
        this.attackTimer -= dt;
        const ready = this.attackTimer <= 0 && ctx.mayAttack;
        want = ready ? atk.range : Math.max(atk.range + 0.45, 2.3);
        this.status = ready ? `closing for ${atk.label}` : ctx.mayAttack ? 'measuring' : 'waiting for an opening';
        if (ready && d <= atk.range + 0.06 && ctl.action === Action.GUARD) this._startScript(atk);
      }
      this._steer(dt, it, self, foe, ctx, want);
      // Drift the guard while nothing else is happening.
      if (!this.script) this.guard.lerp(NEUTRAL, 0.02);
    }

    if (!this.script || this.script.phase === 'setup') it.guardAbs.copy(this.guard);
    it.extendDelta = (this.ext - ctl.extension) * 0.06;
    if (this.duck) it.crouch = 1;
    return it;
  }

  /**
   * Footwork: hold `want` metres from the foe, drift toward this fighter's flank slot
   * around the foe, keep clear of allies, and circle a little when alone.
   * (The fighter squares up to its foe, so move.y is radial and move.x tangential.)
   */
  _steer(dt, it, self, foe, ctx, want) {
    const s = self.curr.rootPos;
    const o = foe.curr.rootPos;
    const dx = s.x - o.x;
    const dz = s.z - o.z;
    const d = Math.hypot(dx, dz) || 1e-6;
    let forward = clamp((d - want) * 2, -1, 1);
    let tangent = 0;

    if (ctx.slot !== null && ctx.slot !== undefined) {
      // Bearing of this fighter around the foe vs the slot it was given.
      const bearing = Math.atan2(dx, dz);
      const err = wrapAngle(ctx.slot - bearing);
      tangent = clamp(err * 1.1, -1, 1) * (d < 4.5 ? 1 : 0.4);
    } else {
      this.circleTimer -= dt;
      if (this.circleTimer <= 0) {
        this.circle = [-1, 0, 0, 1][Math.floor(this.rng() * 4)];
        this.circleTimer = 1.5 + this.rng() * 2.5;
      }
      tangent = this.circle * 0.3;
    }

    // Separation: allies push each other apart (a pack, not a single point).
    const fx = -dx / d; // toward the foe
    const fz = -dz / d;
    const rx = -fz; // our right while facing the foe
    const rz = fx;
    for (const ally of ctx.allies) {
      if (ally === self || ally.down) continue;
      const a = ally.curr.rootPos;
      const ax = s.x - a.x;
      const az = s.z - a.z;
      const ad = Math.hypot(ax, az);
      if (ad >= SEPARATION || ad < 1e-6) continue;
      const k = (SEPARATION - ad) / SEPARATION;
      forward += ((ax * fx + az * fz) / ad) * k * 1.6;
      tangent += ((ax * rx + az * rz) / ad) * k * 1.6;
    }
    // The tangent pushes us around the foe: +x (strafe right) moves along `r`.
    it.move.set(clamp(tangent, -1, 1), clamp(forward, -1, 1));
    if (it.move.lengthSq() > 1) it.move.normalize();
    // Far away: run in to join the fight.
    it.sprint = d > 6 && !this.resting && Math.abs(it.move.x) < 0.5 && it.move.y > 0.6;
  }

  /**
   * How long the current standoff has lasted: the foe holding a windup or a thrust at us in
   * reach, a bind that goes nowhere, or the foe simply standing in measure without acting.
   */
  _watchStandoff(dt, self, foe, d, ctx) {
    const c = foe.controller;
    const inReach = d < 2.9;
    const heldWindup = c.action === Action.CHAMBER && c.stateTime > 0.25;
    const heldPoint = c.action === Action.THRUST && c.stateTime > 0.3;
    const bound = ctx.bind && ctx.bind.active && ctx.bind.ticks > 30;
    const waiting = c.action === Action.GUARD && d < 3.2 && !this.script && this.attackTimer < -0.6;
    if (inReach && (heldWindup || heldPoint || bound || waiting)) this.standoff += dt;
    else this.standoff = Math.max(0, this.standoff - dt * 2);
  }

  /** Attack into the standoff, choosing what the foe's posture leaves open. */
  _punish(self, foe, d, ctx) {
    const rng = this.rng;
    const c = foe.controller;
    let key;
    if (ctx.bind && ctx.bind.active) {
      // Bind push: drive in on the bind and take the centre with the point, or wind out.
      key = ctx.bind.control === self || rng() < 0.5 ? 'snapThrust' : rng() < 0.5 ? 'unterR' : 'oberhauL';
      this.status = 'pushing the bind';
    } else if (c.action === Action.CHAMBER) {
      const high = c.chamberDir.y > 0.25;
      const r = rng();
      if (d > 2.0) key = 'lungeThrust';
      else if (r < 0.4) key = 'snapThrust'; // the windup opened the centre
      else if (high && r < 0.75) key = rng() < 0.5 ? 'lowR' : 'lowL'; // high hands: cut under them
      else key = c.chamberDir.x > 0 ? 'highR' : 'highL'; // their right winds back: their left is open
      this.status = 'punishing the windup';
    } else if (c.action === Action.THRUST) {
      key = rng() < 0.5 ? 'oberhauR' : 'unterR'; // beat the held point and cut in
      this.status = 'punishing the held point';
    } else {
      key = d > 2.0 ? (rng() < 0.5 ? 'lungeThrust' : 'lungeCut') : MODE_ATTACKS.full[Math.floor(rng() * 7)];
      this.status = 'breaking the standoff';
    }
    const atk = ATTACKS[key];
    this._startScript(atk, true);
    // Show one line, cut the other: a feint into the opposite line.
    if (atk.kind === 'cut' && rng() < this.tier.feint + 0.15) this.script.feint = true;
    this.script.punish = true;
    this.standoff = 0;
    this.patience = pick(rng, this.tier.punishAfter);
    this.punishes++;
  }

  /** Parry (or duck, or step out) when the opponent winds up within reach. */
  _defend(dt, foe, d, it) {
    this.parryHold = Math.max(0, this.parryHold - dt);
    const skill = this.mode === 'defend' ? Math.max(0.9, this.tier.parry) : this.mode === 'full' ? this.tier.parry : 0;
    let threat = skill ? this._threat(foe, d) : null;
    // A punishing attack doesn't flinch at a windup that is only being held: it commits.
    if (threat && this.script?.punish && threat.held) threat = null;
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
      this.reactIn = pick(this.rng, this.tier.reaction); // human reaction time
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
      return { key: c.swingId + 1, kind: 'cut', dir: c.chamberDir, line: c.line, held: c.stateTime > 0.25 };
    }
    if (c.action === Action.STRIKE && c.strike.u < 0.55) {
      return { key: c.swingId, kind: 'cut', dir: c.strike.dir, line: c.strike.line, held: false };
    }
    if (c.action === Action.THRUST) return { key: c.swingId, kind: 'thrust', dir: null, line: 0, held: c.stateTime > 0.3 };
    return null;
  }

  /** Begin an attack. A riposte or punish skips the setup and winds short. */
  _startScript(atk, quick = false) {
    const rng = this.rng;
    const key = Object.keys(ATTACKS).find((k) => ATTACKS[k] === atk);
    this.script = {
      key,
      atk,
      phase: quick ? (atk.kind === 'thrust' ? 'thrust' : 'chamber') : 'setup',
      t: 0,
      dir: new Vector2(...(atk.dir || [0, 0])),
      hold: quick ? 0.14 + rng() * 0.08 : atk.hold ? atk.hold[0] + rng() * (atk.hold[1] - atk.hold[0]) : 0,
      feint: !quick && this.mode === 'full' && atk.kind === 'cut' && rng() < this.tier.feint,
      punish: false,
    };
    if (!quick) this.guard.set(atk.setup[0], atk.setup[1]);
    this.nextAttack = null;
    this.attackTimer = this.mode === 'full' ? pick(rng, this.tier.attackGap) : 1.3 + rng() * 1.1;
  }

  _runScript(dt, it, ctl, d) {
    const sc = this.script;
    const atk = sc.atk;
    sc.t += dt;
    if (!sc.punish) this.status = atk.label;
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
        if (sc.punish && d > atk.range + 0.1) it.move.y = 1; // step in while winding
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
          sc.hold = 0.18 + this.rng() * 0.12;
        }
        break;
      case 'release':
        // Releasing throws the cut; stepping in at the same time makes it a lunge.
        it.move.y = (atk.lunge || sc.punish) && sc.t < 0.32 ? 1 : 0;
        if (sc.t > 0.6 || (sc.t > 0.15 && ctl.action !== Action.STRIKE)) this._endScript();
        break;
      case 'thrust':
        it.thrust = sc.t <= dt + 1e-9;
        it.thrustHeld = sc.t < 0.3;
        it.move.y = (atk.lunge || sc.punish) && sc.t < 0.32 ? 1 : 0;
        if (sc.t > 0.55) this._endScript();
        break;
    }
  }

  _endScript() {
    this.script = null;
    this.retreat = this.tier.id === 'nightmare' ? 0.25 : 0.5;
    this.guard.copy(NEUTRAL);
  }
}
