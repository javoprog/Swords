import { Quaternion, Vector3 } from 'three';
import { clamp } from '../math/util.js';
import { closestSegmentSegment, createClosest, createSweep, sweepSegments, sweepSteps } from '../physics/collision.js';
import { Action } from '../warrior/CombatController.js';
import { SWORD, SWORD_POINTS } from '../warrior/Longsword.js';
import {
  BLADE_RADIUS,
  GUARD_RADIUS,
  MIN_CUT_SPEED,
  MIN_THRUST_SPEED,
  ZONES,
  bladeLeverage,
  classifyStrike,
  contactArm,
  effectiveSpeed,
  impactDamage,
  isLethal,
} from './impact.js';

const BLADE = { kind: 'blade', a: new Vector3(0, SWORD.bladeStart, 0), b: SWORD_POINTS.tip, r: BLADE_RADIUS };
const GUARD = { kind: 'guard', a: SWORD_POINTS.guardLeft, b: SWORD_POINTS.guardRight, r: GUARD_RADIUS };
/** Grip and pommel: at close quarters a blade can just as well run into the other's hilt. */
const HILT = { kind: 'hilt', a: SWORD_POINTS.pommel, b: new Vector3(0, SWORD.guardY, 0), r: 0.022 };
const SEGMENT_PAIRS = [
  [BLADE, BLADE],
  [BLADE, GUARD],
  [GUARD, BLADE],
  [BLADE, HILT],
  [HILT, BLADE],
  [GUARD, GUARD],
];
/** Steel that must never rest inside the other fighter's body. */
const SOLID_SEGMENTS = [BLADE, GUARD, HILT];
/** Root distance beyond which two fighters' steel and bodies cannot meet this tick. */
export const BROADPHASE = 3.8;
const CLEARANCE = 0.006; // m of air kept between steel and a body it is pushed out of
const PUSHBACK = 9; // m/s of body push per metre of penetration (capped)
const STATIC_PASSES = 4; // Gauss–Seidel passes of the end-of-tick steel-out-of-body resolution
const TRUNK_ZONES = new Set(['head', 'neck', 'torso', 'abdomen', 'pelvis']);

export const CONTACT = Object.freeze({
  clashSpeed: 3.5, // m/s approach that counts as a clash rather than a touch
  bindSpeed: 2.5, // m/s below which sustained contact becomes a bind
  bindTicks: 8, // consecutive contact ticks to establish a bind (~67 ms)
  bindGrace: 5, // ticks without contact before a bind breaks
  friction: 0.22,
  edgeFriction: 0.18, // extra bite when edge meets edge
  maxRestitution: 0.35,
});

const _pos = new Vector3();
const _quat = new Quaternion();
const _a0 = new Vector3();
const _a1 = new Vector3();
const _b0 = new Vector3();
const _b1 = new Vector3();
const _n = new Vector3();
const _vA = new Vector3();
const _vB = new Vector3();
const _vrel = new Vector3();
const _vt = new Vector3();
const _J = new Vector3();
const _tmp = new Vector3();
const _axis = new Vector3();
const _edge = new Vector3();
const _inward = new Vector3();
const _local = new Vector3();
const _vel = new Vector3();
const _invQ = new Quaternion();
const _closest = createClosest();
const _n0 = new Vector3();
/** Contacts found this early in a tick are the continuation of last tick's contact. */
const RESTING_TOI = 0.05;

/** Segment endpoints of a sword part at normalised time t of the current tick. */
function sampler(body, seg) {
  return (t, p, q) => {
    body.poseAt(t, _pos, _quat);
    p.copy(seg.a).applyQuaternion(_quat).add(_pos);
    q.copy(seg.b).applyQuaternion(_quat).add(_pos);
  };
}

function boxSampler(box) {
  return (t, p, q) => {
    p.lerpVectors(box.prevA, box.currA, t);
    q.lerpVectors(box.prevB, box.currB, t);
  };
}

