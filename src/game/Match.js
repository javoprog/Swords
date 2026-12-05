import { Vector3 } from 'three';
import { CombatSystem } from '../combat/CombatSystem.js';
import { createIntent } from '../core/intent.js';
import { closestSegmentSegment, createClosest } from '../physics/collision.js';
import { DIFFICULTY, SparringAI } from '../warrior/SparringAI.js';
import { Warrior } from '../warrior/Warrior.js';
import { WORLD_TERRAIN } from '../world/terrain.js';

export const SIM_RATE = 120; // Hz
export const PLAYER_SPAWN = new Vector3(0, 0, 2.2);
export const PARTNER_SPAWN = new Vector3(0, 0, -2.2);
export const DEFAULT_ENEMIES = 5;
export const MAX_ENEMIES = 6;
export const RESTART_DELAY = 3.5; // s after the fight is decided before it starts over
export const DEFAULT_DIFFICULTY = 'hard';
const MIN_SEPARATION = 0.85; // m between standing fighters' centres

/**
 * Encounter flow — no rounds, no score:
 *
 *   FIGHT ──the player falls, or every enemy does──▶ OVER ──RESTART_DELAY──▶ FIGHT (fresh)
 *
 * `restart()` (R) starts the same encounter over at any moment.
 */
export const PHASE = Object.freeze({ FIGHT: 'fight', OVER: 'over' });
export const OUTCOME = Object.freeze({ VICTORY: 'victory', DEFEAT: 'defeat' });

/** Who drives each fighter: a local/remote input source, or the AI. */
export const CONTROL = Object.freeze({ HUMAN: 'human', AI: 'ai' });

/** Soft focus (Tab): who can be focused, and when it lets go by itself. */
export const FOCUS = Object.freeze({
  range: 14, // m
  cone: Math.cos((55 * Math.PI) / 180), // must be within ±55° of where you face
  release: 18, // m: lost beyond this
  turnAway: Math.cos((85 * Math.PI) / 180), // turning further away than this releases it
});

const ENEMY_NAMES = ['Ansgar', 'Bertolf', 'Conrad', 'Dietmar', 'Eckhart', 'Folkmar'];
const ENEMY_ACCENTS = [0x23407a, 0x2f6b3a, 0x7a5a1c, 0x5a2d73, 0x1f6366, 0x6b6b6b];
const TRUNK_BOXES = [0, 2, 3, 4, 5]; // head, chestL, chestR, abdomen, pelvis
const _closest = createClosest();
const _spawn = new Vector3();

/** Spawn mark of fighter `index` when there are `enemies` enemies. */
export function spawnPoint(index, enemies, out = new Vector3()) {
  if (index === 0) {
    out.copy(PLAYER_SPAWN);
    return 0;
  }
  if (enemies === 1) {
    out.copy(PARTNER_SPAWN);
    return Math.PI;
  }
  // A loose arc ahead of the player, alternating near and far ranks.
  const k = index - 1;
  const a = (k / (enemies - 1) - 0.5) * 1.9;
  const dist = 6.2 + (k % 2) * 1.4;
  out.set(PLAYER_SPAWN.x + Math.sin(a) * dist, 0, PLAYER_SPAWN.z - Math.cos(a) * dist);
  return Math.PI - a;
}

/**
 * The whole simulation, with no rendering: every fighter (index 0 is the player, then the
 * enemies), their AIs, one combat system per pair of fighters (allies' steel collides but
 * doesn't wound), hitstop, soft focus, the pack's attack tokens and flank slots, and the
 * encounter flow. The game wraps it for presentation; tests, replays and (later) the
 * network drive it directly. Fixed step, seeded, deterministic — `createSnapshot` /
 * `applySnapshot` (src/net/serialization.js) capture all of it.
 */
