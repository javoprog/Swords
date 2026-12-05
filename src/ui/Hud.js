import { PHASE } from '../game/Match.js';
import { Action } from '../warrior/CombatController.js';
import { PRACTICE_MODES } from '../warrior/SparringAI.js';

const CONTROLS = [
  ['Mouse', 'Move the hands — your guard (analog)'],
  ['Wheel', 'Extend or withdraw the guard'],
  ['LMB hold', 'Wind up; move the mouse to pick the side the cut comes from. Raise the hands first for a high cut'],
  ['LMB release', 'Strike — a longer windup cuts harder'],
  ['RMB', 'Feint: abort a windup or a cut that has not yet landed'],
  ['F / MMB', 'Thrust (hold to stay extended)'],
  ['W + attack', 'Lunge: step in with the cut or thrust'],
  ['Wide guard', 'Carry the hands far to a side to stand the blade up as a parry'],
  ['W A S D', 'Footwork — you always square up to your opponent'],
  ['Q / E', 'Lean left / right'],
  ['Space + mouse', 'Lean the torso freely — pull back to void a thrust'],
  ['C (hold)', 'Crouch under high cuts · Shift + wheel sets stance depth'],
  ['1 – 6', 'Practice mode for the partner'],
  ['V', 'Camera: first-person → over-the-shoulder → free orbit (arrows, −/=)'],
  ['B', 'Optics / comfort panel (frees the mouse for the sliders)'],
  ['G · O', 'Local 2P (a second gamepad drives the partner) · AI-vs-AI spectator'],
  ['M', 'Mute / unmute (volume in the B panel)'],
  ['R · H · `', 'Instant rematch · this help · debug view + telemetry'],
  ['Gamepad', 'LS move · RS guard / windup side · RT strike · B feint · X thrust · LT crouch · LB/RB lean'],
];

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
 * DOM overlay: vitals for both fighters, round score, combat callouts, state readout,
 * analog guard pad, controls card, the engage screen and (with the debug view) a
 * combat telemetry log.
 */
