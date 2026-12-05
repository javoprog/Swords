import { Action } from '../warrior/CombatController.js';

const CONTROLS = [
  ['Mouse', 'Move the hands — your guard (analog)'],
  ['Wheel', 'Extend or withdraw the guard'],
  ['LMB hold', 'Wind up; move the mouse to pick the side the cut comes from'],
  ['LMB release', 'Strike — a longer windup cuts harder'],
  ['RMB', 'Feint: abort a windup or a cut that has not yet landed'],
  ['F / MMB', 'Thrust (hold to stay extended)'],
  ['W A S D', 'Footwork — you always square up to your opponent'],
  ['Q / E', 'Lean left / right'],
  ['Space + mouse', 'Lean the torso freely (analog)'],
  ['C (hold)', 'Crouch · Shift + wheel sets stance depth'],
  ['R · P · H · `', 'Reset · pause partner · this help · debug view'],
  ['Gamepad', 'LS move · RS guard / windup side · RT strike · B feint · X thrust · LT crouch · LB/RB lean'],
];

const ACTION_COLORS = {
  [Action.GUARD]: '#cfd6dd',
  [Action.CHAMBER]: '#ffcf5a',
  [Action.STRIKE]: '#ff7a4a',
  [Action.RECOVER]: '#9fb2c4',
  [Action.FEINT]: '#b48cff',
  [Action.THRUST]: '#ff9a5a',
};

function el(tag, className, parent, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
}

/** DOM overlay: state readout, analog guard pad, controls card and the engage screen. */
export class Hud {
  constructor(root) {
    this.root = root;

    // ---- State panel ----------------------------------------------------------------------
    const panel = el('div', 'hud-panel hud-state', root);
    el('div', 'hud-title', panel, 'SWORDS');
    el('div', 'hud-sub', panel, 'Step 1 · foundation');
    this.rows = {};
    for (const [key, label] of [
      ['stance', 'Stance'],
      ['action', 'Action'],
      ['tip', 'Tip speed'],
      ['body', 'Posture'],
      ['partner', 'Partner'],
    ]) {
      const row = el('div', 'hud-row', panel);
      el('span', 'hud-label', row, label);
      this.rows[key] = el('span', 'hud-value', row, '—');
    }
    const bars = el('div', 'hud-bars', panel);
    this.chargeBar = this._bar(bars, 'Windup');
    this.effortBar = this._bar(bars, 'Effort');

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

    // ---- Engage overlay ---------------------------------------------------------------------
    this.overlay = el('div', 'hud-overlay', root);
    const card = el('div', 'hud-overlay-card', this.overlay);
    el('div', 'hud-overlay-title', card, 'SWORDS');
    el('div', 'hud-overlay-text', card, 'Physics- and IK-driven longsword duelling');
    this.engageButton = el('button', 'hud-engage', card, 'Click to take up the sword');
    el('div', 'hud-overlay-hint', card, 'Esc releases the mouse · H toggles the controls');

    this.fps = el('div', 'hud-fps', root);
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._textTimer = 0;
  }

  _bar(parent, label) {
    const wrap = el('div', 'hud-bar', parent);
    el('span', 'hud-bar-label', wrap, label);
    const track = el('div', 'hud-bar-track', wrap);
    return el('div', 'hud-bar-fill', track);
  }

  setLocked(locked) {
    this.overlay.classList.toggle('hidden', locked);
  }

  toggleHelp() {
    this.help.classList.toggle('hidden');
  }

  update(dt, { player, ai, intent }) {
    const ctl = player.controller;

    this._fpsAccum += dt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.5) {
      this.fps.textContent = `${Math.round(this._fpsFrames / this._fpsAccum)} fps`;
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    this._textTimer -= dt;
    if (this._textTimer <= 0) {
      this._textTimer = 0.08;
      this.rows.stance.textContent = ctl.stanceName;
      const committed = ctl.committed ? ' · committed' : '';
      this.rows.action.textContent = ctl.action.toUpperCase() + committed;
      this.rows.action.style.color = ACTION_COLORS[ctl.action];
      this.rows.tip.textContent = `${player.tipSpeed.toFixed(1)} m/s  (peak ${player.peakTipSpeed.toFixed(1)})`;
      const v = player.curr;
      this.rows.body.textContent =
        `crouch ${Math.round(v.crouch * 100)}% · lean ${(v.leanSide * 57.3).toFixed(0)}°/${(v.leanFwd * 57.3).toFixed(0)}°` +
        (intent.bodyMode ? ' · body' : '');
      this.rows.partner.textContent = ai.enabled ? 'sparring' : 'paused';
    }
    const charge = ctl.action === Action.CHAMBER ? ctl.charge : ctl.action === Action.STRIKE ? ctl.strike.charge : 0;
    this.chargeBar.style.width = `${Math.round(charge * 100)}%`;
    this.effortBar.style.width = `${Math.round(player.body.effort * 100)}%`;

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
      // Windup side, with the cut line it will follow and a charge ring.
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