export class Match {
  constructor({
    seed = 1337,
    mode = 'full',
    enemies = DEFAULT_ENEMIES,
    difficulty = DEFAULT_DIFFICULTY,
    terrain = WORLD_TERRAIN,
    control = [],
    lockOn = false,
    autoRestart = true,
    restartDelay = RESTART_DELAY,
  } = {}) {
    const n = Math.max(1, Math.min(MAX_ENEMIES, Math.round(enemies)));
    this.seed = seed;
    this.enemyCount = n;
    this.terrain = terrain;
    this.difficulty = DIFFICULTY[difficulty] ? difficulty : DEFAULT_DIFFICULTY;
    /** Square the player up to their opponent automatically (old duel behaviour). */
    this.lockOn = lockOn;
    this.autoRestart = autoRestart;
    this.restartDelay = restartDelay;

    this.fighters = [];
    this.teams = [];
    for (let i = 0; i <= n; i++) {
      const yaw = spawnPoint(i, n, _spawn);
      const name = i === 0 ? 'You' : n === 1 ? 'Partner' : ENEMY_NAMES[(i - 1) % ENEMY_NAMES.length];
      const accent = i === 0 ? 0x8e2a22 : ENEMY_ACCENTS[(i - 1) % ENEMY_ACCENTS.length];
      this.fighters.push(new Warrior({ name, accent, position: _spawn, yaw, terrain, seed: seed * 31 + i * 977 }));
      this.teams.push(i === 0 ? 0 : 1);
    }
    /** Same array (older name). */
    this.warriors = this.fighters;
    this.player = this.fighters[0];
    this.partner = this.fighters[1];

    // One AI per fighter (the player's takes over in spectator mode). Different seeds so
    // they don't mirror each other; enemy 1 keeps the old partner's seed.
    this.ais = this.fighters.map((_, i) => new SparringAI(i === 0 ? seed + 7919 : seed + (i - 1) * 104729, this.difficulty));
    for (const ai of this.ais) ai.setMode(mode);
    this.control = this.fighters.map((_, i) => control[i] ?? (i === 0 ? CONTROL.HUMAN : CONTROL.AI));
    this._applyControl();

    // Every pair of fighters: steel always collides; only foes wound each other.
    this.pairs = [];
    this._pairIndex = new Map();
    for (let i = 0; i < this.fighters.length; i++) {
      for (let j = i + 1; j < this.fighters.length; j++) {
        const foes = this.teams[i] !== this.teams[j];
        this._pairIndex.set(i * 16 + j, this.pairs.length);
        this.pairs.push(new CombatSystem(this.fighters[i], this.fighters[j], { bodyHits: foes }));
      }
    }
    this._ctx = this.fighters.map(() => ({ allies: [], slot: null, mayAttack: true, bind: null }));
    this._intents = this.fighters.map(() => null);

    /** Everything that happened, in order. Consumers (HUD, effects, audio) drain it. */
    this.events = [];
    this.time = 0;
    this.tickCount = 0;
    this.hitstop = 0;
    this.encounter = 0;
    this.phase = PHASE.FIGHT;
    this.phaseTime = 0;
    this.outcome = null;
    this.startedAt = 0;
    this._idle = createIntent();
    this._idle.crouch = 0.12;
    this._begin();
  }

  get enemies() {
    return this.fighters.slice(1);
  }

  /** Enemies still standing. */
  get enemiesLeft() {
    let left = 0;
    for (let i = 1; i < this.fighters.length; i++) if (!this.fighters[i].down) left++;
    return left;
  }

  /** The first enemy's AI (practice modes, HUD status). */
  get ai() {
    return this.ais[1];
  }

  /** The combat pair the player is most engaged in (binds and steel for HUD and sound). */
  get combat() {
    const p = this.player;
    let best = null;
    for (const pair of this.pairs) {
      if (!pair.fighters.includes(p)) continue;
      if (pair.bind.active) return pair;
      if (pair.fighters.includes(p.opponent)) best = pair;
    }
    return best ?? this.pairs[0];
  }

