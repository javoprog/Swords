/**
 * Raw device state: keyboard, pointer-locked mouse and up to four standard-mapping
 * gamepads (one per local player).
 *
 * Deltas and button edges accumulate until they are drained: `consume()` for keyboard and
 * mouse, `consumePad()` for a pad's edges. The simulation drains once per fixed tick, so
 * nothing is lost when a frame runs zero ticks (or a hitstop tick samples nobody) and
 * nothing is double-counted when it runs several.
 */

// Keys whose browser default (scrolling, find-as-you-type…) must never fire mid-fight.
const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'KeyF', 'KeyR', 'KeyP', 'KeyH', 'KeyV', 'KeyK',
  'Space', 'ShiftLeft', 'ShiftRight', 'Backquote', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

const GP_BUTTONS = 17;
const MAX_PADS = 4;

function createPadState() {
  return {
    connected: false,
    /** Moved a stick or pressed something since the last drain. */
    active: false,
    axes: [0, 0, 0, 0],
    lt: 0,
    rt: 0,
    buttons: new Array(GP_BUTTONS).fill(false),
    edges: new Array(GP_BUTTONS).fill(false),
  };
}

export class Input {
  constructor(element) {
    this.element = element;
    this.keys = new Set();
    this.keyEdges = new Set();
    this.buttons = [false, false, false];
    this.buttonEdges = [false, false, false];
    this.dx = 0;
    this.dy = 0;
    this.wheel = 0;
    this.locked = false;
    this.lastDevice = 'mouse';
    /** Connected pads in connection order: pads[0] is the first player's, pads[1] the second's. */
    this.pads = Array.from({ length: MAX_PADS }, createPadState);
    this._keyHandlers = new Map();
    this._lockHandlers = [];

    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
    this._onMouseMove = this._onMouseMove.bind(this);
    this._onMouseDown = this._onMouseDown.bind(this);
    this._onMouseUp = this._onMouseUp.bind(this);
    this._onWheel = this._onWheel.bind(this);
    this._onBlur = this._onBlur.bind(this);
    this._onLockChange = this._onLockChange.bind(this);
    this._onContextMenu = (e) => e.preventDefault();

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    document.addEventListener('mousemove', this._onMouseMove);
    document.addEventListener('mousedown', this._onMouseDown);
    document.addEventListener('mouseup', this._onMouseUp);
    document.addEventListener('pointerlockchange', this._onLockChange);
    element.addEventListener('wheel', this._onWheel, { passive: false });
    element.addEventListener('contextmenu', this._onContextMenu);
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    document.removeEventListener('mousemove', this._onMouseMove);
    document.removeEventListener('mousedown', this._onMouseDown);
    document.removeEventListener('mouseup', this._onMouseUp);
    document.removeEventListener('pointerlockchange', this._onLockChange);
    this.element.removeEventListener('wheel', this._onWheel);
    this.element.removeEventListener('contextmenu', this._onContextMenu);
  }

  /** Immediate (non-simulation) key callback, e.g. UI toggles. */
  onKey(code, handler) {
    this._keyHandlers.set(code, handler);
  }

  onLockChange(handler) {
    this._lockHandlers.push(handler);
  }

