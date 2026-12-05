import { OUTCOME, PHASE } from '../game/Match.js';
import { Action } from '../warrior/CombatController.js';
import { DIFFICULTY } from '../warrior/SparringAI.js';

export const CONTROLS = Object.freeze([
  ['W A S D', 'Move freely, relative to where you face'],
  ['Shift + W', 'Run — fast, costs stamina, guard carried (no attacks while running)'],
  ['Mouse', 'Move the hands (guard). Push past the edge of the guard to turn · ← → turn too'],
  ['Tab', 'Soft focus on the foe ahead (your body leans toward them; turn away to let go)'],
  ['Wheel', 'Extend or withdraw the guard · Shift + wheel: stance depth'],
  ['LMB hold / release', 'Wind up (mouse picks the side) / strike — a longer windup cuts harder'],
  ['RMB', 'Feint: abort a windup or a cut that has not yet landed'],
  ['F / MMB', 'Thrust (hold to stay extended) · W + attack lunges'],
  ['Q / E · Space + mouse', 'Lean · lean the torso freely (pull back to void a thrust)'],
  ['C (hold)', 'Crouch under high cuts'],
  ['1 – 5 · K', 'Number of enemies (1v1 … 1v5) · difficulty: normal → hard → nightmare'],
  ['V · H', 'Camera: first-person ↔ over-the-shoulder · hide / show all UI'],
  ['R · M · `', 'Restart the fight now · sound on/off · debug view + telemetry'],
  ['Gamepad', 'LS move (L3 run) · RS guard, hard over turns · R3 focus · RT strike · B feint · X thrust · LT crouch'],
]);

const ACTION_COLORS = {
  [Action.GUARD]: '#cfd6dd',
  [Action.CHAMBER]: '#ffcf5a',
  [Action.STRIKE]: '#ff7a4a',
  [Action.RECOVER]: '#9fb2c4',
  [Action.FEINT]: '#b48cff',
  [Action.THRUST]: '#ff9a5a',
  [Action.STAGGER]: '#ff5a5a',
};

const pct = (v) => `${Math.round(v * 100)}%`;
const cm = (m) => `${Math.max(0, m * 100).toFixed(0)} cm`;

function el(tag, className, parent, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
}

/**
 * DOM overlay: your vitals and those of the foe you're fighting, enemies left, combat
 * callouts, state readout, analog guard pad, the engage / pause screen (with the controls)
 * and (with the debug view) a combat telemetry log. `setVisible(false)` hides all of it.
 */