  /** The combat system between two fighters. */
  pairBetween(a, b) {
    const i = this.fighters.indexOf(a);
    const j = this.fighters.indexOf(b);
    if (i < 0 || j < 0 || i === j) return null;
    return this.pairs[this._pairIndex.get(Math.min(i, j) * 16 + Math.max(i, j))];
  }

  setMode(id) {
    for (const ai of this.ais) ai.setMode(id);
  }

  setDifficulty(id) {
    if (!DIFFICULTY[id]) return;
    this.difficulty = id;
    for (const ai of this.ais) ai.setDifficulty(id);
  }

  /** Hand fighter `index` (0 = player) to a human input source or the AI. */
  setControl(index, who) {
    if (this.control[index] === who) return;
    this.control[index] = who;
    if (who === CONTROL.AI) this.ais[index].reset();
    this._applyControl();
  }

  _applyControl() {
    this.fighters.forEach((w, i) => {
      w.autoFace = this.control[i] !== CONTROL.HUMAN || this.lockOn;
      if (w.autoFace) w.focus = null;
    });
  }

  /**
   * One fixed simulation step. Fighter i's intent comes from samplers[i] when it is
   * human-controlled (the player's falls back to an idle guard when none is given), or from
   * its AI. Samplers are only called when the world actually advances, so input edges are
   * never lost during hitstop. Returns false while frozen.
   */
  tick(dt, ...samplers) {
    this.tickCount++;
    if (this.hitstop > 0) {
      this.hitstop--;
      for (const w of this.fighters) w.freeze();
      return false;
    }
    this.time += dt;
    this._direct();
    const fighters = this.fighters;
    for (let i = 0; i < fighters.length; i++) this._intents[i] = this._intent(i, dt, samplers[i]);
    for (let i = 0; i < fighters.length; i++) if (this._intents[i].focus) this.toggleFocus(i);
    for (let i = 0; i < fighters.length; i++) fighters[i].tick(dt, this._intents[i], this.time + i * 1.3);
    this._separate();
    let hitstop = 0;
    for (const pair of this.pairs) {
      pair.step(dt);
      const h = pair.takeHitstop();
      if (pair.bodyHits) hitstop = Math.max(hitstop, h);
    }
    this.hitstop = hitstop;
    this._collectEvents();
    this._flow(dt);
    return true;
  }

  _intent(i, dt, sampler) {
    if (this.control[i] === CONTROL.HUMAN) return sampler ? sampler(dt) : this._idle;
    const self = this.fighters[i];
    return this.ais[i].sample(dt, self, self.opponent, this._ctx[i]);
  }

