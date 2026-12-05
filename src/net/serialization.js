import { Quaternion, Vector2, Vector3 } from 'three';
import { createIntent } from '../core/intent.js';
import { Longsword } from '../warrior/Longsword.js';
import { ATTACKS } from '../warrior/SparringAI.js';
import { WarriorRig } from '../warrior/WarriorRig.js';

/**
 * PvP plumbing for lockstep / rollback play:
 *
 *  - Input frames: one WarriorIntent per fighter per tick, packed into 27 bytes. Analog
 *    axes are quantised, buttons are exact. Every peer — including the local one — must
 *    simulate the *decoded* intent so all sides integrate identical numbers.
 *  - Snapshots: the complete simulation state of a Match (every fighter's body, sword,
 *    springs, footwork, hit volumes, ragdoll, controller, every AI including its RNG,
 *    each fighter pair's binds and swing tracks, the encounter flow) as a JSON-safe tree.
 *    Applying one to any Match makes it continue bit-identically to the original —
 *    for rollback, late join, desync checks and replays.
 */

// ---- Input frames ------------------------------------------------------------------------

export const INPUT_FRAME_BYTES = 27;
const AXIS = 32767; // unit-disc axes → int16
const DELTA = 8192; // per-tick deltas (mouse / wheel, guard units) → int16, range ±4
const CROUCH = 65535; // 0..1 → uint16

const FLAG = Object.freeze({
  attack: 1,
  feint: 2,
  thrust: 4,
  thrustHeld: 8,
  guardAbsActive: 16,
  bodyMode: 32,
  sprint: 64,
  focus: 128,
});

const finite = (v) => (Number.isFinite(v) ? v : 0);
const q16 = (v, scale) => Math.max(-32767, Math.min(32767, Math.round(finite(v) * scale)));

/**
 * Pack an intent (plus the tick it belongs to) into a 27-byte little-endian frame:
 *   u32 tick · u8 flags · i16 move.xy · i16 lean.xy · i16 guardAbs.xy · u16 crouch ·
 *   i16 guardDelta.xy · i16 extendDelta · i16 turn
 */
export function encodeInputFrame(intent, tick = 0, out = new Uint8Array(INPUT_FRAME_BYTES)) {
  const view = new DataView(out.buffer, out.byteOffset, INPUT_FRAME_BYTES);
  let flags = 0;
  for (const [key, bit] of Object.entries(FLAG)) if (intent[key]) flags |= bit;
  view.setUint32(0, tick >>> 0, true);
  view.setUint8(4, flags);
  view.setInt16(5, q16(intent.move.x, AXIS), true);
  view.setInt16(7, q16(intent.move.y, AXIS), true);
  view.setInt16(9, q16(intent.lean.x, AXIS), true);
  view.setInt16(11, q16(intent.lean.y, AXIS), true);
  view.setInt16(13, q16(intent.guardAbs.x, AXIS), true);
  view.setInt16(15, q16(intent.guardAbs.y, AXIS), true);
  view.setUint16(17, Math.round(Math.max(0, Math.min(1, finite(intent.crouch))) * CROUCH), true);
  view.setInt16(19, q16(intent.guardDelta.x, DELTA), true);
  view.setInt16(21, q16(intent.guardDelta.y, DELTA), true);
  view.setInt16(23, q16(intent.extendDelta, DELTA), true);
  view.setInt16(25, q16(intent.turn, DELTA), true);
  return out;
}