/** Largest endpoint travel of a sword part over the tick (drives the sub-step count). */
function travel(body, seg) {
  body.poseAt(0, _pos, _quat);
  _a0.copy(seg.a).applyQuaternion(_quat).add(_pos);
  _a1.copy(seg.b).applyQuaternion(_quat).add(_pos);
  _b0.copy(seg.a).applyQuaternion(body.quaternion).add(body.position);
  _b1.copy(seg.b).applyQuaternion(body.quaternion).add(body.position);
  return Math.max(_a0.distanceTo(_b0), _a1.distanceTo(_b1));
}

function copySweep(dst, src) {
  dst.hit = src.hit;
  dst.t = src.t;
  dst.s = src.s;
  dst.u = src.u;
  dst.c1.copy(src.c1);
  dst.c2.copy(src.c2);
  dst.normal.copy(src.normal);
  dst.distance = src.distance;
  dst.minDist = src.minDist;
  return dst;
}

function newSwingTrack() {
  return { swingId: 0, open: false, hit: false, steel: false, charge: 0, kind: 'strike', minMargin: Infinity, nearZone: null, reason: '', peak: 0 };
}

/**
 * Resolves everything that happens between the two fighters' steel and bodies each tick,
 * after both have moved:
 *
 *  1. Blade ↔ blade (and crossguards): continuous sweep, rewind to the time of impact,
 *     rigid-body impulse with restitution and Coulomb friction, separation. Heavy clashes
 *     knock the out-levered side's muscles, stop committed attacks, cost stamina and
 *     request hitstop. Sustained slow contact becomes a bind with friction and pressure.
 *  2. Blade ↔ body: the attacker's blade swept against the defender's moving capsules
 *     during the attack's active window, one wound per swing, graded by contact speed,
 *     edge alignment and anatomical zone. The blade stops at the body.
 *  3. Misses: closest approach to the vital capsules is tracked, so an evaded blow
 *     reports how close it came and how it was avoided.
 */
export class CombatSystem {
  /**
   * a, b: the two fighters of this pair. bodyHits: false for allies — their steel still
   * collides (a pack can't swing through each other's blades) but they don't wound.
   */
  constructor(a, b, { bodyHits = true } = {}) {
    this.fighters = [a, b];
    this.bodyHits = bodyHits;
    this.events = [];
    this.hitstop = 0; // ticks of hitstop requested by this tick's impacts
    this._sweep = createSweep();
    this._best = createSweep();
    this._bodySweep = createSweep();
    this._bodyBest = createSweep();
    this.samplers = new Map(
      [a, b].map((f) => [f, { blade: sampler(f.body, BLADE), guard: sampler(f.body, GUARD), hilt: sampler(f.body, HILT) }]),
    );
    this.boxSamplers = new Map([a, b].map((f) => [f, f.hitboxes.boxes.map(boxSampler)]));
    this.reset();
  }

  reset() {
    this.events.length = 0;
    this.hitstop = 0;
    this.touching = false;
    this.bind = { active: false, contactTicks: 0, lostTicks: 0, ticks: 0, control: null, leverage: 0.5, point: new Vector3() };
    this.lastContact = null;
    this.swings = new Map(this.fighters.map((f) => [f, newSwingTrack()]));
  }

  takeHitstop() {
    const h = this.hitstop;
    this.hitstop = 0;
    return h;
  }

  /** Whether the two can reach each other at all this tick (cheap broadphase). */
  get near() {
    const [a, b] = this.fighters;
    return a.distanceTo(b) < BROADPHASE;
  }

  step(dt) {
    const [a, b] = this.fighters;
    const near = this.near;
    if (near && a.armed && b.armed) this._blades(a, b, dt);
    else this._updateBind(false, null, dt);
    if (this.bodyHits) {
      this._bodyHits(a, b, !near);
      this._bodyHits(b, a, !near);
    }
    if (near) {
      this._bladeClearance(a, b);
      this._bladeClearance(b, a);
    }
  }

  // ---- 1. Blade on blade ------------------------------------------------------------------