  /**
   * Targets, flank slots and attack tokens. AI fighters each fight the nearest foe (in
   * 1v5, all of them the player) from evenly spread bearings around it, and only a few
   * (by difficulty) may attack at once — preferring the ones on the target's flanks. A
   * free player fights their focus, or else whoever is nearest.
   */
  _direct() {
    const fighters = this.fighters;
    for (let i = 0; i < fighters.length; i++) {
      const w = fighters[i];
      if (w.down) continue;
      if (w.focus && (w.focus.down || w.distanceTo(w.focus) > FOCUS.release || this._facing(w, w.focus) < FOCUS.turnAway)) {
        this.events.push({ type: 'focus', who: w, target: null, lost: true });
        w.focus = null;
      }
      const keep = this.control[i] === CONTROL.AI && w.opponent && !w.opponent.down && this.teams[fighters.indexOf(w.opponent)] !== this.teams[i];
      w.opponent = w.focus ?? (keep ? w.opponent : this._nearestFoe(i));
    }

    // Each AI's context is rebuilt from scratch every tick (so it is pure derived state).
    for (const ctx of this._ctx) {
      ctx.allies.length = 0;
      ctx.slot = null;
      ctx.mayAttack = true;
      ctx.bind = null;
    }

    // Group the AI attackers by target.
    const tokens = DIFFICULTY[this.difficulty].tokens;
    for (let t = 0; t < fighters.length; t++) {
      const target = fighters[t];
      const pack = [];
      for (let i = 0; i < fighters.length; i++) {
        const w = fighters[i];
        if (i === t || w.down || this.control[i] !== CONTROL.AI || w.opponent !== target) continue;
        pack.push(i);
      }
      if (pack.length === 0) continue;
      const front = target.curr.yaw;
      const frontBearing = Math.atan2(-Math.sin(front), -Math.cos(front));
      const rel = (i) => {
        const p = fighters[i].curr.rootPos;
        const o = target.curr.rootPos;
        return wrap(Math.atan2(p.x - o.x, p.z - o.z) - frontBearing);
      };
      pack.sort((a, b) => rel(a) - rel(b) || a - b);
      const n = pack.length;
      const spread = n > 1 ? Math.min((2 * Math.PI * (n - 1)) / n, (n - 1) * 1.15) : 0;
      let holders = 0;
      for (const i of pack) if (this.ais[i].attacking) holders++;
      // Free tokens go to whoever is readiest — flankers first.
      const free = pack
        .filter((i) => !this.ais[i].attacking)
        .map((i) => ({ i, score: this.ais[i].attackTimer - (Math.abs(rel(i)) > 0.9 ? 0.8 : 0) }))
        .sort((a, b) => a.score - b.score || a.i - b.i);
      const granted = new Set(free.slice(0, Math.max(0, tokens - holders)).map((f) => f.i));
      pack.forEach((i, k) => {
        const ctx = this._ctx[i];
        ctx.slot = n > 1 ? wrap(frontBearing + (n > 1 ? -spread / 2 + (spread * k) / (n - 1) : 0)) : null;
        ctx.mayAttack = n === 1 || this.ais[i].attacking || granted.has(i);
        ctx.allies = this._allies(i);
        ctx.bind = this.pairBetween(fighters[i], target)?.bind ?? null;
      });
    }
  }

  _allies(i) {
    const out = this._ctx[i].allies;
    out.length = 0;
    for (let j = 0; j < this.fighters.length; j++) if (j !== i && this.teams[j] === this.teams[i]) out.push(this.fighters[j]);
    return out;
  }

  _nearestFoe(i) {
    const w = this.fighters[i];
    let best = null;
    let bestD = Infinity;
    for (let j = 0; j < this.fighters.length; j++) {
      const o = this.fighters[j];
      if (o.down || this.teams[j] === this.teams[i]) continue;
      const d = w.distanceTo(o);
      if (d < bestD) {
        bestD = d;
        best = o;
      }
    }
    return best;
  }

