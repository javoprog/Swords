import { Vector3 } from 'three';

/**
 * Damped harmonic spring (unit mass) integrated with implicit (backward) Euler:
 *
 *   v' = (v + dt·(k·(x* − x) + c·v*)) / (1 + dt·c + dt²·k)
 *   x' = x + dt·v'
 *
 * Unconditionally stable for any dt, so a hitching frame can never blow it up.
 * Parameterised by natural frequency (Hz) and damping ratio ζ (1 = critical,
 * < 1 overshoots, > 1 sluggish). `targetVelocity` is an optional feed-forward term.
 */
export class Spring {
  constructor(value = 0, frequency = 4, damping = 1) {
    this.value = value;
    this.velocity = 0;
    this.target = value;
    this.targetVelocity = 0;
    this.setParams(frequency, damping);
  }

  setParams(frequency, damping) {
    const w = 2 * Math.PI * frequency;
    this.frequency = frequency;
    this.damping = damping;
    this.k = w * w;
    this.c = 2 * damping * w;
    return this;
  }

  /** Jump to a value at rest. */
  reset(value = this.target) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.targetVelocity = 0;
    return this;
  }

  impulse(dv) {
    this.velocity += dv;
    return this;
  }

  step(dt) {
    const { k, c } = this;
    const v =
      (this.velocity + dt * (k * (this.target - this.value) + c * this.targetVelocity)) /
      (1 + dt * c + dt * dt * k);
    this.velocity = v;
    this.value += v * dt;
    return this.value;
  }
}

/**
 * One angular degree of freedom of a joint: a spring-damper with hard limits.
 * Hitting a limit is inelastic (velocity into the stop is removed), like a real joint.
 */
export class JointSpring extends Spring {
  constructor({ value = 0, frequency = 4, damping = 1, min = -Infinity, max = Infinity } = {}) {
    super(value, frequency, damping);
    this.min = min;
    this.max = max;
  }

  step(dt) {
    const requested = this.target;
    // Never let the target pull against a stop forever.
    this.target = Math.min(this.max, Math.max(this.min, requested));
    super.step(dt);
    this.target = requested;
    if (this.value < this.min) {
      this.value = this.min;
      if (this.velocity < 0) this.velocity = 0;
    } else if (this.value > this.max) {
      this.value = this.max;
      if (this.velocity > 0) this.velocity = 0;
    }
    return this.value;
  }
}

/** Vector3 spring with the same implicit integrator on every axis. */
export class Vec3Spring {
  constructor(value = new Vector3(), frequency = 4, damping = 1) {
    this.value = value.clone();
    this.velocity = new Vector3();
    this.target = value.clone();
    this.targetVelocity = new Vector3();
    this.setParams(frequency, damping);
  }

  setParams(frequency, damping) {
    const w = 2 * Math.PI * frequency;
    this.frequency = frequency;
    this.damping = damping;
    this.k = w * w;
    this.c = 2 * damping * w;
    return this;
  }

  reset(value = this.target) {
    this.value.copy(value);
    this.target.copy(value);
    this.velocity.set(0, 0, 0);
    this.targetVelocity.set(0, 0, 0);
    return this;
  }

  step(dt) {
    const { k, c } = this;
    const denom = 1 + dt * c + dt * dt * k;
    const v = this.velocity;
    const x = this.value;
    const t = this.target;
    const tv = this.targetVelocity;
    v.x = (v.x + dt * (k * (t.x - x.x) + c * tv.x)) / denom;
    v.y = (v.y + dt * (k * (t.y - x.y) + c * tv.y)) / denom;
    v.z = (v.z + dt * (k * (t.z - x.z) + c * tv.z)) / denom;
    x.addScaledVector(v, dt);
    return x;
  }
}