  _blades(a, b, dt) {
    const A = a.body;
    const B = b.body;
    const best = this._best;
    best.hit = false;
    let pair = null;

    for (const [sa, sb] of SEGMENT_PAIRS) {
      const R = sa.r + sb.r;
      const steps = sweepSteps(travel(A, sa) + travel(B, sb), R);
      const res = sweepSegments(
        this.samplers.get(a)[sa.kind],
        this.samplers.get(b)[sb.kind],
        R,
        steps,
        this._sweep,
      );
      if (res.hit && (!best.hit || res.t < best.t)) {
        copySweep(best, res);
        pair = [sa, sb];
      }
    }

    if (!best.hit) {
      this._updateBind(false, null, dt);
      return;
    }

    const [sa, sb] = pair;
    const R = sa.r + sb.r;
    const sampleA = this.samplers.get(a)[sa.kind];
    const sampleB = this.samplers.get(b)[sb.kind];
    // A new impact is resolved at its time of impact (the blades stop where they met).
    // Sustained contact (a bind, a blade resting on a blade) is never rewound: rewinding
    // every tick would pin both swords where the tick began — they would hang in mid-air
    // while the fighters walked on. It is resolved at the end of the tick instead, by
    // projecting the blades apart along the side they were on, which keeps them sliding.
    const sustained = this.touching || best.t < RESTING_TOI;
    const fresh = !this.touching && best.t > 0;
    _n0.copy(best.normal); // the side B was on before contact (from A toward B)
    if (!sustained) {
      A.rewind(best.t);
      B.rewind(best.t);
    }

    // Contact frame at the resolved pose.
    sampleA(1, _a0, _a1);
    sampleB(1, _b0, _b1);
    closestSegmentSegment(_a0, _a1, _b0, _b1, _closest);
    const dist = Math.sqrt(_closest.distSq);
    // Signed separation along the pre-contact side: negative means pushed through.
    const gap = _tmp.subVectors(_closest.c2, _closest.c1).dot(_n0);
    if (dist > 1e-5 && gap > 0) _n.subVectors(_closest.c2, _closest.c1).multiplyScalar(1 / dist);
    else _n.copy(_n0);
    const separation = dist > 1e-5 && gap > 0 ? dist : gap;
    const c1 = _closest.c1;
    const c2 = _closest.c2;
    const sA = _closest.s;
    const sB = _closest.t;

    // Impulse: relative velocity of the two contact points along the normal.
    A.pointVelocity(_local.subVectors(c1, A.position).applyQuaternion(_invQ.copy(A.quaternion).invert()), _vA);
    B.pointVelocity(_local.subVectors(c2, B.position).applyQuaternion(_invQ.copy(B.quaternion).invert()), _vB);
    _vrel.subVectors(_vB, _vA);
    const vn = _vrel.dot(_n);
    const approach = Math.max(0, -vn);
    const kA = A.inverseMassAt(c1, _n);
    const kB = B.inverseMassAt(c2, _n);
    _vt.copy(_vrel).addScaledVector(_n, -vn);
    const slide = _vt.length();

    // Edge-on-edge contacts bite; flat-on-flat slides.
    _edge.set(1, 0, 0).applyQuaternion(A.quaternion);
    const edgeA = Math.abs(_edge.dot(_n));
    _edge.set(1, 0, 0).applyQuaternion(B.quaternion);
    const edgeB = Math.abs(_edge.dot(_n));

    let j = 0;
    if (vn < 0) {
      const restitution = clamp((approach - 2) / 20, 0, CONTACT.maxRestitution);
      j = (-(1 + restitution) * vn) / (kA + kB);
      _J.copy(_n).multiplyScalar(j);
      B.applyImpulse(c2, _J);
      A.applyImpulse(c1, _J.negate());
      if (slide > 1e-4) {
        _tmp.copy(_vt).multiplyScalar(1 / slide);
        const kt = A.inverseMassAt(c1, _tmp) + B.inverseMassAt(c2, _tmp);
        const mu = CONTACT.friction + CONTACT.edgeFriction * edgeA * edgeB;
        const jt = Math.min(slide / kt, mu * j);
        A.applyImpulse(c1, _J.copy(_tmp).multiplyScalar(jt));
        B.applyImpulse(c2, _J.copy(_tmp).multiplyScalar(-jt));
      }
    }

    // Separate to touching distance (back across, if pushed through), shared by how
    // easily each blade moves there.
    const pen = R - separation;
    if (pen > 0) {
      const wA = kA / (kA + kB);
      A.translate(_tmp.copy(_n).multiplyScalar(-pen * wA));
      B.translate(_tmp.copy(_n).multiplyScalar(pen * (1 - wA)));
    }

    const armA = contactArm(sa.kind, sA);
    const armB = contactArm(sb.kind, sB);
    const levA = bladeLeverage(armA, armB);
    const point = _tmp.addVectors(c1, c2).multiplyScalar(0.5).clone();
    this.lastContact = { point, sA, sB, kindA: sa.kind, kindB: sb.kind, leverageA: levA, approach, slide, edge: (edgeA + edgeB) / 2 };

    this.swings.get(a).steel = true;
    this.swings.get(b).steel = true;
    // Seen by the fighter's other pairs too: this swing met steel, it is no clean miss.
    a.steelSwing = a.controller.swingId;
    b.steelSwing = b.controller.swingId;

    if (fresh && approach >= CONTACT.clashSpeed) {
      this._clash(a, b, { point, normal: _n.clone(), approach, levA, sA, sB, kindA: sa.kind, kindB: sb.kind, edgeA, edgeB, impulse: j });
    }
    this._updateBind(true, { point, approach, slide, levA }, dt);

    a.syncSword();
    b.syncSword();
  }

