/**
 * Live-tunable look of the first-person camera: optics, motion blur and camera physics. Values persist
 * per browser (localStorage) so a dialled-in balance survives reloads.
 */

export const SETTINGS_SPEC = Object.freeze([
  { key: 'motionBlur', label: 'Motion blur', min: 0, max: 1.5, step: 0.05 },
  { key: 'cameraBlur', label: 'Camera-motion blur', min: 0, max: 1, step: 0.05 },
  { key: 'shake', label: 'Camera shake / sway', min: 0, max: 1.5, step: 0.05 },
  { key: 'distortion', label: 'Barrel distortion', min: 0, max: 0.3, step: 0.01 },
  { key: 'fov', label: 'FOV (horizontal °)', min: 85, max: 115, step: 1 },
  { key: 'chromatic', label: 'Chromatic aberration', min: 0, max: 2, step: 0.05 },
  { key: 'grain', label: 'Sensor grain', min: 0, max: 2, step: 0.05 },
  { key: 'vignette', label: 'Vignette', min: 0, max: 1.5, step: 0.05 },
  { key: 'exposureComp', label: 'Exposure (EV)', min: -1.5, max: 1.5, step: 0.1 },
]);

export const PRESETS = Object.freeze({
  /** Raw first-person: the full lens, the full shutter, the full body. */
  raw: Object.freeze({
    motionBlur: 1.0,
    cameraBlur: 0.85,
    shake: 1.0,
    distortion: 0.14,
    fov: 102,
    chromatic: 1.0,
    grain: 1.0,
    vignette: 1.0,
    exposureComp: 0,
    autoExposure: true,
  }),
  /** Competitive clarity: blades still streak, but the world holds still and reads clean. */
  clarity: Object.freeze({
    motionBlur: 0.45,
    cameraBlur: 0.1,
    shake: 0.3,
    distortion: 0.04,
    fov: 98,
    chromatic: 0.25,
    grain: 0.3,
    vignette: 0.45,
    exposureComp: 0.1,
    autoExposure: true,
  }),
});

const STORAGE_KEY = 'swords.lens.v1';
const LEGACY_KEYS = ['swords.bodycam.v1'];

export class LensSettings {
  constructor({ persist = true } = {}) {
    this.persist = persist && typeof window !== 'undefined';
    this.listeners = [];
    this.preset = 'raw';
    Object.assign(this, PRESETS.raw);
    this._load();
  }

  values() {
    const out = { autoExposure: this.autoExposure };
    for (const { key } of SETTINGS_SPEC) out[key] = this[key];
    return out;
  }

  set(key, value) {
    const spec = SETTINGS_SPEC.find((s) => s.key === key);
    if (spec) value = Math.min(spec.max, Math.max(spec.min, Number(value)));
    if (this[key] === value) return;
    this[key] = value;
    this.preset = 'custom';
    this._changed();
  }

  applyPreset(name) {
    const preset = PRESETS[name];
    if (!preset) return;
    Object.assign(this, preset);
    this.preset = name;
    this._changed();
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  _changed() {
    this._save();
    for (const fn of this.listeners) fn(this);
  }

  _load() {
    if (!this.persist) return;
    try {
      // Settings saved under the old "bodycam" key carry over once.
      let raw = window.localStorage.getItem(STORAGE_KEY);
      for (const key of LEGACY_KEYS) {
        if (raw) break;
        raw = window.localStorage.getItem(key);
      }
      if (!raw) return;
      const data = JSON.parse(raw);
      for (const { key, min, max } of SETTINGS_SPEC) {
        if (typeof data[key] === 'number' && Number.isFinite(data[key])) this[key] = Math.min(max, Math.max(min, data[key]));
      }
      if (typeof data.autoExposure === 'boolean') this.autoExposure = data.autoExposure;
      if (typeof data.preset === 'string') this.preset = data.preset;
    } catch {
      // Storage blocked or corrupt: fall back to the defaults.
    }
  }

  _save() {
    if (!this.persist) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...this.values(), preset: this.preset }));
    } catch {
      // Storage unavailable (private mode): settings simply don't persist.
    }
  }
}
