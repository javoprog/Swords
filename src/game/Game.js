import { ACESFilmicToneMapping, PCFShadowMap, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { CameraRig } from '../camera/CameraRig.js';
import { FixedLoop } from '../core/FixedLoop.js';
import { Input } from '../core/Input.js';
import { PlayerIntent } from '../core/PlayerIntent.js';
import { DebugView } from '../debug/DebugView.js';
import { SwordTrail } from '../fx/SwordTrail.js';
import { Hud } from '../ui/Hud.js';
import { SparringAI } from '../warrior/SparringAI.js';
import { Warrior } from '../warrior/Warrior.js';
import { Arena } from '../world/Arena.js';

export const SIM_RATE = 120; // Hz
const MIN_SEPARATION = 0.85; // m between fighters' centres

const PLAYER_SPAWN = new Vector3(0, 0, 2.2);
const PARTNER_SPAWN = new Vector3(0, 0, -2.2);

/** Owns the renderer, the world, both fighters and the fixed-step loop. */
export class Game {
  constructor(container, hudRoot) {
    this.container = container;
    this.time = 0;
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

    this.player = new Warrior({ name: 'Player', accent: 0x8e2a22, position: PLAYER_SPAWN, yaw: 0 });
    this.partner = new Warrior({ name: 'Partner', accent: 0x23407a, position: PARTNER_SPAWN, yaw: Math.PI });
    this.player.opponent = this.partner;
    this.partner.opponent = this.player;
    this.warriors = [this.player, this.partner];
    for (const w of this.warriors) w.addTo(this.scene);

    this.trails = [new SwordTrail({ color: 0xfff1dc }), new SwordTrail({ color: 0xdce8ff })];
    for (const t of this.trails) this.scene.add(t.mesh);

    this.input = new Input(renderer.domElement);
    this.playerIntent = new PlayerIntent(this.input);
    this.ai = new SparringAI(1337);
    this.cameraRig = new CameraRig(this.camera);
    this.debug = new DebugView(this.scene, this.warriors);
    this.hud = new Hud(hudRoot);

    this.hud.overlay.addEventListener('click', () => this.input.requestLock());
    renderer.domElement.addEventListener('click', () => {
      if (!this.input.locked) this.input.requestLock();
    });
    this.input.onLockChange((locked) => this.hud.setLocked(locked));
    this.input.onKey('KeyH', () => this.hud.toggleHelp());
    this.input.onKey('Backquote', () => this.debug.toggle());
    this.input.onKey('KeyP', () => {
      this.ai.enabled = !this.ai.enabled;
    });
    this.input.onKey('KeyR', () => this.reset());

    this._onResize = this._onResize.bind(this);
    window.addEventListener('resize', this._onResize);

    this.loop = new FixedLoop({
      step: 1 / SIM_RATE,
      update: (dt) => this.tick(dt),
      render: (alpha, dt) => this.render(alpha, dt),
    });
  }

  start() {
    this.loop.start();
  }

  reset() {
    this.player.spawn(PLAYER_SPAWN, 0);
    this.partner.spawn(PARTNER_SPAWN, Math.PI);
  }

  tick(dt) {
    this.time += dt;
    const playerIntent = this.playerIntent.sample(dt);
    const partnerIntent = this.ai.sample(dt, this.partner, this.player);
    this.player.tick(dt, playerIntent, this.time);
    this.partner.tick(dt, partnerIntent, this.time + 1.3);
    this._separate();
  }

  /** Fighters can't occupy the same ground. */
  _separate() {
    const a = this.player.curr.rootPos;
    const b = this.partner.curr.rootPos;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const d = Math.hypot(dx, dz);
    if (d < MIN_SEPARATION && d > 1e-6) {
      const push = (MIN_SEPARATION - d) / 2 / d;
      a.x -= dx * push;
      a.z -= dz * push;
      b.x += dx * push;
      b.z += dz * push;
    }
  }

  render(alpha, frameDt) {
    this.renderTime += frameDt;
    this.warriors.forEach((w, i) => {
      w.present(alpha);
      w.sword.object.updateMatrixWorld();
      this.trails[i].update(w.sword.object, w.tipSpeed, this.renderTime);
    });
    this.arena.update(this.renderTime);
    this.cameraRig.update(frameDt, this.player);
    this.debug.update();
    this.hud.update(frameDt, { player: this.player, ai: this.ai, intent: this.playerIntent.intent });
    this.renderer.render(this.scene, this.camera);
  }

  _onResize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}
