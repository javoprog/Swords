import { ACESFilmicToneMapping, PCFShadowMap, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { CameraRig } from '../camera/CameraRig.js';
import { FixedLoop } from '../core/FixedLoop.js';
import { Input } from '../core/Input.js';
import { PlayerIntent } from '../core/PlayerIntent.js';
import { DebugView } from '../debug/DebugView.js';
import { Particles } from '../fx/Particles.js';
import { SwordTrail } from '../fx/SwordTrail.js';
import { Hud } from '../ui/Hud.js';
import { PRACTICE_MODES } from '../warrior/SparringAI.js';
import { Arena } from '../world/Arena.js';
import { Match, SIM_RATE } from './Match.js';

export { SIM_RATE };

/**
 * Presentation shell around the simulation: renderer, world, input, camera, effects and
 * HUD. The Match owns everything that matters for the outcome; this class only reads it
 * and turns its events into sparks, dust, shake and text.
 */
export class Game {
  constructor(container, hudRoot) {
    this.container = container;
    this.renderTime = 0;

    const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new Scene();
    this.camera = new PerspectiveCamera(55, container.clientWidth / container.clientHeight, 0.05, 400);
    this.arena = new Arena(this.scene, renderer);

    this.match = new Match({ seed: 1337, mode: 'full' });
    this.player = this.match.player;
    this.partner = this.match.partner;
    this.warriors = this.match.warriors;
    for (const w of this.warriors) w.addTo(this.scene);

    this.trails = [new SwordTrail({ color: 0xfff1dc }), new SwordTrail({ color: 0xdce8ff })];
    for (const t of this.trails) this.scene.add(t.mesh);
    this.particles = new Particles(this.scene);

    this.input = new Input(renderer.domElement);
    this.playerIntent = new PlayerIntent(this.input);
    this.cameraRig = new CameraRig(this.camera);
    this.debug = new DebugView(this.scene, this.warriors);
    this.hud = new Hud(hudRoot);

    this.hud.overlay.addEventListener('click', () => this.input.requestLock());
    renderer.domElement.addEventListener('click', () => {
      if (!this.input.locked) this.input.requestLock();
    });
    this.input.onLockChange((locked) => this.hud.setLocked(locked));
    this.input.onKey('KeyH', () => this.hud.toggleHelp());
    this.input.onKey('Backquote', () => {
      this.debug.toggle();
      this.hud.setTelemetryVisible(this.debug.visible);
    });
    this.input.onKey('KeyP', () => this.setMode(this.match.ai.mode === 'passive' ? 'full' : 'passive'));
    this.input.onKey('KeyR', () => this.match.restart());
    PRACTICE_MODES.forEach((m, i) => this.input.onKey(`Digit${i + 1}`, () => this.setMode(m.id)));

    this._onResize = this._onResize.bind(this);
    window.addEventListener('resize', this._onResize);
    this._onResize();

    this._sample = (dt) => this.playerIntent.sample(dt);
    this.loop = new FixedLoop({
      step: 1 / SIM_RATE,
      update: (dt) => this.tick(dt),
      render: (alpha, dt) => this.render(alpha, dt),
    });
  }

  start() {
    this.loop.start();
  }

  setMode(id) {
    this.match.ai.setMode(id);
    const mode = PRACTICE_MODES.find((m) => m.id === id);
    this.hud.showBanner(mode.label.toUpperCase(), 1.2);
  }

  tick(dt) {
    this.match.tick(dt, this._sample);
    const events = this.match.events;
    for (const e of events) this._present(e);
    events.length = 0;
  }

  /** Simulation event → effects and HUD (presentation only). */
  _present(e) {
    this.hud.onEvent(e, this.player);
    switch (e.type) {
      case 'clash':
        this.particles.emitSparks(e.point, e.normal, 0.25 + e.severity);
        this.cameraRig.shake(0.12 + e.severity * 0.35);
        this.debug.markContact(e.point);
        break;
      case 'hit':
        this.particles.emitSparks(e.point, e.point.clone().sub(e.target.anchor).normalize(), 0.15 + e.damage / 120);
        this.particles.emitDust(e.point, 0.4 + e.damage / 60, { color: 0x8f8778, spread: 0.08 });
        this.cameraRig.shake(e.target === this.player ? 0.25 + e.damage / 120 : 0.1 + e.damage / 250);
        this.debug.markContact(e.point);
        break;
      case 'thud':
        this.particles.emitDust(e.point, Math.min(1.5, e.speed / 3));
        if (e.who === this.player) this.cameraRig.shake(0.2);
        break;
      default:
        break;
    }
  }

  render(alpha, frameDt) {
    this.renderTime += frameDt;
    this.warriors.forEach((w, i) => {
      w.present(alpha);
      w.sword.object.updateMatrixWorld();
      this.trails[i].update(w.sword.object, w.down ? 0 : w.tipSpeed, this.renderTime);
    });
    this.arena.update(this.renderTime);
    this.particles.update(frameDt);
    this.cameraRig.update(frameDt, this.player);
    this.debug.update(frameDt);
    this.hud.update(frameDt, { match: this.match, intent: this.playerIntent.intent, debug: this.debug.visible });
    this.renderer.render(this.scene, this.camera);
  }

  _onResize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.particles.setViewportHeight(h * this.renderer.getPixelRatio());
  }
}