  _clash(a, b, c) {
    const severity = clamp((c.approach - 3) / 14, 0, 1.4);
    const levB = 1 - c.levA;

    // The side caught on its weak momentarily loses control of its blade.
    a.body.disrupt(severity * (1 - c.levA) * 0.9);
    b.body.disrupt(severity * levB * 0.9);

    // Steel stops a committed attack; being out-levered stops it harder.
    const aAttacking = a.controller.attackActive;
    const bAttacking = b.controller.attackActive;
    if (aAttacking) a.controller.deflect(severity * (1.2 - c.levA));
    if (bAttacking) b.controller.deflect(severity * (1.2 - levB));

    // Balance: absorbing a heavy blow on the weak costs posture; so does being parried
    // by the strong.
    a.spendStamina(2 + 16 * severity * (1 - c.levA));
    b.spendStamina(2 + 16 * severity * levB);

    // The trunk shudders with the impact.
    a.kickTorso((c.levA - 0.5) * severity * 2);
    b.kickTorso((levB - 0.5) * severity * 2);

    if (severity > 0.3) this.hitstop = Math.max(this.hitstop, Math.round(3 + 2 * Math.min(1, severity)));

    // Who parried whom (for telemetry): the side not attacking, or the slower blade.
    let attacker = a;
    let defender = b;
    if (bAttacking && !aAttacking) {
      attacker = b;
      defender = a;
    }
    const defLev = defender === a ? c.levA : levB;
    const defS = defender === a ? c.sA : c.sB;
    const defKind = defender === a ? c.kindA : c.kindB;
    const defEdge = defender === a ? c.edgeA : c.edgeB;
    this.events.push({
      type: 'clash',
      point: c.point,
      normal: c.normal,
      speed: c.approach,
      severity,
      attacker,
      defender,
      double: aAttacking && bAttacking,
      leverage: defLev,
      defenderContact: defKind === 'guard' ? 'crossguard' : defS < 0.35 ? 'forte' : defS > 0.7 ? 'foible' : 'middle',
      edgeAlignment: defEdge,
      hitstopMs: severity > 0.3 ? Math.round((1000 / 120) * Math.round(3 + 2 * Math.min(1, severity))) : 0,
    });
  }