export class Hud {
  constructor(root) {
    this.root = root;
    this.visible = true;

    // ---- Vitals ---------------------------------------------------------------------------
    const vitals = el('div', 'hud-vitals', root);
    this.you = this._fighterBlock(vitals, 'You', 'left');
    const count = el('div', 'hud-round', vitals);
    this.countLabel = el('div', 'hud-round-label', count, 'ENEMIES');
    this.countValue = el('div', 'hud-round-score', count, '5 / 5');
    this.foe = this._fighterBlock(vitals, '—', 'right');
    this.callout = el('div', 'hud-callout', root);
    this._calloutTimer = 0;
    this.banner = el('div', 'hud-banner hidden', root);
    this.bannerText = el('div', 'hud-banner-text', this.banner);
    this.bannerSub = el('div', 'hud-banner-sub', this.banner);

    // ---- State panel ----------------------------------------------------------------------
    const panel = el('div', 'hud-panel hud-state', root);
    el('div', 'hud-title', panel, 'SWORDS');
    el('div', 'hud-sub', panel, 'Step 5 · open battlefield');
    this.rows = {};
    for (const [key, label] of [
      ['stance', 'Stance'],
      ['action', 'Action'],
      ['tip', 'Tip speed'],
      ['body', 'Posture'],
      ['move', 'Moving'],
      ['foe', 'Facing'],
      ['fight', 'Fight'],
    ]) {
      const row = el('div', 'hud-row', panel);
      el('span', 'hud-label', row, label);
      this.rows[key] = el('span', 'hud-value', row, '—');
    }
    const bars = el('div', 'hud-bars', panel);
    this.chargeBar = this._bar(bars, 'Windup');
    this.effortBar = this._bar(bars, 'Effort');
    this.modeHint = el('div', 'hud-mode-hint', panel, '');

    // ---- Guard pad ------------------------------------------------------------------------
    const padWrap = el('div', 'hud-pad', root);
    this.pad = el('canvas', null, padWrap);
    this.pad.width = this.pad.height = 150 * Math.min(2, window.devicePixelRatio || 1);
    this.padCtx = this.pad.getContext('2d');
    el('div', 'hud-pad-label', padWrap, 'guard');

    // ---- Telemetry (debug) ------------------------------------------------------------------
    this.telemetry = el('div', 'hud-panel hud-telemetry hidden', root);
    el('div', 'hud-help-title', this.telemetry, 'Combat telemetry');
    this.telemetryPerf = el('div', 'hud-telemetry-perf', this.telemetry, '');
    this.telemetryLive = el('div', 'hud-telemetry-live', this.telemetry, '');
    this.telemetryLog = el('div', 'hud-telemetry-log', this.telemetry);
    this.lines = [];

    // ---- Engage / pause overlay, with the controls -------------------------------------------
    this.overlay = el('div', 'hud-overlay', root);
    const card = el('div', 'hud-overlay-card', this.overlay);
    el('div', 'hud-overlay-title', card, 'SWORDS');
    el('div', 'hud-overlay-text', card, 'One against five on an open hillside — physics- and IK-driven longsword');
    this.engageButton = el('button', 'hud-engage', card, 'Click to take up the sword');
    const controls = el('div', 'hud-controls', card);
    for (const [k, v] of CONTROLS) {
      const row = el('div', 'hud-help-row', controls);
      el('kbd', null, row, k);
      el('span', null, row, v);
    }
    el('div', 'hud-overlay-hint', card, 'Esc releases the mouse');

    this.fps = el('div', 'hud-fps', root);
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._textTimer = 0;
  }

  _fighterBlock(parent, name, side) {
    const block = el('div', `hud-fighter hud-fighter-${side}`, parent);
    const label = el('div', 'hud-fighter-name', block, name);
    const hp = el('div', 'hud-meter hud-meter-health', block);
    const hpFill = el('div', 'hud-meter-fill', hp);
    const st = el('div', 'hud-meter hud-meter-stamina', block);
    const stFill = el('div', 'hud-meter-fill', st);
    return { block, name: label, hpFill, stFill, st };
  }

  _bar(parent, label) {
    const wrap = el('div', 'hud-bar', parent);
    el('span', 'hud-bar-label', wrap, label);
    const track = el('div', 'hud-bar-track', wrap);
    return el('div', 'hud-bar-fill', track);
  }

  /** Show or hide every HUD element at once (H). Hidden means nothing is drawn at all. */
  setVisible(visible) {
    this.visible = !!visible;
    this.root.classList.toggle('hud-off', !this.visible);
  }

  toggleVisible() {
    this.setVisible(!this.visible);
    return this.visible;
  }

  /** Engage screen shows whenever the mouse is free. */
  setLocked(locked) {
    this.overlay.classList.toggle('hidden', locked);
  }

  setTelemetryVisible(visible) {
    this.telemetry.classList.toggle('hidden', !visible);
  }

  /** Big message in the centre. Infinity keeps it up until replaced. */
  showBanner(text, seconds = 1.6, sub = '') {
    this.bannerText.textContent = text;
    this.bannerSub.textContent = sub;
    this.banner.classList.remove('hidden');
    this._bannerTimer = seconds;
  }

  hideBanner() {
    this.banner.classList.add('hidden');
    this._bannerTimer = undefined;
  }

  /** Short callout under the vitals (mode changes, notices). */
  notify(text, tone = 'neutral', seconds = 1.8) {
    this._say(text, tone, seconds);
  }

  _say(text, tone = 'neutral', seconds = 1.3) {
    this.callout.textContent = text;
    this.callout.className = `hud-callout show tone-${tone}`;
    this._calloutTimer = seconds;
  }