  requestLock() {
    const el = this.element;
    if (!el.requestPointerLock) return;
    try {
      // Raw, unaccelerated deltas where supported: hand motion should map 1:1 to mouse motion.
      const result = el.requestPointerLock({ unadjustedMovement: true });
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          const fallback = el.requestPointerLock();
          if (fallback && typeof fallback.catch === 'function') fallback.catch(() => {});
        });
      }
    } catch {
      el.requestPointerLock();
    }
  }

  isDown(code) {
    return this.keys.has(code);
  }

  _onKeyDown(e) {
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    this.keyEdges.add(e.code);
    this.lastDevice = 'mouse';
    const handler = this._keyHandlers.get(e.code);
    if (handler) handler(e);
  }

  _onKeyUp(e) {
    this.keys.delete(e.code);
  }

  _onMouseMove(e) {
    if (!this.locked) return;
    this.dx += e.movementX;
    this.dy += e.movementY;
    if (e.movementX || e.movementY) this.lastDevice = 'mouse';
  }

  _onMouseDown(e) {
    if (!this.locked || e.button > 2) return;
    e.preventDefault();
    this.buttons[e.button] = true;
    this.buttonEdges[e.button] = true;
    this.lastDevice = 'mouse';
  }

  _onMouseUp(e) {
    if (e.button > 2) return;
    this.buttons[e.button] = false;
  }

  _onWheel(e) {
    e.preventDefault();
    if (!this.locked) return;
    const scale = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    // Shift+wheel arrives as horizontal scroll in Chromium; treat both axes as one wheel.
    this.wheel += (e.deltaY || e.deltaX) * scale;
  }

  _onBlur() {
    this.keys.clear();
    this.buttons.fill(false);
  }

  _onLockChange() {
    this.locked = document.pointerLockElement === this.element;
    if (!this.locked) this.buttons.fill(false);
    for (const handler of this._lockHandlers) handler(this.locked);
  }

  /** The first pad (kept for single-player callers). */
  get gamepad() {
    return this.pads[0];
  }

  get padCount() {
    return this.pads.filter((p) => p.connected).length;
  }

  /**
   * Read every connected pad. Call once per frame (or tick); button edges stay latched
   * until the pad's owner drains them with consumePad().
   */
  pollPads() {
    const raw = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    let slot = 0;
    for (const pad of raw) {
      if (!pad || !pad.connected || slot >= MAX_PADS) continue;
      const gp = this.pads[slot++];
      gp.connected = true;
      for (let i = 0; i < 4; i++) gp.axes[i] = pad.axes[i] ?? 0;
      gp.lt = pad.buttons[6]?.value ?? 0;
      gp.rt = pad.buttons[7]?.value ?? 0;
      let active = Math.hypot(gp.axes[0], gp.axes[1]) > 0.3 || Math.hypot(gp.axes[2], gp.axes[3]) > 0.3;
      for (let i = 0; i < GP_BUTTONS; i++) {
        const down = !!pad.buttons[i]?.pressed;
        if (down && !gp.buttons[i]) gp.edges[i] = true;
        gp.buttons[i] = down;
        if (down) active = true;
      }
      if (active) {
        gp.active = true;
        if (slot === 1) this.lastDevice = 'gamepad';
      }
    }
    for (; slot < MAX_PADS; slot++) {
      const gp = this.pads[slot];
      gp.connected = false;
      gp.active = false;
      gp.edges.fill(false);
      gp.buttons.fill(false);
    }
  }

  /** Clear a pad's latched edges once its owner has read them. */
  consumePad(gp) {
    gp.edges.fill(false);
    gp.active = false;
  }

  /** Drain everything accumulated since the previous call. Called once per simulation tick. */
  consume(out) {
    out.dx = this.dx;
    out.dy = this.dy;
    out.wheel = this.wheel;
    out.buttons = this.buttons;
    out.buttonEdges = out.buttonEdges || [false, false, false];
    for (let i = 0; i < 3; i++) out.buttonEdges[i] = this.buttonEdges[i];
    out.keyEdges = out.keyEdges || new Set();
    out.keyEdges.clear();
    for (const k of this.keyEdges) out.keyEdges.add(k);

    this.dx = 0;
    this.dy = 0;
    this.wheel = 0;
    this.buttonEdges.fill(false);
    this.keyEdges.clear();
    return out;
  }

  /**
   * Development/automation hook: feed synthetic device input (e.g. from the console or an
   * automated browser) without needing real pointer lock.
   */
  inject({ dx = 0, dy = 0, wheel = 0, buttons, keysDown, keysUp } = {}) {
    this.dx += dx;
    this.dy += dy;
    this.wheel += wheel;
    if (buttons) {
      for (const [index, down] of Object.entries(buttons)) {
        const i = Number(index);
        if (down && !this.buttons[i]) this.buttonEdges[i] = true;
        this.buttons[i] = !!down;
      }
    }
    if (keysDown) for (const k of keysDown) {
      if (!this.keys.has(k)) this.keyEdges.add(k);
      this.keys.add(k);
    }
    if (keysUp) for (const k of keysUp) this.keys.delete(k);
  }
}
