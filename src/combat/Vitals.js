import { clamp } from '../math/util.js';

export const VITALS = Object.freeze({
  maxHealth: 100,
  maxStamina: 100,
  regenDelay: 0.85, // s after spending before stamina starts coming back
  regenIdle: 15, // per second, standing in guard
  regenBusy: 5,
  outOfRangeBonus: 1.8,
  brokenTime: 1.25, // s of broken posture once stamina hits zero
  brokenRefill: 35,
  fatigueBelow: 30, // stamina under which the arms weaken
});

/**
 * Health and stamina/posture (balance). Stamina pays for every action and for absorbing
 * blows; running dry breaks the fighter's posture — a short, vulnerable stagger during
 * which any clean hit drops them.
 */
export class Vitals {
  constructor() {
    this.reset();
  }

  reset() {
    this.health = VITALS.maxHealth;
    this.stamina = VITALS.maxStamina;
    this.regenDelay = 0;
    this.broken = false;
    this.brokenTimer = 0;
  }

  /** Spend stamina. Returns true if this broke the fighter's posture. */
  spend(amount) {
    if (amount <= 0 || this.broken) return false;
    this.stamina -= amount;
    this.regenDelay = VITALS.regenDelay;
    if (this.stamina <= 0) {
      this.stamina = 0;
      this.broken = true;
      this.brokenTimer = VITALS.brokenTime;
      return true;
    }
    return false;
  }

  damage(amount) {
    this.health = Math.max(0, this.health - amount);
  }

  update(dt, { idle = false, outOfRange = false } = {}) {
    if (this.broken) {
      this.brokenTimer -= dt;
      if (this.brokenTimer <= 0) {
        this.broken = false;
        this.stamina = Math.max(this.stamina, VITALS.brokenRefill);
      }
      return;
    }
    this.regenDelay -= dt;
    if (this.regenDelay > 0) return;
    let rate = idle ? VITALS.regenIdle : VITALS.regenBusy;
    if (outOfRange) rate *= VITALS.outOfRangeBonus;
    this.stamina = Math.min(VITALS.maxStamina, this.stamina + rate * dt);
  }

  /** Muscle strength multiplier: tired arms make slower, weaker swings. */
  get strength() {
    if (this.broken) return 0.55;
    return this.stamina >= VITALS.fatigueBelow ? 1 : 0.6 + 0.4 * clamp(this.stamina / VITALS.fatigueBelow, 0, 1);
  }
}