/** Unpack a frame into a (new or reused) intent. Returns { tick, intent }. */
export function decodeInputFrame(bytes, intent = createIntent()) {
  if (!bytes || bytes.byteLength < INPUT_FRAME_BYTES) throw new RangeError('input frame too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, INPUT_FRAME_BYTES);
  const flags = view.getUint8(4);
  for (const [key, bit] of Object.entries(FLAG)) intent[key] = (flags & bit) !== 0;
  intent.move.set(view.getInt16(5, true) / AXIS, view.getInt16(7, true) / AXIS);
  intent.lean.set(view.getInt16(9, true) / AXIS, view.getInt16(11, true) / AXIS);
  intent.guardAbs.set(view.getInt16(13, true) / AXIS, view.getInt16(15, true) / AXIS);
  intent.crouch = view.getUint16(17, true) / CROUCH;
  intent.guardDelta.set(view.getInt16(19, true) / DELTA, view.getInt16(21, true) / DELTA);
  intent.extendDelta = view.getInt16(23, true) / DELTA;
  intent.turn = view.getInt16(25, true) / DELTA;
  return { tick: view.getUint32(0, true), intent };
}

/** What the far side will simulate for this intent: encode → decode. */
export function quantizeIntent(intent, out = createIntent()) {
  return decodeInputFrame(encodeInputFrame(intent), out).intent;
}

// ---- Snapshots ---------------------------------------------------------------------------

export const SNAPSHOT_VERSION = 1;

/** Derived, per-frame or presentation-only fields that a snapshot neither needs nor carries. */
// `_ctx` / `_intents` are the Match's per-tick scratch (rebuilt before use every tick).
const SKIP_KEYS = new Set(['events', 'samplers', 'boxSamplers', 'view', '_viewJoints', 'terrain', '_ctx', '_intents']);

function skipValue(v) {
  return v !== null && typeof v === 'object' && (v.isObject3D || v instanceof WarriorRig || v instanceof Longsword);
}

/** Shared objects referenced by identity: the fighters, and constant attack definitions. */
function references(match) {
  const toToken = new Map();
  const fromToken = new Map();
  const add = (obj, token) => {
    toToken.set(obj, token);
    fromToken.set(token, obj);
  };
  match.warriors.forEach((w, i) => add(w, `fighter:${i}`));
  for (const [key, atk] of Object.entries(ATTACKS)) add(atk, `attack:${key}`);
  return { toToken, fromToken };
}

function encodeValue(v, refs, path) {
  if (v === null) return null;
  switch (typeof v) {
    case 'number':
      if (Object.is(v, -0)) return { $n: '-0' };
      return Number.isFinite(v) ? v : { $n: String(v) };
    case 'string':
    case 'boolean':
      return v;
    case 'undefined':
      return { $u: 1 };
    case 'function':
      if (typeof v.getState === 'function') return { $rng: v.getState() };
      throw new TypeError(`snapshot: cannot capture function at ${path}`);
    default:
      break;
  }
  const token = refs.toToken.get(v);
  if (token) return { $ref: token };
  if (v.isVector2) return { $v2: [encodeValue(v.x), encodeValue(v.y)] };
  if (v.isVector3) return { $v3: [encodeValue(v.x), encodeValue(v.y), encodeValue(v.z)] };
  if (v.isQuaternion) return { $q: [encodeValue(v.x), encodeValue(v.y), encodeValue(v.z), encodeValue(v.w)] };
  if (v instanceof Float32Array) return { $f32: Array.from(v, (x) => encodeValue(x)) };
  if (ArrayBuffer.isView(v)) throw new TypeError(`snapshot: unsupported typed array at ${path}`);
  if (v instanceof Map) {
    return { $map: Array.from(v, ([k, x], i) => [encodeValue(k, refs, `${path}<key ${i}>`), encodeValue(x, refs, `${path}<${i}>`)]) };
  }
  if (v instanceof Set) throw new TypeError(`snapshot: unsupported Set at ${path}`);
  if (Array.isArray(v)) return v.map((x, i) => encodeValue(x, refs, `${path}[${i}]`));
  if (Object.isFrozen(v)) throw new TypeError(`snapshot: unregistered shared constant at ${path}`);
  return encodeObject(v, refs, path);
}

function encodeObject(obj, refs, path) {
  const out = {};
  for (const key of Object.keys(obj)) {
    if (SKIP_KEYS.has(key)) continue;
    const v = obj[key];
    if (skipValue(v) || (typeof v === 'function' && typeof v.getState !== 'function')) continue;
    out[key] = encodeValue(v, refs, `${path}.${key}`);
  }
  return out;
}

const decodeNumber = (d) => (typeof d === 'number' ? d : d.$n === '-0' ? -0 : Number(d.$n));

/**
 * Restore `data` into `current` in place where possible (so every object keeps its
 * identity — samplers, aliases and the scene graph stay wired), creating objects only
 * where the snapshot has state the live object lacks (e.g. an AI script in progress).
 */
function restore(current, data, refs) {
  if (data === null || typeof data !== 'object') return data;
  if (Array.isArray(data)) {
    const arr = Array.isArray(current) ? current : [];
    arr.length = data.length;
    for (let i = 0; i < data.length; i++) arr[i] = restore(arr[i], data[i], refs);
    return arr;
  }
  if ('$n' in data) return decodeNumber(data);
  if ('$u' in data) return undefined;
  if ('$ref' in data) {
    const obj = refs.fromToken.get(data.$ref);
    if (!obj) throw new Error(`snapshot: unknown reference ${data.$ref}`);
    return obj;
  }
  if ('$rng' in data) {
    if (typeof current?.setState !== 'function') throw new Error('snapshot: RNG state without a generator');
    current.setState(data.$rng);
    return current;
  }
  if ('$v2' in data) return (current?.isVector2 ? current : new Vector2()).set(...data.$v2.map(decodeNumber));
  if ('$v3' in data) return (current?.isVector3 ? current : new Vector3()).set(...data.$v3.map(decodeNumber));
  if ('$q' in data) return (current?.isQuaternion ? current : new Quaternion()).set(...data.$q.map(decodeNumber));
  if ('$f32' in data) {
    const values = data.$f32.map(decodeNumber);
    if (current instanceof Float32Array && current.length === values.length) {
      current.set(values);
      return current;
    }
    return Float32Array.from(values);
  }
  if ('$map' in data) {
    const map = current instanceof Map ? current : new Map();
    const old = new Map(map);
    map.clear();
    for (const [k, v] of data.$map) {
      const key = restore(undefined, k, refs);
      map.set(key, restore(old.get(key), v, refs));
    }
    return map;
  }
  const obj = current !== null && typeof current === 'object' && !Array.isArray(current) ? current : {};
  for (const key of Object.keys(data)) obj[key] = restore(obj[key], data[key], refs);
  return obj;
}

/**
 * Capture the complete simulation state of a Match. The result is plain JSON data
 * (JSON.stringify / structuredClone safe), including non-finite numbers and -0.
 */
export function createSnapshot(match) {
  const refs = references(match);
  return {
    version: SNAPSHOT_VERSION,
    tick: match.tickCount,
    match: encodeObject(match, refs, 'match'),
    fighters: match.warriors.map((w, i) => encodeObject(w, refs, `fighter${i}`)),
  };
}

/**
 * Make `match` continue exactly as the match the snapshot was taken from. Pending
 * events are discarded; the visible models are re-posed from the restored state.
 */
export function applySnapshot(match, snapshot) {
  if (!snapshot || snapshot.version !== SNAPSHOT_VERSION) {
    throw new Error(`snapshot: unsupported version ${snapshot?.version}`);
  }
  if (snapshot.fighters.length !== match.warriors.length) throw new Error('snapshot: fighter count mismatch');
  const refs = references(match);
  restore(match, snapshot.match, refs);
  match.warriors.forEach((w, i) => restore(w, snapshot.fighters[i], refs));

  match.events.length = 0;
  for (const pair of match.pairs) pair.events.length = 0;
  for (const w of match.warriors) {
    w.events.length = 0;
    w.view.copy(w.curr);
    w.present(1);
    w.rig.root.updateMatrixWorld(true);
  }
  return match;
}
