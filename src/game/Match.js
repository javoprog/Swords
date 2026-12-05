import { Vector3 } from 'three';
import { CombatSystem } from '../combat/CombatSystem.js';
import { createIntent } from '../core/intent.js';
import { SparringAI } from '../warrior/SparringAI.js';
import { Warrior } from '../warrior/Warrior.js';

export const SIM_RATE = 120; // Hz
export const PLAYER_SPAWN = new Vector3(0, 0, 2.2);
export const PARTNER_SPAWN = new Vector3(0, 0, -2.2);
const MIN_SEPARATION = 0.85; // m between fighters' centres

/**
 * Round / match flow:
 *
 *   READY ──countdown──▶ FIGHT ──someone drops──▶ ROUND_OVER ──pause──▶ READY (next round)
 *                                                        └── a side reached roundsToWin ──▶ MATCH_OVER
 *
 * Inputs are locked during READY and MATCH_OVER (both fighters hold their guard). From
 * MATCH_OVER — or at any moment — `rematch()` starts over at round 1.
 */
export const PHASE = Object.freeze({
  READY: 'ready',
  FIGHT: 'fight',
  ROUND_OVER: 'roundOver',
  MATCH_OVER: 'matchOver',
});
export const ROUNDS_TO_WIN = 3;
export const READY_TIME = 1.6; // s of "ready…" before each round in the game
export const KO_PAUSE = 2.8; // s the fallen fighter lies before the next round

/** Who drives each fighter: a local/remote input source, or the sparring AI. */
export const CONTROL = Object.freeze({ HUMAN: 'human', AI: 'ai' });

/**
 * The whole simulation, with no rendering: both fighters, their sparring AIs, the combat
 * system, hitstop and the round / match flow. The game wraps it for presentation; tests,
 * replays and (later) the network drive it directly. Fixed step, seeded, deterministic —
 * `createSnapshot` / `applySnapshot` (src/net/serialization.js) capture all of it.
 */
export class Match {
  constructor({
    seed = 1337,
    mode = 'full',
    countdown = 0,
    roundsToWin = ROUNDS_TO_WIN,
    control = [CONTROL.HUMAN, CONTROL.AI],
  } = {}) {
    this.player = new Warrior({ name: 'You', accent: 0x8e2a22, position: PLAYER_SPAWN, yaw: 0 });
    this.partner = new Warrior({ name: 'Partner', accent: 0x23407a, position: PARTNER_SPAWN, yaw: Math.PI });
    this.player.opponent = this.partner;
    this.partner.opponent = this.player;
    this.warriors = [this.player, this.partner];
    // One sparring AI per side: the partner's, and one that can take over the player's
    // fighter (spectator / AI-vs-AI). Different seeds so they don't mirror each other.
    this.ais = [new SparringAI(seed + 7919), new SparringAI(seed)];
    for (const ai of this.ais) ai.setMode(mode);
    this.control = [control[0] ?? CONTROL.HUMAN, control[1] ?? CONTROL.AI];
    this.combat = new CombatSystem(this.player, this.partner);
    /** Everything that happened, in order. Consumers (HUD, effects, audio) drain it. */
    this.events = [];
    this.time = 0;
    this.tickCount = 0;
    this.hitstop = 0;
    this.countdown = countdown;
    this.roundsToWin = roundsToWin;
    this.score = [0, 0];
    this.roundNumber = 1;
    this.winner = null; // of the last round (null for a double KO)
    this.matchWinner = null;
    this.phase = PHASE.FIGHT;
    this.phaseTime = 0; // s left in READY / ROUND_OVER
    this._idle = createIntent();
    this._idle.crouch = 0.12;
    this._beginRound();
  }

  /** The partner's AI (practice modes, HUD status). */
  get ai() {
    return this.ais[1];
  }

  /** Inputs are ignored while the round is being called or the match is over. */
  get locked() {
    return this.phase === PHASE.READY || this.phase === PHASE.MATCH_OVER;
  }

  setMode(id) {
    for (const ai of this.ais) ai.setMode(id);
  }

  /** Hand fighter `index` (0 = player, 1 = partner) to a human input source or the AI. */
  setControl(index, who) {
    if (this.control[index] === who) return;
    this.control[index] = who;
    if (who === CONTROL.AI) this.ais[index].reset();
  }