  _log(text) {
    this.lines.unshift(text);
    if (this.lines.length > 9) this.lines.length = 9;
    this.telemetryLog.replaceChildren(...this.lines.map((l) => el('div', null, null, l)));
  }

  /** Turn simulation events into callouts (yours only) and telemetry lines (everyone's). */
  onEvent(e, player, match) {
    const name = (w) => (w === player ? 'you' : w?.name ?? '—');
    const mine = (...ws) => ws.includes(player);
    switch (e.type) {
      case 'clash': {
        this._log(
          `CLASH ${e.speed.toFixed(1)} m/s · ${name(e.defender)} met ${name(e.attacker)} on the ${e.defenderContact} · leverage ${pct(e.leverage)} · edge ${pct(e.edgeAlignment)}` +
            (e.double ? ' · double' : '') +
            (e.hitstopMs ? ` · hitstop ${e.hitstopMs} ms` : ''),
        );
        if (!mine(e.attacker, e.defender)) break;
        if (e.double) this._say('CLASH', 'neutral');
        else if (e.defender === player) this._say(`PARRIED · ${e.defenderContact} · leverage ${pct(e.leverage)}`, 'good');
        else this._say(`PARRIED BY ${name(e.defender).toUpperCase()}`, 'warn');
        break;
      }
      case 'bind':
        this._log('BIND — blades in sustained contact');
        if (match && match.combat.bind.active) this._say('BIND', 'neutral', 0.9);
        break;
      case 'unbind':
        this._log(`bind released after ${Math.round((e.ticks * 1000) / 120)} ms · ${e.control ? `${name(e.control)} held the centre` : 'centre even'}`);
        break;
      case 'hit':
        this._log(
          `HIT ${name(e.attacker)} → ${name(e.target)} · ${e.zone} · ${e.kind} ${e.speed.toFixed(1)} m/s · ${e.kind === 'thrust' ? 'point' : 'edge'} ${pct(e.alignment)} · ${e.damage.toFixed(0)} dmg${e.lethal ? ' · LETHAL' : ''}`,
        );
        if (e.target === player) this._say(`HIT TAKEN · ${e.zone} · ${name(e.attacker)}`, 'bad');
        else if (e.attacker === player) this._say(`HIT · ${e.zone} · ${e.damage.toFixed(0)}`, 'good');
        break;
      case 'miss':
        this._log(`MISS ${name(e.attacker)} → ${name(e.target)} by ${cm(e.margin)} · ${e.reason}${e.zone ? ` (nearest: ${e.zone})` : ''}`);
        if (e.target === player && e.reason !== 'out of distance' && e.margin < 0.35) this._say(`EVADED · ${e.reason} · ${cm(e.margin)}`, 'good');
        break;
      case 'broken':
        this._log(`${name(e.who)} — posture broken`);
        if (e.who === player) this._say('POSTURE BROKEN', 'bad');
        else if (player.opponent === e.who) this._say(`${name(e.who).toUpperCase()} OFF BALANCE`, 'good');
        break;
      case 'down':
        this._log(`${name(e.who)} down`);
        if (e.who !== player && match) {
          const left = match.enemiesLeft;
          this._say(left > 0 ? `${name(e.who).toUpperCase()} FALLS · ${left} LEFT` : `${name(e.who).toUpperCase()} FALLS`, 'good', 1.6);
        }
        break;
      case 'focus':
        if (e.who !== player) break;
        this._say(e.target ? `FOCUS · ${name(e.target)}` : e.lost ? 'FOCUS LOST' : 'FOCUS RELEASED', 'neutral', 0.9);
        break;
      case 'fight':
        this.showBanner('FIGHT', 1.0, `1 v ${e.enemies}`);
        this._log(`fight ${e.encounter} — 1 v ${e.enemies}`);
        break;
      case 'over': {
        const won = e.outcome === OUTCOME.VICTORY;
        this._log(`${won ? 'VICTORY' : 'DEFEAT'} after ${e.duration.toFixed(1)} s · ${e.felled} felled`);
        this.showBanner(won ? 'VICTORY' : 'YOU FALL', Infinity, '');
        break;
      }
      default:
        break;
    }
  }

