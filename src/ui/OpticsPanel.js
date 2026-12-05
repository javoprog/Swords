import { PRESETS, SETTINGS_SPEC } from '../render/BodycamSettings.js';

function el(tag, className, parent, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
}

const PRESET_LABELS = { raw: 'Raw bodycam', clarity: 'Competitive clarity' };

/**
 * Collapsible "Bodycam optics / comfort" panel (B). Opening it releases the mouse so the
 * sliders can be dragged with a real mouse while the fight keeps running behind it.
 */
export class OpticsPanel {
  constructor(root, settings, { onClose, cycleCamera, cameraLabel, pipelineAvailable = true } = {}) {
    this.settings = settings;
    this.cameraLabel = cameraLabel;
    this.open = false;
    this.panel = el('div', 'hud-panel hud-optics hidden', root);

    const head = el('div', 'hud-optics-head', this.panel);
    el('div', 'hud-help-title', head, 'Bodycam optics / comfort');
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
        ? 'B closes · click the arena to fight again · settings are saved in this browser'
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
    for (const [name, b] of Object.entries(this.presetButtons)) b.classList.toggle('active', s.preset === name);
    if (this.cameraLabel) this.cameraButton.textContent = `Camera: ${this.cameraLabel()} (V)`;
  }
}