  _updateBind(touching, contact, dt) {
    const bind = this.bind;
    this.touching = touching;
    if (touching) {
      bind.contactTicks++;
      bind.lostTicks = 0;
      bind.point.copy(contact.point);
      bind.leverage = contact.levA;
      const slow = contact.approach < CONTACT.bindSpeed && contact.slide < CONTACT.bindSpeed * 1.4;
      if (!bind.active && bind.contactTicks >= CONTACT.bindTicks && slow) {
        bind.active = true;
        bind.ticks = 0;
        this.events.push({ type: 'bind', point: bind.point.clone() });
      }
      if (bind.active) {
        bind.ticks++;
        const [a, b] = this.fighters;
        bind.control = this._centreline(a, b);
        // Pressing in the bind costs the out-levered side.
        a.spendStamina(dt * 5 * (1 - contact.levA));
        b.spendStamina(dt * 5 * contact.levA);
      }
      return;
    }
    bind.lostTicks++;
    if (bind.lostTicks > CONTACT.bindGrace) {
      if (bind.active) this.events.push({ type: 'unbind', ticks: bind.ticks, control: bind.control });
      bind.active = false;
      bind.contactTicks = 0;
      bind.control = null;
    }
  }

  /**
   * Who controls the centre in a bind: the fighter whose point stays closest to the line
   * between the two of them (their point threatens; the other's is pushed offline).
   */
  _centreline(a, b) {
    const threat = (f, o) => {
      f.body.pointWorld(SWORD_POINTS.tip, _a0);
      _axis.subVectors(o.anchor, f.anchor);
      const len = _axis.length();
      if (len < 1e-6) return 0;
      _axis.multiplyScalar(1 / len);
      _tmp.subVectors(_a0, f.anchor);
      return _tmp.addScaledVector(_axis, -_tmp.dot(_axis)).length();
    };
    const ta = threat(a, b);
    const tb = threat(b, a);
    if (Math.abs(ta - tb) < 0.04) return null;
    return ta < tb ? a : b;
  }

  // ---- 2. Blade on body -------------------------------------------------------------------

