/**
 * Fixed-timestep simulation with interpolated rendering.
 *
 * The simulation always advances in identical `step` increments (deterministic, frame-rate
 * independent, ready for lockstep or rollback networking). Rendering receives `alpha`, the
 * fraction of a step accumulated since the last tick, and interpolates between the
 * previous and current simulation states, so motion stays smooth on 60/120/144/240 Hz.
 */
export class FixedLoop {
  constructor({ step = 1 / 120, maxSubSteps = 10, update, render }) {
    this.step = step;
    this.maxSubSteps = maxSubSteps;
    this.update = update;
    this.render = render;
    this.accumulator = 0;
    this.last = 0;
    this.running = false;
    this.frameTime = 0;
    this.ticksLastFrame = 0;
    this._frame = this._frame.bind(this);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this._frame);
  }

  stop() {
    this.running = false;
  }

  _frame(now) {
    if (!this.running) return;
    // Clamp so a backgrounded tab doesn't come back to a "spiral of death".
    const dt = Math.min((now - this.last) / 1000, 0.25);
    this.last = now;
    this.frameTime = dt;
    this.accumulator += dt;

    let ticks = 0;
    while (this.accumulator >= this.step && ticks < this.maxSubSteps) {
      this.update(this.step);
      this.accumulator -= this.step;
      ticks++;
    }
    if (ticks === this.maxSubSteps) this.accumulator = 0;
    this.ticksLastFrame = ticks;

    this.render(this.accumulator / this.step, dt);
    requestAnimationFrame(this._frame);
  }
}
