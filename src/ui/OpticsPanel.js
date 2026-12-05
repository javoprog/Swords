import { PRESETS, SETTINGS_SPEC } from '../render/LensSettings.js';

function el(tag, className, parent, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
}

const PRESET_LABELS = { raw: 'Raw first-person', clarity: 'Competitive clarity' };

/**
 * Collapsible "Optics / comfort" panel (B): the first-person lens, the camera and sound.
 * Opening it releases the mouse so the sliders can be dragged with a real mouse while the
 * fight keeps running behind it.
 */
export class OpticsPanel {
  constructor(root, settings, { onClose, cycleCamera, cameraLabel, pipelineAvailable = true, audio = null } = {}) {
    this.settings = settings;
    this.audio = audio;
    this.cameraLabel = cameraLabel;
    this.open = false;
    this.panel = el('div', 'hud-panel hud-optics hidden', root);

    const head = el('div', 'hud-optics-head', this.panel);
    el('div', 'hud-help-title', head, 'First-person optics / comfort');
    const close = el('button', 'hud-optics-close', head, '×');
    close.title = 'Close (B)';
    close.addEventListener('click', () => onClose?.());

    const presets = el('div', 'hud-optics-presets', this.panel);
    this.presetButtons = {};
    for (const name of Object.keys(PRESETS)) {
      const b = el('button', 'hud-optics-preset', presets, PRESET_LABELS[name] ?? name);
      b.addEventListener('click', () => settings.applyPreset(name));
      this.presetButtons[name] = b;
    }

    this.rows = {};
    for (const spec of SETTINGS_SPEC) {
      const row = el('label', 'hud-optics-row', this.panel);
      el('span', 'hud-optics-label', row, spec.label);
      const input = el('input', null, row);
      input.type = 'range';
      input.min = spec.min;
      input.max = spec.max;
      input.step = spec.step;
      const value = el('span', 'hud-optics-value', row);
      input.addEventListener('input', () => settings.set(spec.key, Number(input.value)));
      this.rows[spec.key] = { input, value, spec };
    }

    const auto = el('label', 'hud-optics-row hud-optics-check', this.panel);
    el('span', 'hud-optics-label', auto, 'Auto exposure');
    this.autoInput = el('input', null, auto);
    this.autoInput.type = 'checkbox';
    this.autoInput.addEventListener('change', () => settings.set('autoExposure', this.autoInput.checked));

    if (audio) {
      const vol = el('label', 'hud-optics-row', this.panel);
      el('span', 'hud-optics-label', vol, 'Volume');
      this.volumeInput = el('input', null, vol);
      Object.assign(this.volumeInput, { type: 'range', min: 0, max: 1, step: 0.01 });
      this.volumeValue = el('span', 'hud-optics-value', vol);
      this.volumeInput.addEventListener('input', () => {
        audio.unlock();
        audio.setVolume(Number(this.volumeInput.value));
        this.sync();
      });
      const sound = el('label', 'hud-optics-row hud-optics-check', this.panel);
      el('span', 'hud-optics-label', sound, audio.available ? 'Sound (M)' : 'Sound — Web Audio unavailable');
      this.soundInput = el('input', null, sound);
      this.soundInput.type = 'checkbox';
      this.soundInput.disabled = !audio.available;
      this.soundInput.addEventListener('change', () => {
        audio.unlock();
        audio.setMuted(!this.soundInput.checked);
      });
    }

    const cam = el('div', 'hud-optics-camera', this.panel);
    this.cameraButton = el('button', 'hud-optics-preset', cam, '');
    this.cameraButton.addEventListener('click', () => {
      cycleCamera?.();
      this.sync();
    });

    el(
      'div',
      'hud-optics-note',
      this.panel,
      pipelineAvailable
        ? 'B closes · click the arena to fight again · settings and volume are saved in this browser'
        : 'Post-processing unavailable on this GPU (no float render targets): camera settings only',
    );

    settings.onChange(() => this.sync());
    this.sync();
  }

  setOpen(open) {
    this.open = open;
    this.panel.classList.toggle('hidden', !open);
    if (open) this.sync();
  }

  sync() {
    const s = this.settings;
    for (const { input, value, spec } of Object.values(this.rows)) {
      input.value = s[spec.key];
      const v = s[spec.key];
      value.textContent = spec.key === 'fov' ? `${Math.round(v)}°` : spec.step < 0.05 ? v.toFixed(2) : v.toFixed(2).replace(/0$/, '');
    }
    this.autoInput.checked = !!s.autoExposure;
    if (this.audio) {
      this.volumeInput.value = this.audio.volume;
      this.volumeValue.textContent = `${Math.round(this.audio.volume * 100)}%`;
      this.soundInput.checked = !this.audio.muted;
    }
    for (const [name, b] of Object.entries(this.presetButtons)) b.classList.toggle('active', s.preset === name);
    if (this.cameraLabel) this.cameraButton.textContent = `Camera: ${this.cameraLabel()} (V)`;
  }
}
