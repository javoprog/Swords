import { Match } from '../src/game/Match.js';
import { FLAT_TERRAIN } from '../src/world/terrain.js';

/**
 * The classic single-mechanic test bench: one fighter against one, on a level floor, with
 * the player squared up to the opponent automatically (as the old duel did). Tests of
 * terrain, free movement and the 1v5 encounter build their own Match.
 */
export function duel(options = {}) {
  return new Match({ enemies: 1, terrain: FLAT_TERRAIN, lockOn: true, ...options });
}
