import { Vector3 } from 'three';

const EPS = 1e-12;

const _d1 = new Vector3();
const _d2 = new Vector3();
const _r = new Vector3();
const _a0 = new Vector3();
const _a1 = new Vector3();
const _b0 = new Vector3();
const _b1 = new Vector3();
const _dA = new Vector3();
const _dB = new Vector3();
const _n = new Vector3();
const _tmp = new Vector3();

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function createClosest() {
  return { s: 0, t: 0, c1: new Vector3(), c2: new Vector3(), distSq: 0 };
}

const _cp = createClosest();

/**
 * Closest points between segments p1–q1 and p2–q2 (Ericson, Real-Time Collision
 * Detection §5.1.9). Writes parameters s, t ∈ [0,1], the points c1, c2 and the squared
 * distance into `out`; returns the squared distance.
 */
export function closestSegmentSegment(p1, q1, p2, q2, out) {
  const d1 = _d1.subVectors(q1, p1);
  const d2 = _d2.subVectors(q2, p2);
  const r = _r.subVectors(p1, p2);
  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);
  let s;
  let t;
  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = d1.dot(r);
    if (e <= EPS) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > EPS ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  out.s = s;
  out.t = t;
  out.c1.copy(p1).addScaledVector(d1, s);
  out.c2.copy(p2).addScaledVector(d2, t);
  out.distSq = out.c1.distanceToSquared(out.c2);
  return out.distSq;
}

export function createSweep() {
  return {
    hit: false,
    t: 0, // normalised time of first contact within the step
    s: 0, // contact parameter along segment A
    u: 0, // contact parameter along segment B
    c1: new Vector3(), // contact point on A's axis
    c2: new Vector3(), // contact point on B's axis
    normal: new Vector3(), // unit, from A toward B, taken from the pre-contact side
    distance: 0,
    minDist: Infinity, // closest approach seen over the whole step (near-miss telemetry)
    minT: 0,
  };
}

/** Line–line side of B relative to A along dA × dB (0 when the segments are parallel). */
function sideOf(a0, a1, b0, b1) {
  _n.crossVectors(_dA.subVectors(a1, a0), _dB.subVectors(b1, b0));
  const len = _n.length();
  return len > 1e-9 ? _tmp.subVectors(b0, a0).dot(_n) / len : 0;
}

function distanceAt(sampleA, sampleB, t) {
  sampleA(t, _a0, _a1);
  sampleB(t, _b0, _b1);
  return closestSegmentSegment(_a0, _a1, _b0, _b1, _cp);
}

/** Bisection between a separated time `lo` and a touching time `hi`: first time within reach. */
function refineContact(sampleA, sampleB, r2, lo, hi) {
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (distanceAt(sampleA, sampleB, mid) <= r2) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Bisection on the line–line side to find where two segments' lines passed through each other. */
function refineCrossing(sampleA, sampleB, lo, hi, sideLo) {
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) * 0.5;
    sampleA(mid, _a0, _a1);
    sampleB(mid, _b0, _b1);
    if (sideOf(_a0, _a1, _b0, _b1) * sideLo > 0) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * Continuous collision between two moving segments over one simulation step.
 *
 * `sampleA(t, p, q)` / `sampleB(t, p, q)` write each segment's endpoints at normalised
 * time t ∈ [0, 1] — typically the exact rigid motion (lerp + slerp) of a sword between
 * its previous and current pose. The step is sampled `steps` times (choose with
 * `sweepSteps` so relative motion per sample stays below the contact radius) and, as a
 * second line of defence, any sign change of the line–line side between samples is
 * treated as a crossing and bisected. Either way a fast blade can't pass through.
 *
 * Returns `out` with `hit` set and the earliest contact time / points / normal.
 */
export function sweepSegments(sampleA, sampleB, radius, steps, out) {
  const r2 = radius * radius;
  out.hit = false;
  out.minDist = Infinity;
  let prevT = 0;
  let prevSide = 0;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    sampleA(t, _a0, _a1);
    sampleB(t, _b0, _b1);
    const d2 = closestSegmentSegment(_a0, _a1, _b0, _b1, _cp);
    const dist = Math.sqrt(d2);
    if (dist < out.minDist) {
      out.minDist = dist;
      out.minT = t;
    }
    const side = sideOf(_a0, _a1, _b0, _b1);

    let tHit = -1;
    if (d2 <= r2) {
      tHit = i === 0 ? 0 : refineContact(sampleA, sampleB, r2, prevT, t);
    } else if (i > 0 && side * prevSide < 0) {
      const tc = refineCrossing(sampleA, sampleB, prevT, t, prevSide);
      if (distanceAt(sampleA, sampleB, tc) <= r2) tHit = refineContact(sampleA, sampleB, r2, prevT, tc);
    }

    if (tHit >= 0) {
      const d2Hit = distanceAt(sampleA, sampleB, tHit);
      out.hit = true;
      out.t = tHit;
      out.s = _cp.s;
      out.u = _cp.t;
      out.c1.copy(_cp.c1);
      out.c2.copy(_cp.c2);
      out.distance = Math.sqrt(d2Hit);
      out.minDist = Math.min(out.minDist, out.distance);
      // Normal from the side B approached from (robust even when the axes touch).
      const sideRef = i === 0 ? side : prevSide;
      if (out.distance > 1e-6) {
        out.normal.subVectors(_cp.c2, _cp.c1).multiplyScalar(1 / out.distance);
      } else if (Math.abs(sideRef) > 0) {
        sampleA(tHit, _a0, _a1);
        sampleB(tHit, _b0, _b1);
        _n.crossVectors(_dA.subVectors(_a1, _a0), _dB.subVectors(_b1, _b0)).normalize();
        out.normal.copy(_n).multiplyScalar(Math.sign(sideRef));
      } else {
        out.normal.set(0, 1, 0);
      }
      return out;
    }
    prevSide = side;
    prevT = t;
  }
  return out;
}

/** Samples needed so relative motion per sample stays well under the contact radius. */
export function sweepSteps(displacement, radius, maxSteps = 48) {
  return Math.min(maxSteps, Math.max(1, Math.ceil(displacement / (radius * 0.8))));
}