  update(dt, { match, intent, debug, profiler, controlLabel }) {
    const player = match.player;
    const ctl = player.controller;

    this._fpsAccum += dt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.5) {
      this.fps.textContent = `${Math.round(this._fpsFrames / this._fpsAccum)} fps`;
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    // Vitals: you, and whoever you are fighting (your focus, or the nearest foe).
    const foe = player.focus ?? player.opponent ?? match.fighters.find((w, i) => i > 0 && !w.down) ?? match.fighters[1];
    this._vitals(this.you, player);
    this._vitals(this.foe, foe);
    this.foe.name.textContent = foe ? `${foe.name}${player.focus === foe ? ' · focus' : ''}` : '—';
    this.countValue.textContent = `${match.enemiesLeft} / ${match.enemyCount}`;

    if (match.phase === PHASE.OVER && !this.banner.classList.contains('hidden')) {
      const left = Math.max(0, match.phaseTime);
      this.bannerSub.textContent = match.autoRestart ? `again in ${Math.ceil(left)} · R now` : 'R to fight again';
    }

    this._calloutTimer -= dt;
    if (this._calloutTimer <= 0) this.callout.classList.remove('show');
    if (this._bannerTimer !== undefined) {
      this._bannerTimer -= dt;
      if (this._bannerTimer <= 0) this.banner.classList.add('hidden');
    }
    if (match.phase === PHASE.FIGHT && this._bannerTimer === Infinity) this.hideBanner();

    this._textTimer -= dt;
    if (this._textTimer <= 0) {
      this._textTimer = 0.08;
      this.rows.stance.textContent = player.down ? 'Down' : ctl.stanceName;
      const committed = ctl.committed ? ' · committed' : '';
      this.rows.action.textContent = (player.down ? 'DOWN' : ctl.action.toUpperCase()) + committed;
      this.rows.action.style.color = ACTION_COLORS[ctl.action];
      this.rows.tip.textContent = `${player.tipSpeed.toFixed(1)} m/s  (peak ${player.peakTipSpeed.toFixed(1)})`;
      const v = player.curr;
      this.rows.body.textContent =
        `crouch ${Math.round(v.crouch * 100)}% · lean ${(v.leanSide * 57.3).toFixed(0)}°/${(v.leanFwd * 57.3).toFixed(0)}°` +
        (intent.bodyMode ? ' · body' : '');
      const speed = Math.hypot(player.velocity.x, player.velocity.z);
      this.rows.move.textContent = `${player.sprinting ? 'running' : speed > 0.15 ? 'walking' : 'standing'} · ${speed.toFixed(1)} m/s`;
      this.rows.foe.textContent = foe && !foe.down ? `${foe.name} · ${player.distanceTo(foe).toFixed(1)} m${player.focus ? ' · focus' : ''}` : '—';
      const tier = DIFFICULTY[match.difficulty];
      this.rows.fight.textContent = `1 v ${match.enemyCount} · ${tier.label} · #${match.encounter}${controlLabel ? ` · ${controlLabel}` : ''}`;
      const ai = match.ais[match.fighters.indexOf(foe)];
      this.modeHint.textContent = foe && ai ? `${foe.name}: ${ai.status}` : '';

      if (debug) {
        if (profiler) this.telemetryPerf.replaceChildren(...profiler.summary().map((l) => el('div', null, null, l)));
        const combat = match.combat;
        const bind = combat.bind;
        const c = combat.lastContact;
        this.telemetryLive.textContent =
          (bind.active
            ? `BIND ${Math.round((bind.ticks * 1000) / 120)} ms · centre: ${bind.control ? (bind.control === player ? 'you' : bind.control.name) : 'even'} · leverage ${pct(bind.leverage)}`
            : 'no bind') +
          (c ? ` · last contact: ${c.kindA} @${pct(c.sA)} vs ${c.kindB} @${pct(c.sB)}` : '') +
          ` · tip ${player.tipSpeed.toFixed(1)} m/s`;
      }
    }
    const charge = ctl.action === Action.CHAMBER ? ctl.charge : ctl.action === Action.STRIKE ? ctl.strike.charge : 0;
    this.chargeBar.style.width = pct(charge);
    this.effortBar.style.width = pct(player.body.effort);

    if (this.visible) this._drawPad(ctl, player);
  }