  _bodyHits(att, def, far = false) {
    const track = this.swings.get(att);
    const ctl = att.controller;
    if (track.swingId !== ctl.swingId) {
      this._finishSwing(att, def, track);
      track.swingId = ctl.swingId;
      track.open = true;
      track.hit = false;
      track.steel = false;
      track.minMargin = Infinity;
      track.nearZone = null;
      track.reason = '';
      track.peak = 0;
      track.charge = ctl.action === Action.STRIKE ? ctl.strike.charge : 0.5;
      track.kind = ctl.action === Action.THRUST ? 'thrust' : 'strike';
    }
    if (!att.armed || def.down) {
      track.open = false; // nothing to report against a fallen opponent
      return;
    }
    if (!ctl.attackActive) {
      const attacking = ctl.action === Action.STRIKE || ctl.action === Action.THRUST;
      if (track.open && !attacking) this._finishSwing(att, def, track);
      return;
    }
    if (track.hit) return;
    track.peak = Math.max(track.peak, att.tipSpeed);
    if (far) return; // out of reach: the swing is tracked, nothing can be touched

    const body = att.body;
    const bladeTravel = travel(body, BLADE);
    const bladeSample = this.samplers.get(att).blade;
    const best = this._bodyBest;
    best.hit = false;
    let bestBox = null;

    def.hitboxes.boxes.forEach((box, i) => {
      const R = box.r + BLADE_RADIUS;
      const boxTravel = Math.max(box.prevA.distanceTo(box.currA), box.prevB.distanceTo(box.currB));
      const steps = sweepSteps(bladeTravel + boxTravel, Math.min(R, 0.06));
      const res = sweepSegments(bladeSample, this.boxSamplers.get(def)[i], R, steps, this._bodySweep);
      const margin = res.minDist - R;
      if (ZONES[box.zone].vital && margin < track.minMargin) {
        track.minMargin = margin;
        track.nearZone = box.zone;
        track.reason = evasionReason(def);
      }
      if (res.hit && (!best.hit || res.t < best.t)) {
        copySweep(best, res);
        bestBox = box;
      }
    });
    if (!best.hit) return;

    // Evaluate the blow at the moment of contact.
    body.rewind(best.t);
    const point = best.c1.clone();
    _local.subVectors(point, body.position).applyQuaternion(_invQ.copy(body.quaternion).invert());
    body.pointVelocity(_local, _vel).sub(def.velocity);
    _axis.set(0, 1, 0).applyQuaternion(body.quaternion);
    _edge.set(1, 0, 0).applyQuaternion(body.quaternion);
    _inward.subVectors(best.c2, best.c1);
    if (_inward.lengthSq() > 1e-10) _inward.normalize();
    else _inward.copy(_vel).normalize();
    const s = clamp((_local.y - SWORD.bladeStart) / (SWORD.tipY - SWORD.bladeStart), 0, 1);
    const strike = classifyStrike(_axis, _edge, _vel, s);
    const speed = effectiveSpeed(strike.kind, _vel, _inward, _axis);
    const minSpeed = strike.kind === 'thrust' ? MIN_THRUST_SPEED : MIN_CUT_SPEED;
    if (speed < minSpeed) {
      // A touch, not a blow: the blade is stopped but nothing is wounded.
      att.syncSword();
      return;
    }
    const damage = impactDamage(strike.kind, strike.alignment, speed, bestBox.zone);
    const lethal = isLethal(bestBox.zone, damage);

    // The body stops the blade: absorb most of its speed into the target.
    const vIn = _vel.dot(_inward);
    if (vIn > 0) {
      const k = body.inverseMassAt(point, _inward);
      body.applyImpulse(point, _J.copy(_inward).multiplyScalar((-0.85 * vIn) / k));
    }
    att.syncSword();
    ctl.onHitLanded();
    att.woundSwing = ctl.swingId;

    const direction = _vel.clone().normalize();
    def.receiveHit({ point, direction, speed, damage, zone: bestBox.zone, lethal });
    track.hit = true;
    track.open = false;
    this.hitstop = Math.max(this.hitstop, damage > 30 ? 6 : damage > 12 ? 4 : 2);
    this.events.push({
      type: 'hit',
      attacker: att,
      target: def,
      point,
      zone: bestBox.zone,
      box: bestBox.name,
      direction,
      kind: strike.kind,
      speed,
      alignment: strike.alignment,
      damage,
      lethal,
    });
  }

  _finishSwing(att, def, track) {
    if (!track.open) return;
    track.open = false;
    if (track.hit) return;
    // With several foes around, a swing is judged once — against the foe it was aimed at —
    // and it is no miss if it met steel or flesh anywhere else.
    if (att.opponent && att.opponent !== def) return;
    if (att.woundSwing === track.swingId) return;
    if (att.steelSwing === track.swingId) track.steel = true;
    // A committed blow that met neither steel nor flesh overextends the attacker.
    if (track.kind === 'strike' && !track.steel) att.spendStamina(4 + 10 * track.charge);
    if (track.steel) return; // parried: reported as a clash
    this.events.push({
      type: 'miss',
      attacker: att,
      target: def,
      margin: track.minMargin,
      zone: track.nearZone,
      reason: track.minMargin < 0.35 ? track.reason : 'out of distance',
      peak: track.peak,
    });
  }
}

// ---- 4. Close quarters: steel never rests inside a body --------------------------------------

/**
 * Push `att`'s blade, cross and hilt out of `def`'s capsules. Whatever the hit logic did
 * not already stop (a blade at rest pressed into a chest at grappling distance, a guard
 * shoved into a helm, a recovering blade swinging back through a body) is swept over the
 * tick so it can't skip through between ticks: it is stopped at the surface (its velocity
 * into the body absorbed), pushed out with a little air, and the two bodies are given a
 * small pushback impulse apart.
 */