  /** Cosine of the angle between where `w` faces and the direction to `o`. */
  _facing(w, o) {
    const p = w.curr;
    const dx = o.curr.rootPos.x - p.rootPos.x;
    const dz = o.curr.rootPos.z - p.rootPos.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-6) return 1;
    return (-Math.sin(p.yaw) * dx - Math.cos(p.yaw) * dz) / d;
  }

  /**
   * Soft focus (Tab): take the foe nearest the centre of view within reach, or let go.
   * The body then turns toward it gently; nothing is locked — turning away releases it.
   */
  toggleFocus(i) {
    const w = this.fighters[i];
    if (w.down || w.autoFace) return;
    if (w.focus) {
      w.focus = null;
      this.events.push({ type: 'focus', who: w, target: null });
      return;
    }
    let best = null;
    let bestScore = Infinity;
    for (let j = 0; j < this.fighters.length; j++) {
      const o = this.fighters[j];
      if (o.down || this.teams[j] === this.teams[i]) continue;
      const d = w.distanceTo(o);
      const c = this._facing(w, o);
      if (d > FOCUS.range || c < FOCUS.cone) continue;
      const score = d * (1.6 - c);
      if (score < bestScore) {
        bestScore = score;
        best = o;
      }
    }
    w.focus = best;
    this.events.push({ type: 'focus', who: w, target: best });
  }

  /** Back to the start: everyone on their marks, fresh, the fight on at once. */
  restart() {
    this.fighters.forEach((w, i) => {
      const yaw = spawnPoint(i, this.enemyCount, _spawn);
      w.spawn(_spawn, yaw);
    });
    for (const pair of this.pairs) pair.reset();
    for (const ai of this.ais) ai.reset();
    this.hitstop = 0;
    this._begin();
  }

  /** Older names for restart(). */
  rematch() {
    this.restart();
  }

  _begin() {
    this.encounter++;
    this.phase = PHASE.FIGHT;
    this.phaseTime = 0;
    this.outcome = null;
    this.startedAt = this.time;
    for (const w of this.fighters) w.opponent = null;
    this._direct();
    this.events.push({ type: 'fight', encounter: this.encounter, enemies: this.enemyCount });
  }

  _collectEvents() {
    for (const pair of this.pairs) {
      for (const e of pair.events) this.events.push(e);
      pair.events.length = 0;
    }
    for (const w of this.fighters) {
      for (const e of w.events) this.events.push(e);
      w.events.length = 0;
    }
  }

  _flow(dt) {
    if (this.phase === PHASE.FIGHT) {
      const lost = this.player.down;
      const won = this.enemiesLeft === 0;
      if (!lost && !won) return;
      this.phase = PHASE.OVER;
      this.outcome = lost ? OUTCOME.DEFEAT : OUTCOME.VICTORY;
      this.phaseTime = this.restartDelay;
      this.events.push({
        type: 'over',
        outcome: this.outcome,
        encounter: this.encounter,
        felled: this.enemyCount - this.enemiesLeft,
        duration: this.time - this.startedAt,
      });
      return;
    }
    if (!this.autoRestart) return;
    this.phaseTime -= dt;
    if (this.phaseTime <= 1e-9) this.restart();
  }

  /**
   * Standing fighters can't occupy the same ground: their centres keep apart, and at
   * grappling distance their trunks (helm, breastplate, belly, hips) are pushed apart too,
   * so leaning bodies never sink into each other.
   */
  _separate() {
    const f = this.fighters;
    for (let i = 0; i < f.length; i++) {
      if (f[i].down) continue;
      for (let j = i + 1; j < f.length; j++) {
        if (f[j].down) continue;
        const a = f[i].curr.rootPos;
        const b = f[j].curr.rootPos;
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
        if (d < 1.6) this._trunks(f[i], f[j]);
      }
    }
  }

  _trunks(A, B) {
    let pen = 0;
    let nx = 0;
    let nz = 0;
    for (const ia of TRUNK_BOXES) {
      const ba = A.hitboxes.boxes[ia];
      for (const ib of TRUNK_BOXES) {
        const bb = B.hitboxes.boxes[ib];
        const d2 = closestSegmentSegment(ba.currA, ba.currB, bb.currA, bb.currB, _closest);
        const R = ba.r + bb.r;
        if (d2 >= R * R) continue;
        const d = Math.sqrt(d2);
        if (R - d <= pen) continue;
        const hx = _closest.c2.x - _closest.c1.x;
        const hz = _closest.c2.z - _closest.c1.z;
        const h = Math.hypot(hx, hz);
        if (h < 1e-5) continue;
        pen = R - d;
        nx = hx / h;
        nz = hz / h;
      }
    }
    if (pen <= 0) return;
    const half = pen / 2;
    A.curr.rootPos.x -= nx * half;
    A.curr.rootPos.z -= nz * half;
    B.curr.rootPos.x += nx * half;
    B.curr.rootPos.z += nz * half;
    // Inelastic: stop closing on each other.
    const vn = (B.velocity.x - A.velocity.x) * nx + (B.velocity.z - A.velocity.z) * nz;
    if (vn < 0) {
      A.velocity.x += nx * vn * 0.5;
      A.velocity.z += nz * vn * 0.5;
      B.velocity.x -= nx * vn * 0.5;
      B.velocity.z -= nz * vn * 0.5;
    }
  }
}

function wrap(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
