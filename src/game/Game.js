import { ACESFilmicToneMapping, PCFShadowMap, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';
import { CombatAudio } from '../audio/CombatAudio.js';
import { CameraRig } from '../camera/CameraRig.js';
import { FirstPersonRig } from '../camera/FirstPersonRig.js';
import { FixedLoop } from '../core/FixedLoop.js';
import { Input } from '../core/Input.js';
import { PlayerIntent } from '../core/PlayerIntent.js';
import { DebugView } from '../debug/DebugView.js';
import { FrameProfiler } from '../debug/FrameProfiler.js';
import { Particles } from '../fx/Particles.js';
import { SwordTrail } from '../fx/SwordTrail.js';
import { quantizeIntent } from '../net/serialization.js';
import { LensPipeline } from '../render/LensPipeline.js';
import { LensSettings } from '../render/LensSettings.js';
import { Hud } from '../ui/Hud.js';
import { DIFFICULTY, DIFFICULTY_ORDER } from '../warrior/SparringAI.js';
import { FIRST_PERSON_HIDDEN_LAYER } from '../warrior/WarriorRig.js';
import { Battlefield } from '../world/Battlefield.js';
import { getTerrainHeight } from '../world/terrain.js';
import { CAMERA_MODES, nextCameraMode } from './cameraModes.js';
import { CONTROL, DEFAULT_DIFFICULTY, DEFAULT_ENEMIES, Match, OUTCOME, SIM_RATE } from './Match.js';

export { CAMERA_MODES, SIM_RATE };

/** Enemy counts reachable from the number keys (1 → 1v1 … 5 → 1v5). */
export const ENEMY_KEYS = Object.freeze([1, 2, 3, 4, 5]);

const _local = new Vector3();
const _inv = new Quaternion();
const _rot = new Vector3();

/**
 * Presentation shell around the simulation: renderer, battlefield, input, the two cameras,
 * the first-person lens pipeline, effects, sound and HUD. The Match owns everything that
 * matters for the outcome; this class only feeds it the player's input and reads it (at
 * whatever frame rate the display runs), turning its events into sparks, dust, camera
 * impulses, foley and text.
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

    // Clean first-person optics, fixed (no settings panel).
    this.settings = new LensSettings();
    this.pipeline = LensPipeline.isSupported(renderer) ? new LensPipeline(renderer, this.settings) : null;
    // The pipeline draws the scene twice (colour + motion); shadows are refreshed once.
    renderer.shadowMap.autoUpdate = !this.pipeline;
    this.profiler = new FrameProfiler(renderer);
    if (this.pipeline) this.pipeline.profiler = this.profiler;

    this.scene = new Scene();
    this.camera = new PerspectiveCamera(55, container.clientWidth / container.clientHeight, 0.05, 1000);
    this.world = new Battlefield(this.scene, renderer);
    this.world.sun.shadow.camera.layers.enable(FIRST_PERSON_HIDDEN_LAYER);

    this.particles = new Particles(this.scene, getTerrainHeight);
    this.input = new Input(renderer.domElement);
    this.playerIntent = new PlayerIntent(this.input, { pad: () => this.input.pads[0] });
    this.cameraMode = CAMERA_MODES[0].id;
    this.firstPerson = new FirstPersonRig(this.camera, this.settings, { ground: getTerrainHeight });
    this.shoulderCam = new CameraRig(this.camera, { ground: getTerrainHeight });
    this.hud = new Hud(hudRoot);
    this.audio = new CombatAudio();
    this.uiVisible = true;
    this.debugOn = false;
    this.spectating = false;
    if (this.pipeline) for (const p of [this.particles.sparks.points, this.particles.dust.points]) this.pipeline.exclude(p);

    this._buildMatch({ enemies: DEFAULT_ENEMIES, difficulty: DEFAULT_DIFFICULTY });

    // Browsers only start audio from a user gesture: the first click or key unlocks it.
    const unlock = () => this.audio.unlock();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });

    this.hud.overlay.addEventListener('click', () => this.input.requestLock());
    renderer.domElement.addEventListener('click', () => {
      if (!this.input.locked) this.input.requestLock();
    });
    this.input.onLockChange((locked) => this.hud.setLocked(locked));
    this.input.onKey('KeyH', () => this.toggleUi());
    this.input.onKey('Backquote', () => this.toggleDebug());
    this.input.onKey('KeyR', () => this.restart());
    this.input.onKey('KeyV', () => this.cycleCamera());
    this.input.onKey('KeyK', () => this.cycleDifficulty());
    this.input.onKey('KeyO', () => this.toggleSpectate());
    this.input.onKey('KeyM', () => {
      this.audio.toggleMute();
      this.hud.notify(this.audio.muted ? 'SOUND OFF' : 'SOUND ON', 'neutral', 1.2);
    });
    ENEMY_KEYS.forEach((n) => this.input.onKey(`Digit${n}`, () => this.setEnemies(n)));

    this._onResize = this._onResize.bind(this);
    window.addEventListener('resize', this._onResize);
    this.setCameraMode(this.cameraMode);
    this._onResize();

    // The player's intent goes through the same quantisation as network input frames, so a
    // local fight and a networked one integrate identical numbers.
    this._quantized = quantizeIntent(this.playerIntent.intent);
    this._samplePlayer = (dt) => quantizeIntent(this.playerIntent.sample(dt), this._quantized);
    this.loop = new FixedLoop({
      step: 1 / SIM_RATE,
      update: (dt) => this.tick(dt),
      render: (alpha, dt) => this.render(alpha, dt),
    });
  }

  start() {
    this.loop.start();
  }

  /**
   * (Re)build the encounter: the player against `enemies` foes. Fighters, sword trails and
   * debug overlays are swapped in the scene; the fight starts at once.
   */
  _buildMatch({ enemies, difficulty }) {
    const scene = this.scene;
    if (this.match) {
      for (const w of this.match.fighters) w.removeFrom(scene);
      for (const t of this.trails) {
        scene.remove(t.mesh);
        this.pipeline?.include(t.mesh);
        t.mesh.geometry.dispose();
        t.mesh.material.dispose();
      }
      scene.remove(this.debug.group);
      this.pipeline?.include(this.debug.group);
    }
    this.match = new Match({
      seed: 1337,
      enemies,
      difficulty,
      control: [this.spectating ? CONTROL.AI : CONTROL.HUMAN],
    });
    this.player = this.match.player;
    this.warriors = this.match.fighters;
    for (const w of this.warriors) w.addTo(scene);
    this.player.rig.hideFromFirstPerson();

    this.trails = this.warriors.map((_, i) => new SwordTrail({ color: i === 0 ? 0xfff1dc : 0xdce8ff }));
    for (const t of this.trails) scene.add(t.mesh);
    this.debug = new DebugView(scene, this.warriors);
    this.debug.group.visible = this.debugOn && this.uiVisible;
    if (this.pipeline) {
      for (const o of [...this.trails.map((t) => t.mesh), this.debug.group]) this.pipeline.exclude(o);
      this.pipeline.resetHistory();
    }
    this.firstPerson.reset();
    this.shoulderCam.initialised = false;
    this._drainEvents();
  }

  /** Back to the start of the encounter at once (R). */
  restart() {
    this.match.restart();
    this.hud.hideBanner();
  }

  /** 1v1 … 1v5 (number keys). */
  setEnemies(n) {
    if (n === this.match.enemyCount) return;
    this._buildMatch({ enemies: n, difficulty: this.match.difficulty });
    this.hud.hideBanner();
    this.hud.notify(`1 v ${n}`, 'neutral', 1.6);
  }

  /** normal → hard → nightmare (K). */
  cycleDifficulty() {
    const i = DIFFICULTY_ORDER.indexOf(this.match.difficulty);
    const next = DIFFICULTY_ORDER[(i + 1) % DIFFICULTY_ORDER.length];
    this.match.setDifficulty(next);
    this.hud.notify(`AI: ${DIFFICULTY[next].label.toUpperCase()}`, next === 'nightmare' ? 'bad' : 'neutral', 1.8);
  }

  /** Hand your sword to the AI and watch (O); press again to take it back. */
  toggleSpectate() {
    this.spectating = !this.spectating;
    this.match.setControl(0, this.spectating ? CONTROL.AI : CONTROL.HUMAN);
    this.hud.notify(this.spectating ? 'SPECTATING · O to take back your sword' : 'YOUR SWORD', 'neutral', 2.2);
  }

  /** Every piece of UI on or off at once (H): HUD, FPS, guard pad, callouts, debug overlay. */
  toggleUi() {
    this.setUiVisible(!this.uiVisible);
  }

  setUiVisible(visible) {
    this.uiVisible = !!visible;
    this.hud.setVisible(this.uiVisible);
    this.debug.group.visible = this.debugOn && this.uiVisible;
  }

  /** Developer overlay + telemetry (`). Hidden along with everything else under H. */
  toggleDebug() {
    this.debugOn = !this.debugOn;
    this.debug.group.visible = this.debugOn && this.uiVisible;
    this.profiler.setEnabled(this.debugOn);
    this.hud.setTelemetryVisible(this.debugOn);
  }

  setCameraMode(id) {
    this.cameraMode = id;
    const cam = this.camera;
    if (id === 'firstPerson') {
      cam.layers.disable(FIRST_PERSON_HIDDEN_LAYER);
      this.firstPerson.reset();
    } else {
      cam.layers.enable(FIRST_PERSON_HIDDEN_LAYER);
      cam.fov = 55;
      cam.near = 0.05;
      cam.updateProjectionMatrix();
      this.shoulderCam.initialised = false;
    }
    this.pipeline?.resetHistory();
  }

  /** First-person ↔ over-the-shoulder (V). */
  cycleCamera() {
    const next = nextCameraMode(this.cameraMode);
    this.setCameraMode(next.id);
    this.hud.notify(next.label.toUpperCase(), 'neutral', 1.0);
  }

  tick(dt) {
    const t0 = performance.now();
    this.input.pollPads();
    this.match.tick(dt, this._samplePlayer);
    this._drainEvents();
    this.profiler.addSim(performance.now() - t0);
  }

  _drainEvents() {
    const events = this.match.events;
    for (const e of events) this._present(e);
    events.length = 0;
  }

  /** Simulation event → effects, sound, camera impulses and HUD (presentation only). */
  _present(e) {
    this.hud.onEvent(e, this.player, this.match);
    this.audio.onEvent(e, this.player);
    switch (e.type) {
      case 'clash':
        this.particles.emitSparks(e.point, e.normal, 0.25 + e.severity);
        if (e.attacker === this.player || e.defender === this.player) this.shoulderCam.shake(0.12 + e.severity * 0.35);
        this.debug.markContact(e.point);
        break;
      case 'hit':
        this.particles.emitSparks(e.point, e.point.clone().sub(e.target.anchor).normalize(), 0.15 + e.damage / 120);
        this.particles.emitDust(e.point, 0.4 + e.damage / 60, { color: 0x8f8778, spread: 0.08 });
        this.shoulderCam.shake(e.target === this.player ? 0.25 + e.damage / 120 : 0.06 + e.damage / 300);
        this.debug.markContact(e.point);
        break;
      case 'thud':
        this.particles.emitDust(e.point, Math.min(1.5, e.speed / 3), { color: 0x8a7a58 });
        if (e.who === this.player) this.shoulderCam.shake(0.2);
        break;
      case 'fight':
        this.pipeline?.resetHistory();
        this.firstPerson.reset();
        this.shoulderCam.initialised = false;
        break;
      case 'over':
        if (e.outcome === OUTCOME.VICTORY) this.shoulderCam.shake(0.05);
        break;
      default:
        break;
    }
    this._kickHead(e);
  }

  /** Map combat events to physical impulses on the head-mounted camera. */
  _kickHead(e) {
    const cam = this.firstPerson;
    const me = this.player;
    const toLocal = (v) => _local.copy(v).applyQuaternion(_inv.copy(cam.quaternion).invert());
    switch (e.type) {
      case 'clash': {
        if (e.attacker !== me && e.defender !== me) return;
        const s = e.severity;
        // Steel meeting steel jars the arms; the head flinches away from the contact.
        const side = Math.sign(toLocal(_rot.subVectors(e.point, cam.position)).x) || 1;
        cam.kick({ rotation: _rot.set(0.5 + 1.1 * s, -side * 1.4 * s, side * 1.1 * s), trauma: 0.12 + 0.45 * s });
        break;
      }
      case 'hit': {
        const s = Math.min(1.6, e.damage / 45);
        if (e.target === me) {
          // The blow snaps the head with it.
          const d = toLocal(e.direction);
          cam.kick({
            rotation: _rot.set((0.8 - d.y * 1.8) * s, -d.x * 3.2 * s, -d.x * 2.6 * s),
            translation: e.direction.clone().multiplyScalar(0.8 * s),
            trauma: 0.35 + 0.5 * s,
          });
        } else if (e.attacker === me) {
          cam.kick({ rotation: _rot.set(0.5 * s, 0, 0), trauma: 0.06 + 0.15 * s });
        }
        break;
      }
      case 'broken':
        if (e.who === me) cam.kick({ rotation: _rot.set(-0.7, 0.2, 1.1), trauma: 0.35 });
        break;
      case 'step':
        if (e.who === me) cam.footfall(e.foot, e.speed);
        break;
      case 'thud':
        if (e.who === me) cam.kick({ rotation: _rot.set(1.2, 0, 0.8), trauma: Math.min(0.6, e.speed / 6) });
        break;
      default:
        break;
    }
  }

  render(alpha, frameDt) {
    const prof = this.profiler;
    prof.beginFrame();
    this.renderTime += frameDt;
    const firstPerson = this.cameraMode === 'firstPerson';
    this.warriors.forEach((w, i) => {
      w.present(alpha);
      w.sword.object.updateMatrixWorld();
      // A head-mounted view has no trails: there the motion blur does that job.
      this.trails[i].mesh.visible = !firstPerson;
      this.trails[i].update(w.sword.object, w.down ? 0 : w.tipSpeed, this.renderTime);
    });
    this.particles.update(frameDt);

    const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
    if (firstPerson) this.firstPerson.update(frameDt, this.player, aspect);
    else this.shoulderCam.update(frameDt, this.player);
    this.world.update(this.renderTime, this.camera, this.player.view.rootPos);
    this.particles.setProjection(this.renderer.domElement.height, this.camera.fov);
    this.audio.setListener(this.camera);
    this.audio.update(frameDt, this.match);

    this.debug.update(frameDt);
    this.hud.update(frameDt, {
      match: this.match,
      intent: this.playerIntent.intent,
      debug: this.debugOn,
      profiler: prof,
      controlLabel: this.spectating ? 'spectating' : '',
    });

    const trauma = firstPerson ? this.firstPerson.trauma : this.shoulderCam.trauma;
    if (this.pipeline) {
      this.pipeline.render(this.scene, this.camera, frameDt, { trauma, lens: firstPerson });
    } else {
      prof.begin('scene');
      this.renderer.render(this.scene, this.camera);
      prof.end('scene');
    }
    prof.endFrame(frameDt);
  }

  _onResize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.pipeline?.setSize(w, h, this.renderer.getPixelRatio());
  }
}