export class Hud {
  constructor(root) {
    this.root = root;

    // ---- Vitals & score -------------------------------------------------------------------
    const vitals = el('div', 'hud-vitals', root);
    this.fighters = [this._fighterBlock(vitals, 'You', 'left'), null];
    const round = el('div', 'hud-round', vitals);
    this.roundLabel = el('div', 'hud-round-label', round, 'ROUND 1');
    this.scoreLabel = el('div', 'hud-round-score', round, '0 — 0');
    this.fighters[1] = this._fighterBlock(vitals, 'Partner', 'right');
    this.callout = el('div', 'hud-callout', root);
    this._calloutTimer = 0;
    this.banner = el('div', 'hud-banner hidden', root);
    this.bannerText = el('div', 'hud-banner-text', this.banner);
    this.bannerSub = el('div', 'hud-banner-sub', this.banner);
    this.names = ['You', 'Partner'];

    // ---- State panel ----------------------------------------------------------------------
    const panel = el('div', 'hud-panel hud-state', root);
    el('div', 'hud-title', panel, 'SWORDS');
    el('div', 'hud-sub', panel, 'Step 4 · first-person');
    this.rows = {};
    for (const [key, label] of [
      ['stance', 'Stance'],
      ['action', 'Action'],
      ['tip', 'Tip speed'],
      ['body', 'Posture'],
      ['partner', 'Partner'],
      ['mode', 'Practice'],
      ['match', 'Match'],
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

    // ---- Help card --------------------------------------------------------------------------
    this.help = el('div', 'hud-panel hud-help', root);
    el('div', 'hud-help-title', this.help, 'Controls');
    for (const [k, v] of CONTROLS) {
      const row = el('div', 'hud-help-row', this.help);
      el('kbd', null, row, k);
      el('span', null, row, v);
    }
    const modes = el('div', 'hud-help-modes', this.help);
    PRACTICE_MODES.forEach((m, i) => el('div', null, modes, `${i + 1} · ${m.label} — ${m.hint}`));

    // ---- Telemetry (debug) ------------------------------------------------------------------
    this.telemetry = el('div', 'hud-panel hud-telemetry hidden', root);
    el('div', 'hud-help-title', this.telemetry, 'Combat telemetry');
    this.telemetryPerf = el('div', 'hud-telemetry-perf', this.telemetry, '');
    this.telemetryLive = el('div', 'hud-telemetry-live', this.telemetry, '');
    this.telemetryLog = el('div', 'hud-telemetry-log', this.telemetry);
    this.lines = [];

    // ---- Engage overlay ---------------------------------------------------------------------
    this.overlay = el('div', 'hud-overlay', root);
    const card = el('div', 'hud-overlay-card', this.overlay);
    el('div', 'hud-overlay-title', card, 'SWORDS');
    el('div', 'hud-overlay-text', card, 'Physics- and IK-driven longsword duelling');
    this.engageButton = el('button', 'hud-engage', card, 'Click to take up the sword');
    el('div', 'hud-overlay-hint', card, 'Esc releases the mouse · H controls · V camera · B optics & sound · 1–6 practice modes · G local 2P · O spectate');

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

  /** Engage screen shows whenever the mouse is free — except while a panel needs it. */
  setLocked(locked, suppressOverlay = false) {
    this.overlay.classList.toggle('hidden', locked || suppressOverlay);
  }

  toggleHelp(force) {
    this.help.classList.toggle('hidden', force === undefined ? undefined : !force);
  }

  setTelemetryVisible(visible) {
    this.telemetry.classList.toggle('hidden', !visible);
  }

  /** Fighter names on the vitals bars and in callouts (2P / spectator relabel them). */
  setNames(names) {
    this.names = [...names];
    this.fighters.forEach((f, i) => {
      f.name.textContent = names[i];
    });
  }

  /** Big message in the centre (rounds, K.O., match). Infinity keeps it up until replaced. */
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

  /** Short callout under the score (mode changes, notices). */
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

  /** Turn simulation events into callouts and telemetry lines. */
  onEvent(e, player, match) {
    const name = (w) => this.names[w === player ? 0 : 1];
    const solo = this.names[0] === 'You';
    switch (e.type) {
      case 'clash': {
        const who = name(e.defender);
        this._log(
          `CLASH ${e.speed.toFixed(1)} m/s · ${who} met it on the ${e.defenderContact} · leverage ${pct(e.leverage)} · edge ${pct(e.edgeAlignment)}` +
            (e.double ? ' · double' : '') +
            (e.hitstopMs ? ` · hitstop ${e.hitstopMs} ms` : ''),
        );
        if (e.double) this._say('CLASH', 'neutral');
        else if (e.defender === player) this._say(`PARRIED · ${e.defenderContact} · leverage ${pct(e.leverage)}`, 'good');
        else this._say(`PARRIED BY PARTNER · ${pct(e.leverage)}`, 'warn');
        break;
      }
      case 'bind':
        this._log('BIND — blades in sustained contact');
        this._say('BIND', 'neutral', 0.9);
        break;
      case 'unbind':
        this._log(`bind released after ${Math.round((e.ticks * 1000) / 120)} ms · ${e.control ? `${name(e.control)} held the centre` : 'centre even'}`);
        break;
      case 'hit':
        this._log(
          `HIT ${name(e.target)} · ${e.zone} · ${e.kind} ${e.speed.toFixed(1)} m/s · ${e.kind === 'thrust' ? 'point' : 'edge'} ${pct(e.alignment)} · ${e.damage.toFixed(0)} dmg${e.lethal ? ' · LETHAL' : ''}`,
        );
        if (e.target === player) this._say(`HIT TAKEN · ${e.zone}`, 'bad');
        else this._say(`HIT · ${e.zone} · ${e.damage.toFixed(0)}`, 'good');
        break;
      case 'miss':
        this._log(
          `MISS ${name(e.attacker)} → ${name(e.target)} by ${cm(e.margin)} · ${e.reason}${e.zone ? ` (nearest: ${e.zone})` : ''}`,
        );
        if (e.target === player && e.reason !== 'out of distance' && e.margin < 0.35) this._say(`EVADED · ${e.reason} · ${cm(e.margin)}`, 'good');
        break;
      case 'broken':
        this._log(`${name(e.who)} — posture broken`);
        this._say(e.who === player ? 'POSTURE BROKEN' : 'PARTNER OFF BALANCE', e.who === player ? 'bad' : 'good');
        break;
      case 'ko': {
        this._log(`K.O. — ${e.winner ? `${name(e.winner)} win${e.winner === player && solo ? '' : 's'}` : 'double'} round ${e.round}`);
        const text = !e.winner ? 'DOUBLE KILL' : solo ? (e.winner === player ? 'YOU WIN THE ROUND' : 'YOU FALL') : `${name(e.winner).toUpperCase()} TAKES THE ROUND`;
        this.showBanner(text, 2.6, match ? `${match.score[0]} — ${match.score[1]}` : '');
        break;
      }
      case 'ready':
        this.showBanner(`ROUND ${e.round}`, e.countdown + 0.2, 'ready…');
        break;
      case 'fight':
        this.showBanner('FIGHT', 0.8);
        break;
      case 'match': {
        const won = e.winner === player;
        const text = solo ? (won ? 'VICTORY' : 'DEFEAT') : `${name(e.winner).toUpperCase()} WINS`;
        this._log(`MATCH — ${name(e.winner)} ${e.score[0]}–${e.score[1]}`);
        this.showBanner(text, Infinity, `${e.score[0]} — ${e.score[1]} · R for a rematch`);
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

    // Vitals.
    match.warriors.forEach((w, i) => {
      const f = this.fighters[i];
      f.hpFill.style.width = pct(w.vitals.health / 100);
      f.stFill.style.width = pct(w.vitals.stamina / 100);
      f.st.classList.toggle('broken', w.vitals.broken);
      f.block.classList.toggle('down', w.down);
    });
    this.roundLabel.textContent = match.phase === PHASE.MATCH_OVER ? 'MATCH OVER' : `ROUND ${match.roundNumber}`;
    this.scoreLabel.textContent = `${match.score[0]} — ${match.score[1]}`;
    if (match.phase === PHASE.READY && !this.banner.classList.contains('hidden')) {
      this.bannerSub.textContent = `${Math.max(1, Math.ceil(match.phaseTime))}`;
    }

    this._calloutTimer -= dt;
    if (this._calloutTimer <= 0) this.callout.classList.remove('show');
    if (this._bannerTimer !== undefined) {
      this._bannerTimer -= dt;
      if (this._bannerTimer <= 0) this.banner.classList.add('hidden');
    }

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
      this.rows.partner.textContent = match.control[1] === 'ai' ? match.ai.status : 'second gamepad';
      const mode = PRACTICE_MODES.find((m) => m.id === match.ai.mode);
      this.rows.mode.textContent = `${PRACTICE_MODES.indexOf(mode) + 1} · ${mode.label}`;
      this.modeHint.textContent = `${mode.hint} · keys 1–6`;
      this.rows.match.textContent = `first to ${match.roundsToWin} · ${controlLabel ?? 'vs AI'}`;

      if (debug) {
        if (profiler) this.telemetryPerf.replaceChildren(...profiler.summary().map((l) => el('div', null, null, l)));
        const bind = match.combat.bind;
        const c = match.combat.lastContact;
        const name = (w) => (w === player ? 'you' : 'partner');
        this.telemetryLive.textContent =
          (bind.active
            ? `BIND ${Math.round((bind.ticks * 1000) / 120)} ms · centre: ${bind.control ? name(bind.control) : 'even'} · your leverage ${pct(bind.leverage)}`
            : 'no bind') +
          (c ? ` · last contact: your ${c.kindA} @${pct(c.sA)} vs ${c.kindB} @${pct(c.sB)}` : '') +
          ` · tip ${player.tipSpeed.toFixed(1)} m/s`;
      }
    }
    const charge = ctl.action === Action.CHAMBER ? ctl.charge : ctl.action === Action.STRIKE ? ctl.strike.charge : 0;
    this.chargeBar.style.width = pct(charge);
    this.effortBar.style.width = pct(player.body.effort);

    this._drawPad(ctl, player);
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
