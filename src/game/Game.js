import { ACESFilmicToneMapping, PCFShadowMap, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';
import { CombatAudio } from '../audio/CombatAudio.js';
import { CameraRig } from '../camera/CameraRig.js';
import { FirstPersonRig } from '../camera/FirstPersonRig.js';
import { OrbitRig } from '../camera/OrbitRig.js';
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
import { OpticsPanel } from '../ui/OpticsPanel.js';
import { PRACTICE_MODES } from '../warrior/SparringAI.js';
import { FIRST_PERSON_HIDDEN_LAYER } from '../warrior/WarriorRig.js';
import { Arena } from '../world/Arena.js';
import { CAMERA_MODES } from './cameraModes.js';
import { CONTROL, Match, READY_TIME, ROUNDS_TO_WIN, SIM_RATE } from './Match.js';

export { CAMERA_MODES, SIM_RATE };

/** Who holds which sword: you vs the AI, two local players, or two AIs to watch. */
export const PLAY_MODES = Object.freeze({
  solo: { control: [CONTROL.HUMAN, CONTROL.AI], label: 'vs AI', names: ['You', 'Partner'] },
  local2p: { control: [CONTROL.HUMAN, CONTROL.HUMAN], label: 'local 2P', names: ['Player 1', 'Player 2'] },
  spectate: { control: [CONTROL.AI, CONTROL.AI], label: 'AI vs AI', names: ['Red (AI)', 'Blue (AI)'] },
});

const _local = new Vector3();
const _inv = new Quaternion();
const _rot = new Vector3();

/**
 * Presentation shell around the simulation: renderer, world, input, cameras, the
 * first-person lens pipeline, effects, sound and HUD. The Match owns everything that
 * matters for the outcome; this class only feeds it inputs and reads it (at whatever frame
 * rate the display runs), turning its events into sparks, dust, camera impulses, foley
 * and text.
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

    this.settings = new LensSettings();
    this.pipeline = LensPipeline.isSupported(renderer) ? new LensPipeline(renderer, this.settings) : null;
    // The pipeline draws the scene twice (colour + motion); shadows are refreshed once.
    renderer.shadowMap.autoUpdate = !this.pipeline;
    this.profiler = new FrameProfiler(renderer);
    if (this.pipeline) this.pipeline.profiler = this.profiler;

    this.scene = new Scene();
    this.camera = new PerspectiveCamera(55, container.clientWidth / container.clientHeight, 0.05, 400);
    this.arena = new Arena(this.scene, renderer);
    this.arena.sun.shadow.camera.layers.enable(FIRST_PERSON_HIDDEN_LAYER);

    this.match = new Match({ seed: 1337, mode: 'full', countdown: READY_TIME, roundsToWin: ROUNDS_TO_WIN });
    this.player = this.match.player;
    this.partner = this.match.partner;
    this.warriors = this.match.warriors;
    for (const w of this.warriors) w.addTo(this.scene);
    this.player.rig.hideFromFirstPerson();
    this.playMode = 'solo';

    this.trails = [new SwordTrail({ color: 0xfff1dc }), new SwordTrail({ color: 0xdce8ff })];
    for (const t of this.trails) this.scene.add(t.mesh);
    this.particles = new Particles(this.scene);

    this.input = new Input(renderer.domElement);
    // Player 1: keyboard + mouse and the first pad. Player 2 (local 2P): their own pad —
    // the second one, or the only one if player 1 stays on keyboard and mouse.
    this.playerIntent = new PlayerIntent(this.input, { pad: () => this._padFor(0) });
    this.partnerIntent = new PlayerIntent(this.input, { keyboardMouse: false, pad: () => this._padFor(1) });
    this.cameraMode = CAMERA_MODES[0].id;
    this.firstPerson = new FirstPersonRig(this.camera, this.settings);
    this.shoulderCam = new CameraRig(this.camera);
    this.orbitCam = new OrbitRig(this.camera, renderer.domElement, this.input);
    this.debug = new DebugView(this.scene, this.warriors);
    this.hud = new Hud(hudRoot);
    this.audio = new CombatAudio();

    if (this.pipeline) {
      for (const o of [this.particles.sparks.points, this.particles.dust.points, ...this.trails.map((t) => t.mesh), this.debug.group]) {
        this.pipeline.exclude(o);
      }
    }

    this.optics = new OpticsPanel(hudRoot, this.settings, {
      onClose: () => this.toggleOptics(false),
      cycleCamera: () => this.cycleCamera(),
      cameraLabel: () => CAMERA_MODES.find((m) => m.id === this.cameraMode).label,
      pipelineAvailable: !!this.pipeline,
      audio: this.audio,
    });

    // Browsers only start audio from a user gesture: the first click or key unlocks it.
    const unlock = () => this.audio.unlock();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });

    this.hud.overlay.addEventListener('click', () => this.input.requestLock());
    renderer.domElement.addEventListener('click', () => {
      if (!this.input.locked && !this.optics.open) this.input.requestLock();
    });
    this.input.onLockChange((locked) => this.hud.setLocked(locked, this.optics.open));
    this.input.onKey('KeyH', () => this.hud.toggleHelp());
    this.input.onKey('Backquote', () => {
      this.debug.toggle();
      this.profiler.setEnabled(this.debug.visible);
      this.hud.setTelemetryVisible(this.debug.visible);
    });
    this.input.onKey('KeyP', () => this.setMode(this.match.ai.mode === 'passive' ? 'full' : 'passive'));
    this.input.onKey('KeyR', () => this.rematch());
    this.input.onKey('KeyV', () => this.cycleCamera());
    this.input.onKey('KeyB', () => this.toggleOptics());
    this.input.onKey('KeyM', () => {
      this.audio.toggleMute();
      this.optics.sync();
      this.hud.showBanner(this.audio.muted ? 'SOUND OFF' : 'SOUND ON', 0.8);
    });
    this.input.onKey('KeyG', () => this.setPlayMode(this.playMode === 'local2p' ? 'solo' : 'local2p'));
    this.input.onKey('KeyO', () => this.setPlayMode(this.playMode === 'spectate' ? 'solo' : 'spectate'));
    PRACTICE_MODES.forEach((m, i) => this.input.onKey(`Digit${i + 1}`, () => this.setMode(m.id)));

    this._onResize = this._onResize.bind(this);
    window.addEventListener('resize', this._onResize);
    this.setCameraMode(this.cameraMode);
    this._onResize();

    // Local intents go through the same quantisation as network input frames, so a
    // local match and a networked one integrate identical numbers.
    this._quantized = [quantizeIntent(this.playerIntent.intent), quantizeIntent(this.partnerIntent.intent)];
    this._samplePlayer = (dt) => quantizeIntent(this.playerIntent.sample(dt), this._quantized[0]);
    this._samplePartner = (dt) => quantizeIntent(this.partnerIntent.sample(dt), this._quantized[1]);
    this.loop = new FixedLoop({
      step: 1 / SIM_RATE,
      update: (dt) => this.tick(dt),
      render: (alpha, dt) => this.render(alpha, dt),
    });
    for (const e of this.match.events) this._present(e);
    this.match.events.length = 0;
  }

  start() {
    this.loop.start();
  }

  setMode(id) {
    this.match.setMode(id);
    const mode = PRACTICE_MODES.find((m) => m.id === id);
    this.hud.showBanner(mode.label.toUpperCase(), 1.2);
  }

  /** solo (you vs AI) · local2p (second gamepad takes the partner) · spectate (AI vs AI). */
  setPlayMode(id) {
    const mode = PLAY_MODES[id];
    if (!mode || id === this.playMode) return;
    const was = this.playMode;
    this.playMode = id;
    mode.control.forEach((who, i) => this.match.setControl(i, who));
    this.hud.setNames(mode.names);
    // One shared screen: watch from outside the helmet unless you are fighting alone.
    if (id !== 'solo' && this.cameraMode === 'firstPerson') this.setCameraMode('orbit');
    if (id === 'solo' && was !== 'solo') this.setCameraMode('firstPerson');
    const hint =
      id === 'local2p'
        ? this.input.padCount >= 2
          ? 'player 2: second gamepad'
          : this.input.padCount === 1
            ? 'player 2: the gamepad · player 1: mouse & keyboard'
            : 'connect a gamepad for player 2'
        : id === 'spectate'
          ? 'O to take back your sword'
          : '';
    this.rematch();
    this.hud.notify(hint ? `${mode.label.toUpperCase()} · ${hint}` : mode.label.toUpperCase(), 'neutral', 3);
  }

  _padFor(slot) {
    const pads = this.input.pads;
    if (this.playMode !== 'local2p') return slot === 0 ? pads[0] : null;
    if (this.input.padCount >= 2) return pads[slot];
    return slot === 1 ? pads[0] : null;
  }

  rematch() {
    this.match.rematch();
    this.hud.hideBanner();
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
      this.orbitCam.initialised = false;
    }
    this.orbitCam.active = id === 'orbit';
    this.pipeline?.resetHistory();
    this.optics?.sync();
  }

  cycleCamera() {
    const i = CAMERA_MODES.findIndex((m) => m.id === this.cameraMode);
    const next = CAMERA_MODES[(i + 1) % CAMERA_MODES.length];
    this.setCameraMode(next.id);
    this.hud.showBanner(next.label.toUpperCase(), 1.0);
  }

  /** Open/close the optics panel. Opening frees the mouse so the sliders can be used. */
  toggleOptics(force) {
    const open = force === undefined ? !this.optics.open : force;
    this.optics.setOpen(open);
    if (open) {
      this.hud.toggleHelp(false);
      if (document.pointerLockElement) document.exitPointerLock();
    }
    this.hud.setLocked(this.input.locked, open);
  }

  tick(dt) {
    const t0 = performance.now();
    this.input.pollPads();
    this.match.tick(dt, this._samplePlayer, this._samplePartner);
    const events = this.match.events;
    for (const e of events) this._present(e);
    events.length = 0;
    this.profiler.addSim(performance.now() - t0);
  }

  /** Simulation event → effects, sound, camera impulses and HUD (presentation only). */
  _present(e) {
    this.hud.onEvent(e, this.player, this.match);
    this.audio.onEvent(e);
    switch (e.type) {
      case 'clash':
        this.particles.emitSparks(e.point, e.normal, 0.25 + e.severity);
        this.shoulderCam.shake(0.12 + e.severity * 0.35);
        this.debug.markContact(e.point);
        break;
      case 'hit':
        this.particles.emitSparks(e.point, e.point.clone().sub(e.target.anchor).normalize(), 0.15 + e.damage / 120);
        this.particles.emitDust(e.point, 0.4 + e.damage / 60, { color: 0x8f8778, spread: 0.08 });
        this.shoulderCam.shake(e.target === this.player ? 0.25 + e.damage / 120 : 0.1 + e.damage / 250);
        this.debug.markContact(e.point);
        break;
      case 'thud':
        this.particles.emitDust(e.point, Math.min(1.5, e.speed / 3));
        if (e.who === this.player) this.shoulderCam.shake(0.2);
        break;
      case 'round':
        this.pipeline?.resetHistory();
        this.firstPerson.reset();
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
    this.arena.update(this.renderTime);
    this.particles.update(frameDt);

    const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
    if (firstPerson) this.firstPerson.update(frameDt, this.player, aspect);
    else if (this.cameraMode === 'shoulder') this.shoulderCam.update(frameDt, this.player);
    else this.orbitCam.update(frameDt, this.warriors);
    this.particles.setProjection(this.renderer.domElement.height, this.camera.fov);
    this.audio.setListener(this.camera);
    this.audio.update(frameDt, this.match);

    this.debug.update(frameDt);
    this.hud.update(frameDt, {
      match: this.match,
      intent: this.playerIntent.intent,
      debug: this.debug.visible,
      profiler: prof,
      controlLabel: PLAY_MODES[this.playMode].label,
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