  _vitals(f, w) {
    if (!w) return;
    f.hpFill.style.width = pct(w.vitals.health / 100);
    f.stFill.style.width = pct(w.vitals.stamina / 100);
    f.st.classList.toggle('broken', w.vitals.broken);
    f.block.classList.toggle('down', w.down);
  }

  _drawPad(ctl, player) {
    const ctx = this.padCtx;
    const size = this.pad.width;
    const c = size / 2;
    const r = size * 0.4;
    ctx.clearRect(0, 0, size, size);

    ctx.lineWidth = size / 150;
    ctx.strokeStyle = 'rgba(230,225,210,0.35)';
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(230,225,210,0.15)';
    ctx.beginPath();
    ctx.moveTo(c - r, c);
    ctx.lineTo(c + r, c);
    ctx.moveTo(c, c - r);
    ctx.lineTo(c, c + r);
    ctx.stroke();
    // Beyond these lines a wide guard stands the blade up as a displacement.
    ctx.setLineDash([size / 60, size / 60]);
    ctx.strokeStyle = 'rgba(140,200,255,0.22)';
    ctx.beginPath();
    for (const s of [-1, 1]) {
      const x = c + s * r * 0.35;
      const h = Math.sqrt(1 - 0.35 * 0.35) * r;
      ctx.moveTo(x, c - h);
      ctx.lineTo(x, c + h);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Turning: the hands pushed past the edge of the guard.
    const turn = ctl.turnOverflow;
    if (Math.abs(turn) > 1e-4) {
      ctx.strokeStyle = 'rgba(140,200,255,0.8)';
      ctx.lineWidth = size / 45;
      ctx.beginPath();
      const mid = turn > 0 ? 0 : Math.PI;
      ctx.arc(c, c, r + size * 0.03, mid - 0.5, mid + 0.5);
      ctx.stroke();
    }

    // Guard position (dot grows with extension).
    const gx = c + ctl.guard.x * r;
    const gy = c - ctl.guard.y * r;
    ctx.fillStyle = 'rgba(240,236,225,0.9)';
    ctx.beginPath();
    ctx.arc(gx, gy, size * (0.025 + 0.02 * ctl.extension), 0, Math.PI * 2);
    ctx.fill();

    // Lean marker.
    const lean = player.curr;
    ctx.strokeStyle = 'rgba(120,200,255,0.6)';
    ctx.lineWidth = size / 150;
    ctx.strokeRect(c + lean.leanSide * r * 1.6 - size * 0.02, c - lean.leanFwd * r * 0.9 - size * 0.02, size * 0.04, size * 0.04);

    const arrow = (x0, y0, x1, y1, color, width) => {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      const a = Math.atan2(y1 - y0, x1 - x0);
      const h = size * 0.06;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - h * Math.cos(a - 0.45), y1 - h * Math.sin(a - 0.45));
      ctx.lineTo(x1 - h * Math.cos(a + 0.45), y1 - h * Math.sin(a + 0.45));
      ctx.closePath();
      ctx.fill();
    };

    if (ctl.action === Action.CHAMBER) {
      const d = ctl.chamberDir;
      arrow(c + d.x * r, c - d.y * r, c - d.x * r * 0.75, c + d.y * r * 0.75, 'rgba(255,207,90,0.85)', size / 60);
      ctx.strokeStyle = 'rgba(255,207,90,0.9)';
      ctx.lineWidth = size / 40;
      ctx.beginPath();
      ctx.arc(c, c, r + size * 0.04, -Math.PI / 2, -Math.PI / 2 + ctl.charge * Math.PI * 2);
      ctx.stroke();
    } else if (ctl.action === Action.STRIKE) {
      const d = ctl.strike.dir;
      const color = ctl.committed ? 'rgba(255,122,74,0.95)' : 'rgba(180,140,255,0.9)';
      arrow(c + d.x * r, c - d.y * r, c - d.x * r * 0.75, c + d.y * r * 0.75, color, size / 45);
    }
  }
}