  /**
   * One fixed simulation step. Each side's intent comes from its sampler when that side is
   * human-controlled (the player's falls back to an idle guard when none is given), or
   * from its AI. Samplers are only called when the world actually advances, so input
   * edges are never lost during hitstop; during READY / MATCH_OVER they are still drained
   * but ignored. Returns false while frozen.
   */
  tick(dt, samplePlayer, samplePartner) {
    this.tickCount++;
    if (this.hitstop > 0) {
      this.hitstop--;
      for (const w of this.warriors) w.freeze();
      return false;
    }
    this.time += dt;
    const playerIntent = this._intent(0, dt, samplePlayer);
    const partnerIntent = this._intent(1, dt, samplePartner);
    this.player.tick(dt, playerIntent, this.time);
    this.partner.tick(dt, partnerIntent, this.time + 1.3);
    this._separate();
    this.combat.step(dt);
    this.hitstop = this.combat.takeHitstop();
    this._collectEvents();
    this._rounds(dt);
    return true;
  }

  _intent(i, dt, sampler) {
    const human = this.control[i] === CONTROL.HUMAN;
    const intent = human ? (sampler ? sampler(dt) : this._idle) : null;
    if (this.locked) return this._idle;
    if (human) return intent;
    const self = this.warriors[i];
    return this.ais[i].sample(dt, self, self.opponent);
  }

  /** Next round: both fighters back to their marks, fresh. */
  startRound() {
    this.player.spawn(PLAYER_SPAWN, 0);
    this.partner.spawn(PARTNER_SPAWN, Math.PI);
    this.combat.reset();
    for (const ai of this.ais) ai.reset();
    this.roundNumber++;
    this.winner = null;
    this.hitstop = 0;
    this.events.push({ type: 'round', number: this.roundNumber });
    this._beginRound();
  }

  /** Reset the score and start a new match at round 1 (instant rematch). */
  rematch() {
    this.score = [0, 0];
    this.roundNumber = 0;
    this.matchWinner = null;
    this.startRound();
  }

  /** Kept for older callers. */
  restart() {
    this.rematch();
  }

  _beginRound() {
    if (this.countdown > 0) {
      this.phase = PHASE.READY;
      this.phaseTime = this.countdown;
      this.events.push({ type: 'ready', round: this.roundNumber, countdown: this.countdown });
    } else {
      this._fight();
    }
  }

  _fight() {
    this.phase = PHASE.FIGHT;
    this.phaseTime = 0;
    this.events.push({ type: 'fight', round: this.roundNumber });
  }

  _collectEvents() {
    for (const e of this.combat.events) this.events.push(e);
    this.combat.events.length = 0;
    for (const w of this.warriors) {
      for (const e of w.events) this.events.push(e);
      w.events.length = 0;
    }
  }

  _rounds(dt) {
    switch (this.phase) {
      case PHASE.READY:
        this.phaseTime -= dt;
        if (this.phaseTime <= 1e-9) this._fight();
        break;
      case PHASE.FIGHT: {
        const pDown = this.player.down;
        const qDown = this.partner.down;
        if (!pDown && !qDown) return;
        this.phase = PHASE.ROUND_OVER;
        this.phaseTime = KO_PAUSE;
        this.winner = pDown && qDown ? null : pDown ? this.partner : this.player;
        if (this.winner) {
          const side = this.winner === this.player ? 0 : 1;
          this.score[side]++;
          if (this.score[side] >= this.roundsToWin) this.matchWinner = this.winner;
        }
        this.events.push({ type: 'ko', winner: this.winner, round: this.roundNumber, decisive: !!this.matchWinner });
        break;
      }
      case PHASE.ROUND_OVER:
        this.phaseTime -= dt;
        if (this.phaseTime > 1e-9) return;
        if (this.matchWinner) {
          this.phase = PHASE.MATCH_OVER;
          this.phaseTime = 0;
          this.events.push({ type: 'match', winner: this.matchWinner, score: [...this.score] });
        } else {
          this.startRound();
        }
        break;
      default:
        break; // MATCH_OVER waits for rematch()
    }
  }

  /** Fighters on their feet can't occupy the same ground. */
  _separate() {
    if (this.player.down || this.partner.down) return;
    const a = this.player.curr.rootPos;
    const b = this.partner.curr.rootPos;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const d = Math.hypot(dx, dz);
    if (d < MIN_SEPARATION && d > 1e-6) {
      const push = (MIN_SEPARATION - d) / 2 / d;
      a.x -= dx * push;
      a.z -= dz * push;
      b.x += dx * push;
      b.z += dz * push;
    }
  }
}