CombatSystem.prototype._bladeClearance = function bladeClearance(att, def) {
  if (!att.armed || def.down) return;
  const body = att.body;
  const boxes = def.hitboxes.boxes;
  const samplers = this.samplers.get(att);
  const boxSamplers = this.boxSamplers.get(def);
  for (const seg of SOLID_SEGMENTS) {
    const sample = samplers[seg.kind];
    const segTravel = travel(body, seg);
    // Swept: a fast-moving part is stopped where it first met the body.
    if (segTravel > seg.r) {
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        const R = box.r + seg.r;
        if (segTravel <= R * 0.5) continue;
        const boxTravel = Math.max(box.prevA.distanceTo(box.currA), box.prevB.distanceTo(box.currB));
        const res = sweepSegments(sample, boxSamplers[i], R, sweepSteps(segTravel + boxTravel, R), this._bodySweep);
        if (res.hit && res.t > 0 && res.t < 1) {
          body.rewind(res.t);
          _inward.subVectors(res.c2, res.c1);
          if (_inward.lengthSq() > 1e-10) {
            _inward.normalize();
            _local.subVectors(res.c1, body.position).applyQuaternion(_invQ.copy(body.quaternion).invert());
            body.pointVelocity(_local, _vel);
            const vIn = _vel.dot(_inward);
            if (vIn > 0) body.applyImpulse(res.c1, _J.copy(_inward).multiplyScalar(-vIn / body.inverseMassAt(res.c1, _inward)));
          }
        }
      }
    }
    // Static: resolve whatever overlap remains at the end of the tick. Iterated, because a
    // blade lying across neighbouring capsules (under the chin: head above, neck below)
    // would otherwise just be passed back and forth between them.
    for (let pass = 0; pass < STATIC_PASSES; pass++) {
      let moved = false;
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        const reach = box.r + seg.r + CLEARANCE;
        sample(1, _a0, _a1);
        const d2 = closestSegmentSegment(_a0, _a1, box.currA, box.currB, _closest);
        if (d2 >= reach * reach) continue;
        const d = Math.sqrt(d2);
        if (d > 1e-6) _n.subVectors(_closest.c1, _closest.c2).multiplyScalar(1 / d);
        else _n.subVectors(body.position, _closest.c2).normalize();
        // Out of the head, neck and trunk the way out is away from the body, not up into the
        // next capsule of the stack: drop the vertical part unless the steel lies on top.
        if (TRUNK_ZONES.has(box.zone) && Math.abs(_n.y) < 0.9) {
          _n.y = 0;
          _n.normalize();
        }
        const pen = reach - d;
        _tmp.subVectors(_closest.c1, body.position);
        const lever = _tmp.length();
        if (seg === BLADE && lever > 0.2) {
          // Out along the blade: turn it about the hands, as a wrist would.
          _axis.crossVectors(_tmp, _n);
          const len = _axis.length();
          if (len > 1e-6) body.applyRotationCorrection(_axis.multiplyScalar(1 / len), Math.min(pen / lever, 0.6));
          else body.applyCorrection(_J.copy(_n).multiplyScalar(pen));
        } else {
          body.applyCorrection(_J.copy(_n).multiplyScalar(pen));
        }
        moved = true;
        // Pushback: a cross or hilt shoved into a body (grappling distance) shoves the bodies
        // apart. A point merely resting on a chest is only turned aside, not used as a lever.
        const h = Math.hypot(_n.x, _n.z);
        if (pass === 0 && seg !== BLADE && h > 1e-4) {
          const push = Math.min(0.5, pen * PUSHBACK);
          def.velocity.x -= (_n.x / h) * push;
          def.velocity.z -= (_n.z / h) * push;
          att.velocity.x += (_n.x / h) * push * 0.5;
          att.velocity.z += (_n.z / h) * push * 0.5;
        }
      }
      if (!moved) break;
    }
  }
  att.syncSword();
};

/** Why a near miss missed, read from the defender's posture at the closest approach. */
function evasionReason(def) {
  const p = def.curr;
  if (p.crouch > 0.55) return 'ducked';
  if (p.leanFwd < -0.12) return 'leaned back';
  if (Math.abs(p.leanSide) > 0.22) return 'leaned aside';
  if (def.velocity.length() > 0.8) return 'stepped away';
  return 'out of distance';
}
