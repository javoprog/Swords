import { Vector3 } from 'three';
import { CombatSystem } from '../combat/CombatSystem.js';
import { createIntent } from '../core/intent.js';
import { SparringAI } from '../warrior/SparringAI.js';
import { Warrior } from '../warrior/Warrior.js';

export const SIM_RATE = 120; // Hz
export const PLAYER_SPAWN = new Vector3(0, 0, 2.2);
export const PARTNER_SPAWN = new Vector3(0, 0, -2.2);
const MIN_SEPARATION = 0.85; // m between fighters' centres
const KO_PAUSE = 2.8; // s the fallen fighter lies before the next round

/**
 * The whole simulation, with no rendering: both fighters, the sparring AI, the combat
 * system, hitstop and the round flow. The game wraps it for presentation; tests and
 * (later) the network drive it directly. Fixed step, seeded, deterministic.
 */
export class Match {
  constructor({ seed = 1337, mode = 'full' } = {}) {
    this.player = new Warrior({ name: 'You', accent: 0x8e2a22, position: PLAYER_SPAWN, yaw: 0 });
    this.partner = new Warrior({ name: 'Partner', accent: 0x23407a, position: PARTNER_SPAWN, yaw: Math.PI });
    this.player.opponent = this.partner;
    this.partner.opponent = this.player;
    this.warriors = [this.player, this.partner];
    this.ai = new SparringAI(seed);
    this.ai.setMode(mode);
    this.combat = new CombatSystem(this.player, this.partner);
    /** Everything that happened, in order. Consumers (HUD, effects) drain it. */
    this.events = [];
    this.time = 0;
    this.tickCount = 0;
    this.hitstop = 0;
    this.score = [0, 0];
    this.roundNumber = 1;
    this.roundState = 'fight';
    this.koTimer = 0;
    this.winner = null;
    this._idle = createIntent();
    this._idle.crouch = 0.12;
  }

  /**
   * One fixed simulation step. `samplePlayer(dt)` is only called when the world actually
   * advances, so input edges are never lost during hitstop. Returns false while frozen.
   */
  tick(dt, samplePlayer) {
    this.tickCount++;
    if (this.hitstop > 0) {
      this.hitstop--;
      for (const w of this.warriors) w.freeze();
      return false;
    }
    this.time += dt;
    const playerIntent = samplePlayer ? samplePlayer(dt) : this._idle;
    const partnerIntent = this.ai.sample(dt, this.partner, this.player);
    this.player.tick(dt, playerIntent, this.time);
    this.partner.tick(dt, partnerIntent, this.time + 1.3);
    this._separate();
    this.combat.step(dt);
    this.hitstop = this.combat.takeHitstop();
    this._collectEvents();
    this._rounds(dt);
    return true;
  }

  startRound() {
    this.player.spawn(PLAYER_SPAWN, 0);
    this.partner.spawn(PARTNER_SPAWN, Math.PI);
    this.combat.reset();
    this.ai.reset();
    this.roundNumber++;
    this.roundState = 'fight';
    this.winner = null;
    this.hitstop = 0;
    this.events.push({ type: 'round', number: this.roundNumber });
  }

  /** Reset the score and start over. */
  restart() {
    this.score = [0, 0];
    this.roundNumber = 0;
    this.startRound();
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
    if (this.roundState === 'fight') {
      const pDown = this.player.down;
      const qDown = this.partner.down;
      if (!pDown && !qDown) return;
      this.roundState = 'ko';
      this.koTimer = KO_PAUSE;
      this.winner = pDown && qDown ? null : pDown ? this.partner : this.player;
      if (this.winner) this.score[this.winner === this.player ? 0 : 1]++;
      this.events.push({ type: 'ko', winner: this.winner, round: this.roundNumber });
    } else if (this.roundState === 'ko') {
      this.koTimer -= dt;
      if (this.koTimer <= 0) this.startRound();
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
