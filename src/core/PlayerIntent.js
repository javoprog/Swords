import { Vector2 } from 'three';
import { clamp, clampToDisc, damp, deadZone, moveToward } from '../math/util.js';
import { createIntent } from './intent.js';

const MOUSE_GUARD_SENSITIVITY = 0.0032; // guard units per mouse count
const MOUSE_LEAN_SENSITIVITY = 0.0042;
const WHEEL_EXTENSION = 0.0011; // extension per wheel pixel (≈0.11 per notch)
const WHEEL_STANCE = 0.0006;
const PAD_TURN_RATE = 2.6; // rad/s with the right stick held hard over at the edge
const KEY_TURN_RATE = 2.2; // rad/s with the arrow keys

const NO_PAD = Object.freeze({ connected: false, active: false, axes: [0, 0, 0, 0], lt: 0, rt: 0, buttons: [], edges: [] });
const NO_FRAME = Object.freeze({
  dx: 0,
  dy: 0,
  wheel: 0,
  buttons: Object.freeze([false, false, false]),
  buttonEdges: Object.freeze([false, false, false]),
  keyEdges: new Set(),
});

/**
 * Turns raw keyboard / mouse / gamepad state into a WarriorIntent.
 *
 * Everything is analog: the mouse places the hands continuously, leaning and crouching
 * ramp smoothly instead of snapping, and a gamepad maps its sticks and triggers directly.
 *
 * One instance per local player: the first reads keyboard + mouse and (usually) the first
 * pad; a second player in local 2P reads only their own pad (`keyboardMouse: false`).
 */
export class PlayerIntent {
  constructor(input, { keyboardMouse = true, pad = () => input.pads[0] } = {}) {
    this.input = input;
    this.keyboardMouse = keyboardMouse;
    this.padSource = pad;
    this.intent = createIntent();
    this.frame = {};
    this.lean = new Vector2();
    this.crouch = 0.12;
    this.stance = 0.12; // persistent stance depth set with Shift + wheel
    this.sensitivity = 1;
    this.padSprint = false; // L3 latches a run until the stick is let go
  }

  sample(dt) {
    const input = this.input;
    const f = this.keyboardMouse ? input.consume(this.frame) : NO_FRAME;
    const it = this.intent;
    const gp = this.padSource() ?? NO_PAD;
    const key = this.keyboardMouse ? (code) => input.isDown(code) : () => false;
    const usingPad = gp.connected && (!this.keyboardMouse || input.lastDevice === 'gamepad');

    // --- Footwork -------------------------------------------------------------------
    let mx = (key('KeyD') ? 1 : 0) - (key('KeyA') ? 1 : 0);
    let my = (key('KeyW') ? 1 : 0) - (key('KeyS') ? 1 : 0);
    if (gp.connected) {
      mx += deadZone(gp.axes[0]);
      my -= deadZone(gp.axes[1]);
    }
    it.move.set(mx, my);
    clampToDisc(it.move);

    // --- Running (Shift / L3) and soft focus (Tab / R3) ------------------------------------
    if (gp.connected) {
      if (gp.edges[10]) this.padSprint = !this.padSprint;
      if (it.move.y < 0.4) this.padSprint = false;
    }
    it.sprint = key('ShiftLeft') || key('ShiftRight') || (gp.connected && this.padSprint);
    it.focus = f.keyEdges.has('Tab') || (gp.connected && !!gp.edges[11]);
    // Arrow keys turn the body directly (the mouse turns it by pushing past the guard's edge).
    it.turn = ((key('ArrowRight') ? 1 : 0) - (key('ArrowLeft') ? 1 : 0)) * KEY_TURN_RATE * dt;

    // --- Hands or torso ---------------------------------------------------------------
    it.bodyMode = key('Space');
    if (it.bodyMode) {
      this.lean.x += f.dx * MOUSE_LEAN_SENSITIVITY * this.sensitivity;
      this.lean.y -= f.dy * MOUSE_LEAN_SENSITIVITY * this.sensitivity;
      clampToDisc(this.lean);
      it.guardDelta.set(0, 0);
    } else {
      it.guardDelta.set(
        f.dx * MOUSE_GUARD_SENSITIVITY * this.sensitivity,
        -f.dy * MOUSE_GUARD_SENSITIVITY * this.sensitivity,
      );
      // Keys / bumpers ramp the side lean; with nothing held the torso returns upright.
      let side = (key('KeyE') ? 1 : 0) - (key('KeyQ') ? 1 : 0);
      if (gp.connected) side += (gp.buttons[5] ? 1 : 0) - (gp.buttons[4] ? 1 : 0);
      side = clamp(side, -1, 1);
      this.lean.x += (side - this.lean.x) * damp(side !== 0 ? 3.2 : 2.4, dt);
      this.lean.y += (0 - this.lean.y) * damp(2.0, dt);
    }
    it.lean.copy(this.lean);

    // --- Wheel: guard extension, or stance depth with Shift -----------------------------
    const shift = key('ShiftLeft') || key('ShiftRight');
    if (shift) {
      this.stance = clamp(this.stance + f.wheel * WHEEL_STANCE, 0, 0.75);
      it.extendDelta = 0;
    } else {
      it.extendDelta = -f.wheel * WHEEL_EXTENSION;
    }
    if (gp.connected) {
      if (gp.buttons[12]) it.extendDelta += dt * 1.2; // d-pad up
      if (gp.buttons[13]) it.extendDelta -= dt * 1.2; // d-pad down
    }

    // --- Crouch: ramps toward full depth while held, back to the stance depth after ------
    let crouchGoal = key('KeyC') ? 1 : this.stance;
    if (gp.connected) crouchGoal = Math.max(crouchGoal, gp.lt);
    const rate = crouchGoal > this.crouch ? 1.8 : 2.4;
    this.crouch = moveToward(this.crouch, crouchGoal, rate * dt);
    it.crouch = this.crouch;

    // --- Actions ------------------------------------------------------------------------
    it.attack = !!f.buttons[0] || (gp.connected && gp.rt > 0.35);
    it.feint = !!f.buttonEdges[2] || (gp.connected && gp.edges[1]);
    it.thrust = !!f.buttonEdges[1] || f.keyEdges.has('KeyF') || (gp.connected && gp.edges[2]);
    it.thrustHeld = !!f.buttons[1] || key('KeyF') || (gp.connected && gp.buttons[2]);

    // --- Gamepad: right stick is an absolute guard / chamber direction ------------------
    it.guardAbsActive = usingPad;
    if (usingPad) {
      it.guardAbs.set(deadZone(gp.axes[2], 0.12), -deadZone(gp.axes[3], 0.12));
      clampToDisc(it.guardAbs);
      // Right stick hard over to the side, at the edge of the guard: turn that way.
      const x = it.guardAbs.x;
      if (it.guardAbs.length() > 0.9 && Math.abs(x) > 0.55) it.turn += Math.sign(x) * ((Math.abs(x) - 0.55) / 0.45) * PAD_TURN_RATE * dt;
    }
    if (gp.connected) input.consumePad(gp);
    return it;
  }
}
