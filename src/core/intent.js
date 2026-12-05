import { Vector2 } from 'three';

/**
 * WarriorIntent — the complete, device-independent set of commands a fighter receives each
 * simulation tick. Local input, the sparring AI and (later) the network all produce this
 * same structure, so the combat simulation never knows who is driving it.
 */
export function createIntent() {
  return {
    /** Footwork, x = strafe right, y = forward. Unit disc. */
    move: new Vector2(),
    /** Relative hand motion this tick (mouse), in guard units. */
    guardDelta: new Vector2(),
    /** Absolute guard / chamber direction (stick or AI), used when guardAbsActive. */
    guardAbs: new Vector2(),
    guardAbsActive: false,
    /** Change of guard extension this tick (wheel). */
    extendDelta: 0,
    /** Held: chamber (wind up). Releasing it throws the strike. */
    attack: false,
    /** Edge: abort the current windup or uncommitted strike. */
    feint: false,
    /** Edge: start a thrust. */
    thrust: false,
    /** Held: keep the thrust extended. */
    thrustHeld: false,
    /** Torso lean, x = right, y = forward. Unit disc, analog. */
    lean: new Vector2(),
    /** Crouch depth 0..1, analog. */
    crouch: 0,
    /** Mouse currently drives the torso instead of the hands. */
    bodyMode: false,
    /** Held: run (Shift) — fast, costs stamina, no attacks while running. */
    sprint: false,
    /** Edge: toggle the soft focus on the foe in front (Tab). */
    focus: false,
    /** Body turn this tick in radians, positive = to the right (gamepad stick at the edge). */
    turn: 0,
  };
}

export function resetIntentEdges(intent) {
  intent.feint = false;
  intent.thrust = false;
  intent.focus = false;
  intent.turn = 0;
  intent.guardDelta.set(0, 0);
  intent.extendDelta = 0;
}
