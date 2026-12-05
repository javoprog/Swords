import { Vector3 } from 'three';
import { clamp, lerp } from '../math/util.js';
import { SWORD } from '../warrior/Longsword.js';

/**
 * Pure impact maths shared by the combat system and the tests: leverage between blades,
 * how a blade meets a target (edge, flat or point) and what that does to a body.
 */

export const BLADE_RADIUS = 0.012; // the blade as a capsule (≈ half its width)
export const GUARD_RADIUS = 0.014;

/**
 * Anatomical zones. `damage` scales a blow; `lethalAt` is the single-blow damage that
 * drops a fighter outright (head and neck die easily, a torso needs a full cut).
 */
export const ZONES = Object.freeze({
  head: { label: 'head', damage: 1.7, lethalAt: 55, vital: true },
  neck: { label: 'neck', damage: 1.8, lethalAt: 45, vital: true },
  torso: { label: 'torso', damage: 1.0, lethalAt: 75, vital: true },
  abdomen: { label: 'abdomen', damage: 0.9, lethalAt: Infinity, vital: true },
  pelvis: { label: 'pelvis', damage: 0.75, lethalAt: Infinity, vital: false },
  upperArm: { label: 'upper arm', damage: 0.5, lethalAt: Infinity, vital: false },
  forearm: { label: 'forearm', damage: 0.4, lethalAt: Infinity, vital: false },
  thigh: { label: 'thigh', damage: 0.55, lethalAt: Infinity, vital: false },
  shin: { label: 'shin', damage: 0.4, lethalAt: Infinity, vital: false },
});

/**
 * Lever arm from the hands (grip centre) to a contact: blade contacts run from the
 * strong (forte, by the cross) to the weak (foible, at the tip); a catch on the
 * crossguard sits right next to the hands.
 */
export function contactArm(kind, s) {
  if (kind === 'guard') return Math.hypot(SWORD.guardY, (s - 0.5) * SWORD.guardWidth);
  if (kind === 'hilt') return 0.04 + 0.08 * clamp(s, 0, 1); // between the hands: all strength
  return lerp(SWORD.bladeStart, SWORD.tipY, clamp(s, 0, 1));
}

/**
 * Leverage of blade A over blade B, 0..1 (0.5 = even). Each pair of hands resists a
 * contact force with a torque proportional to its own lever arm, so the blade meeting
 * the other near its hands — strong against weak — wins: L_A = r_B / (r_A + r_B).
 */
export function bladeLeverage(armA, armB) {
  const sum = armA + armB;
  return sum > 1e-9 ? armB / sum : 0.5;
}

const _perp = new Vector3();

/**
 * How a blade meets a target. `axis` (unit) runs down the blade, `edge` (unit) points out
 * of the true edge, `velocity` is the blade's velocity at the contact relative to the
 * target, `s` the contact position along the blade (0 forte … 1 tip).
 *  • thrust — near the point and moving along the blade
 *  • cut    — moving edge-first (true or false edge)
 *  • slap   — moving flat-first
 */
export function classifyStrike(axis, edge, velocity, s, out = {}) {
  const speed = velocity.length();
  out.speed = speed;
  if (speed < 1e-6) {
    out.kind = 'touch';
    out.alignment = 0;
    out.along = 0;
    return out;
  }
  const along = velocity.dot(axis) / speed;
  out.along = along;
  if (s > 0.82 && along > 0.55) {
    out.kind = 'thrust';
    out.alignment = along;
    return out;
  }
  _perp.copy(velocity).addScaledVector(axis, -velocity.dot(axis));
  const perpLen = _perp.length();
  const edgeAlign = perpLen > 1e-6 ? Math.abs(_perp.dot(edge)) / perpLen : 0;
  out.kind = edgeAlign >= 0.5 ? 'cut' : 'slap';
  out.alignment = edgeAlign;
  return out;
}

/**
 * Speed that actually drives into the target. A cut counts mostly its component into the
 * surface (a glancing draw does less); a thrust counts its speed along the blade.
 */
export function effectiveSpeed(kind, velocity, inward, axis) {
  if (kind === 'thrust') return Math.max(0, velocity.dot(axis));
  return 0.7 * Math.max(0, velocity.dot(inward)) + 0.3 * velocity.length();
}

export const MIN_CUT_SPEED = 5; // m/s below which a cut is only a touch
export const MIN_THRUST_SPEED = 2; // m/s along the blade

/** Damage of a blow (health points, 100 = full). */
export function impactDamage(kind, alignment, speed, zone) {
  const z = ZONES[zone];
  if (!z || kind === 'touch') return 0;
  if (kind === 'thrust') {
    if (speed < MIN_THRUST_SPEED) return 0;
    const v = clamp((speed - 1) / 4.5, 0, 1.6);
    return 55 * v * 1.1 * alignment * z.damage;
  }
  if (speed < MIN_CUT_SPEED) return 0;
  const v = clamp((speed - 4) / 14, 0, 1.6);
  // A flat slap bruises; a true edge cuts.
  const type = lerp(0.22, 1.0, Math.pow(clamp(alignment, 0, 1), 1.5));
  return 55 * v * type * z.damage;
}

export function isLethal(zone, damage) {
  const z = ZONES[zone];
  return !!z && damage >= z.lethalAt;
}
