import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createIntent } from '../src/core/intent.js';
import { CAMERA_MODES } from '../src/game/cameraModes.js';
import { Match } from '../src/game/Match.js';
import { DEFAULT_PRESET, LensSettings, PRESETS } from '../src/render/LensSettings.js';

// ---- A minimal DOM, enough for the HUD to build itself in Node -----------------------------

let drawCalls = 0;

class FakeClassList {
  constructor(node) {
    this.node = node;
  }
  _set() {
    return new Set(this.node.className.split(/\s+/).filter(Boolean));
  }
  _write(set) {
    this.node.className = [...set].join(' ');
  }
  add(...names) {
    const s = this._set();
    for (const n of names) s.add(n);
    this._write(s);
  }
  remove(...names) {
    const s = this._set();
    for (const n of names) s.delete(n);
    this._write(s);
  }
  toggle(name, force) {
    const on = force === undefined ? !this.contains(name) : !!force;
    if (on) this.add(name);
    else this.remove(name);
    return on;
  }
  contains(name) {
    return this._set().has(name);
  }
}

class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.className = '';
    this.textContent = '';
    this.children = [];
    this.parent = null;
    this.style = {};
    this.classList = new FakeClassList(this);
  }
  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes) {
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener() {}
  getContext() {
    return new Proxy(
      {},
      {
        get: () => () => drawCalls++,
        set: () => true,
      },
    );
  }
}

globalThis.window ??= { devicePixelRatio: 1 };
globalThis.document ??= { createElement: (tag) => new FakeNode(tag) };

const { CONTROLS, Hud } = await import('../src/ui/Hud.js');
const { Game } = await import('../src/game/Game.js');

function frame(hud, match) {
  hud.update(1 / 60, { match, intent: createIntent(), debug: false, profiler: null, controlLabel: '' });
}

test('H hides every piece of UI at once — and brings it all back', () => {
  const root = new FakeNode('div');
  const hud = new Hud(root);
  const match = new Match({ seed: 1 });
  // Everything the HUD draws hangs directly off its root: vitals, enemy count, callouts,
  // banner, state card, guard pad, telemetry, the pause card and the FPS counter.
  for (const part of [hud.callout, hud.banner, hud.telemetry, hud.overlay, hud.fps]) assert.equal(part.parent, root);
  assert.ok(root.children.length >= 8, `${root.children.length} top-level HUD parts`);
  for (const child of root.children) assert.equal(child.parent, root);

  // The stylesheet hides every child of a hidden HUD.
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /#hud\.hud-off\s*>\s*\*\s*\{\s*display:\s*none\s*!important;?\s*\}/);

  drawCalls = 0;
  frame(hud, match);
  assert.ok(drawCalls > 0, 'the guard pad draws while visible');

  assert.equal(hud.toggleVisible(), false);
  assert.ok(root.classList.contains('hud-off'));
  drawCalls = 0;
  for (let i = 0; i < 10; i++) frame(hud, match);
  assert.equal(drawCalls, 0, 'nothing is drawn while hidden');

  assert.equal(hud.toggleVisible(), true);
  assert.ok(!root.classList.contains('hud-off'));
});

test('the game toggles the debug overlay with the rest of the UI and restores it', () => {
  const hud = new Hud(new FakeNode('div'));
  const game = Object.create(Game.prototype);
  Object.assign(game, { hud, uiVisible: true, debugOn: true, debug: { group: { visible: true } } });
  game.toggleUi();
  assert.equal(game.uiVisible, false);
  assert.ok(hud.root.classList.contains('hud-off'));
  assert.equal(game.debug.group.visible, false, 'the 3D debug overlay hides too');
  game.toggleUi();
  assert.equal(game.uiVisible, true);
  assert.equal(game.debug.group.visible, true, 'and comes back as it was');
  game.debugOn = false;
  game.setUiVisible(false);
  game.setUiVisible(true);
  assert.equal(game.debug.group.visible, false, 'an overlay that was off stays off');
});

test('no settings panel: clean first-person optics are fixed, B does nothing', () => {
  assert.ok(!existsSync(new URL('../src/ui/OpticsPanel.js', import.meta.url)), 'the optics panel is gone');
  assert.ok(!existsSync(new URL('../src/camera/OrbitRig.js', import.meta.url)), 'the free orbit camera is gone');
  assert.equal(Game.prototype.toggleOptics, undefined);
  const src = readFileSync(new URL('../src/game/Game.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /KeyB/);
  for (const [key] of CONTROLS) assert.doesNotMatch(key, /\bB\b/);

  // The locked-in look: clean, not stored anywhere, same every launch.
  assert.equal(DEFAULT_PRESET, 'clean');
  const a = new LensSettings();
  const b = new LensSettings();
  assert.deepEqual(a.values(), b.values());
  for (const [k, v] of Object.entries(PRESETS.clean)) assert.equal(a[k], v, k);
  assert.ok(a.fov >= 90 && a.fov <= 110, 'a wide but natural head-mounted FOV');

  // The controls card documents the step 5 keys.
  const keys = CONTROLS.map(([k]) => k).join(' ');
  for (const k of ['Shift', 'Tab', 'V', 'H', 'R', 'K']) assert.ok(keys.includes(k), k);
  assert.equal(CAMERA_MODES.length, 2);
});
