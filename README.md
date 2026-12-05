# Swords

A browser-based, physics- and IK-driven ancient sword-fighting PvP game. Geometric
skeleton warriors duel with longswords, and the focus is on hyper-realistic control,
body posture and the weight of every movement.

Built with [three.js](https://threejs.org) (`^0.187.0`) and [Vite](https://vite.dev) (`^8.4`),
plain JavaScript ES modules, no other runtime dependencies and no art assets. Everything
is generated in code.

> **Status: Step 4 — first-person, rounds and sound.** The fight is seen from a
> spring-damped camera in the helm's visor line, through a custom optical pipeline (velocity
> motion blur, barrel distortion, chromatic aberration, auto-exposure, grading, grain). Smooth
> low-poly armoured warriors that don't clip through themselves duel in a walled castle
> courtyard, with fully procedural Web Audio foley, a READY → FIGHT → ROUND_OVER →
> MATCH_OVER loop, local 2P and AI-vs-AI spectating, and the netcode plumbing (25-byte input
> frames, bit-exact snapshots) for the PvP to come. Built on Step 2's swept blade
> collisions, parries, binds, hit physics, stamina and sparring AI.

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 87 headless tests: physics, combat, camera, optics, audio, rounds, netcode
npm run build    # production bundle in dist/
```

Click the arena to take up the sword (pointer lock). `Esc` releases the mouse.

## Controls

| Input | Action |
| --- | --- |
| Mouse | Move the hands: your guard, fully analog |
| Wheel | Extend or withdraw the guard (Langort ↔ close guard) |
| LMB hold | Wind up (chamber). Move the mouse to choose the side the cut comes from; raise the hands first for a head-high cut |
| LMB release | Strike. A longer windup gives a bigger, faster, harder cut |
| RMB | Feint: abort a windup, or a cut that has not reached its commitment point |
| F / MMB | Thrust (hold to stay extended) |
| W + attack | Lunge: step in with the cut or thrust |
| Wide guard | Carry the hands far to one side and the blade stands up as a displacement (parry) |
| W A S D | Footwork; you always square up to your opponent |
| Q / E | Lean left / right |
| Space + mouse | Lean the torso freely; pull back to void a thrust |
| C (hold) | Crouch under high cuts. Shift + wheel sets your resting stance depth |
| 1 – 6 | Practice mode for the sparring partner (below) |
| V | Camera: **First-person** (default) → Over-the-shoulder → Free orbit (arrows orbit, `−`/`=` zoom; drag and wheel with the mouse released) |
| B | Optics / comfort and sound panel; frees the mouse so you can drag the sliders |
| M | Mute / unmute (volume slider in the `B` panel; both are saved) |
| G | Local 2P: a second gamepad takes the partner (with a single pad, player 2 gets the pad and player 1 keeps mouse and keyboard) |
| O | AI-vs-AI spectator: an AI takes your sword too; `O` again to take it back |
| R · H · `` ` `` | Instant rematch · controls card · debug view, combat telemetry and frame timing |
| Gamepad | LS move · RS guard / windup side · RT strike · B feint · X thrust · LT crouch (analog) · LB/RB lean · D-pad extension |

### Practice modes

| Key | Mode | What it trains |
| --- | --- | --- |
| 1 | Full sparring | Closes to measure, mixes cuts, lunges and feints, parries your attacks and ripostes |
| 2 | High cuts only | Head-high horizontal cuts: duck with `C` |
| 3 | Lunges only | Lunging thrusts and cuts from long measure: lean back with `Space` + mouse |
| 4 | Oberhau only | Diagonal cuts from above: parry with a wide guard |
| 5 | Defend only | Never attacks; reads your windup and parries (feints work) |
| 6 | Passive dummy | Stands still in guard |

Guards follow the German longsword tradition and are named in the HUD: *Pflug*, *Ochs*,
*Alber*, *Langort*, *Mittelhut*. Windups over the shoulder read as *Vom Tag*. Cuts are
named *Oberhau* (descending), *Mittelhau* (horizontal) and *Unterhau* (rising).

### Matches

First to three rounds. Each round opens with a short **READY** count (inputs locked, both
fighters settle into guard), the judges' bell starts the **FIGHT**, a knock-down ends it
(**ROUND_OVER**: the fallen fighter's ragdoll lies for a few seconds, the score updates;
a double knock-down scores nobody), and the third round won ends the **MATCH**. `R`
starts a rematch at any time.

### First-person optics / comfort and sound (`B`)

Two presets and nine live sliders, plus volume and mute, saved per browser:

| Setting | Raw first-person | Competitive clarity |
| --- | --- | --- |
| Motion blur | 1.0 | 0.45 |
| Camera-motion blur (share of blur from the lens moving) | 0.85 | 0.1 |
| Camera shake / sway (impulses, trauma, horizon tilt, mount softness) | 1.0 | 0.3 |
| Barrel distortion (k1; k2 = 0.45·k1) | 0.14 | 0.04 |
| FOV (horizontal) | 102° | 98° |
| Chromatic aberration | 1.0 | 0.25 |
| Sensor grain | 1.0 | 0.3 |
| Vignette | 1.0 | 0.45 |
| Exposure compensation (with auto exposure) | 0 EV | +0.1 EV |

Shake/sway at 0 holds the horizon level and stiffens the mount (comfort). The inspection
cameras (shoulder, orbit) keep motion blur, exposure and grading but use a clean lens.

## How it works

```
 Input / PlayerIntent ─┐
 SparringAI ───────────┼─▶ WarriorIntent ─▶ CombatController ─▶ target sword pose + posture
 (network, later) ─────┘                              │
                                                      ▼
                    spring-damped posture ─▶ torso FK ─▶ shoulder anchor
                                                      │
                                                      ▼
                         SwordBody (rigid body, torque/force-limited PD "muscles")
                                                      │  reach / body / ground constraints
                                                      ▼
                         full IK pose ─▶ capsule hit volumes, joint samples
                                                      │
                                                      ▼
            CombatSystem: blade↔blade sweep · impulses · binds · blade↔body hits · misses
                                                      │
                                                      ▼
            Match: hitstop · vitals · knock-down (ragdoll) · round / match flow
                                                      │
                                                      ▼
                         events ─▶ FX · HUD · procedural audio · head-camera impulses
```

Everything above the events is the **`Match`**: a fixed 120 Hz, seeded, deterministic
simulation with no rendering. The game wraps it for presentation, the tests drive it
directly, and `net/serialization.js` can encode its inputs and snapshot its whole state.

### Step 1: the body and the blade

- **Fixed-step simulation** (`core/FixedLoop.js`): rendering interpolates between the last
  two `PoseState` snapshots, so motion is smooth at any refresh rate.
- **Device-independent intents** (`core/intent.js`): local input, the AI and later the
  network all produce the same `WarriorIntent`.
- **Combat state machine** (`warrior/CombatController.js`): GUARD → CHAMBER → STRIKE →
  RECOVER, plus FEINT, THRUST and STAGGER. It only ever outputs a *target* pose, muscle
  gains and posture targets.
- **Physical sword** (`physics/SwordBody.js`): a rigid body with anisotropic inertia driven
  by a force/torque-limited PD controller, so lag, overshoot and follow-through come from
  physics, not keyframes. Tip speeds are realistic: about 17 m/s for a snap, 23 m/s for a
  full cut.
- **Spring-damped joints** (`math/springs.js`) for crouch, lean, twist, weight shift and head.
  **Analytical two-bone IK** (`ik/TwoBoneIK.js`) for arms (hands locked to the grip) and
  legs (planted feet). **Procedural footwork** (`warrior/Footwork.js`).

### Step 2: steel and flesh

- **Continuous swept collision** (`physics/collision.js`): blades, crossguards and body
  capsules are segments swept over the tick using each sword's exact rigid motion
  (lerp + slerp from its start-of-tick pose). Sub-steps keep the relative motion per sample
  below the contact radius, and a sign change of the line–line separation between samples
  is bisected as a crossing. Two independent safeguards mean no tunnelling at 25 m/s or
  even 80 m/s.
- **Blade on blade** (`combat/CombatSystem.js`): rewind both swords to the time of impact,
  then a rigid-body impulse between the two contact points. It uses restitution that grows
  with impact speed, Coulomb friction that bites harder edge-on-edge, and the real effective
  mass at each contact, so a tip contact spins a blade away and a forte contact barely moves
  it.
  - **Leverage**: each pair of hands resists with a torque proportional to its lever arm, so
    leverage(A over B) = r_B / (r_A + r_B), where r is the distance from the hands to the
    contact. Strong against weak wins, and a crossguard catch is strongest. The out-levered
    side's muscles are briefly *disrupted*, a committed attack that meets steel is stopped
    and recovers, and both sides pay stamina in proportion to leverage.
  - **Hitstop**: a heavy clash freezes the simulation for 3–5 ticks (25–42 ms). It counts
    whole ticks and samples no input while frozen, so it stays deterministic.
  - **Binds**: contact sustained at low relative speed becomes a bind. The per-tick contact
    resolution (inelastic normal impulse, friction, separation) is the constraint: whoever
    drives their guard harder, with better leverage, pushes the other blade offline. The
    system reports who holds the centreline, and the out-levered side pays stamina to keep
    pressing.
- **Hit volumes** (`combat/Hitboxes.js`): 16 capsules on the bones (head, neck, two-capsule
  breastplate, abdomen, pelvis, upper arms, forearms, thighs, shins), fitted to the
  geometry. The rig is fully posed by IK inside each simulation tick, so the volumes are
  exact, deterministic and swept prev → curr. Ducking and leaning really move them.
- **Hits** (`combat/impact.js`): during the attack's active window, one wound per swing.
  The blow is graded by the blade's velocity at the contact point relative to the target,
  how it lands (edge cut, flat slap or point thrust), and the anatomical zone (head and neck
  lethal, torso heavy, limbs moderate). The blade stops at the body, and the momentum goes
  into the victim's posture springs: the trunk twists, the head snaps and the weight is
  knocked back.
- **Misses**: the closest approach to the vital capsules is tracked, so a miss reports its
  margin and how it was avoided (`ducked`, `leaned back`, `leaned aside`, `stepped away`,
  `out of distance`).
- **Vitals** (`combat/Vitals.js`): health, plus stamina/posture spent on windups, strikes,
  feints, thrusts, lunges, absorbing blows, binds and wild misses. Fatigue weakens the
  muscles. Running dry breaks posture, a short stagger during which any clean hit drops
  you.
- **Knock-down** (`physics/Ragdoll.js`): a lethal blow, or a hit while posture is broken,
  hands the body to a verlet ragdoll. It has 15 joint particles, a cross-braced trunk, a
  soft neck, knees that only bend forward, ground friction, and the dropped sword as its
  own stick. It starts from the exact pose and velocity at the moment of the blow. The
  round resets after a short pause.
- **Sparring partner** (`warrior/SparringAI.js`): drives its fighter only through the same
  `WarriorIntent` a player produces. It closes to real measure, throws mode-specific attacks
  (including lunges), feints, reads your windup to parry on the correct side after a human
  reaction time (and sometimes misreads it), re-reads a switched windup (so feints beat
  it), ripostes after a parry, and steps out of distance to recover stamina.

### Step 3: the first-person lens

(Step 4 moved the mount from the sternum to the head and renamed the files from
`Bodycam*` to `FirstPersonRig` / `LensPipeline` / `LensSettings`; settings saved under
the old name carry over.)

Everything here is presentation: it reads the interpolated pose at the display's frame
rate and never writes to the simulation. A test proves that rendering at irregular frame
rates leaves the 120 Hz results bit-for-bit identical.

- **First-person camera** (`camera/FirstPersonRig.js`): originally an upper-sternum mount
  (head-mounted since Step 4, below). It is steered by the stabilised head and drives the lens through a position spring and a
  rotation spring. Target feed-forward means steady motion is followed without lag, so the
  springs only ring with real jolts.
  - **Neck stabilisation**: when calm, about 35% of the trunk's roll (and some of its pitch
    and twist) reaches the lens, so a lean tilts the horizon but mostly keeps it level.
    Under heavy momentum, staggers or blows, an agitation measure lets the raw tilt through.
  - **Impulses**: footfalls (drop plus roll toward the landing foot), clashes and blocks (a
    flinch away from the contact), blows taken (the head snaps with the blow), blows landed,
    posture breaks and ground impacts. These sit on top of a trauma-squared shake model,
    the Step 2 hitstop, and breathing sway that grows with fatigue. When you go down, the
    lens rides the ragdoll's trunk.
  - Wide lens: horizontal FOV 98–105° (configurable 85–115°), converted to three's vertical
    FOV, with a 3 cm near plane. Your own helm and neck sit on a layer the lens doesn't
    render, but they still cast shadows.
- **Post-processing pipeline** (`render/LensPipeline.js`): custom passes on
  `WebGLRenderTarget`s, compatible with three `0.187` and `ACESFilmicToneMapping`.
  1. **Scene**: rendered to a half-float, 4× MSAA HDR target (linear, not yet tone mapped).
  2. **Velocity buffer**: every mesh is drawn again with an override material that projects
     each vertex with this frame's *and* the previous frame's model and view matrices. Each
     articulated limb and blade is its own mesh with its own history, so motion is exact
     per object. Object motion and camera motion are separated so they can be weighted
     independently.
  3. **Readability response**: motion since the last frame is converted to a fixed 1/90 s
     shutter (the same streak at 60, 144 or 240 Hz), then shaped. There is a dead zone, a
     quadratic onset with a 70 px knee and a soft clamp at 56 px (at 1080p). Guard shifts
     and slow windups stay crisp, a 20 m/s cut smears with real shutter weight, and nothing
     smears into mush.
  4. **Tile max → neighbour max → reconstruction** (McGuire et al. 2012): a depth-aware,
     jittered 15-tap blur along the dominant local motion. A blade streaks across a still
     background, and the background stays pixel-sharp when the lens is still (verified:
     0 px of motion on a calm frame).
  5. **Metering**: centre-weighted log-average luminance on a 64×64 grid, reduced to 1×1
     and adapted like an eye (faster to brightness than to darkness), all on the GPU.
  6. **Lens**: barrel distortion with k1/k2 renormalised so the corners map exactly to the
     corners (no black borders); lateral chromatic aberration concentrated in the outer
     lens and opened up by trauma; auto-exposure; then the renderer's ACES Filmic tone map
     and sRGB output; then a display-space grade (contrast, slight desaturation, cool
     shadows), optical vignette and animated, shadow-weighted sensor grain.
- **Optics panel** (`ui/OpticsPanel.js`, `render/LensSettings.js`): presets, sliders and
  persistence as listed above. The maths behind every shader is mirrored in
  `render/opticsMath.js` and unit-tested.

### Step 4: head camera, sound, rounds and netcode plumbing

- **Mid-air sword freeze, fixed.** A bind that began a tick already pressed past half the
  contact radius was "resolved" by rewinding both swords to the time of impact — t = 0,
  every tick — so both blades could hang motionless for seconds while the fighters walked
  on. Sustained contacts are now resolved at the end of the tick along the pre-contact
  normal (only fresh impacts rewind), and `SwordBody` caps runaway speeds and restores the
  last good pose if anything goes non-finite. `tests/freeze.test.js` spars 45 s across three
  seeds with a scripted bind-presser and fails on the old code.
- **Head-mounted first-person camera.** The lens sits in the visor line, 14 cm ahead of the
  head's centre (clear of the helm's near plane), driven by the same position / rotation
  springs, neck stabilisation, footfall and impact impulses. The ready guard (*Mittelhut*,
  hands forward and a little high) keeps the leading hand, cross and blade in frame; the
  vertical FOV is widened by exactly what the barrel distortion squeezes out, so the
  requested horizontal FOV is what you see. `V` cycles First-person → Over-the-shoulder →
  Free orbit.
- **Warriors** (`warrior/WarriorRig.js`): smooth low-poly plate over a gambeson — lathed helm
  with a visor slit, rounded-box breastplate and faulds, spaulders, couters, gauntlets,
  cuisses, greaves, sabatons — merged per bone and material (≈4.2k triangles, 29 draws per
  fighter, smooth shaded). The tabard is four hinged flaps that open around the thighs, the
  elbows search for a pose clear of the trunk, and the sword's muscles keep its blade out of
  its own owner's capsules. `tests/model.test.js` measures flap, elbow and blade clearance
  across stances, crouches, leans and swings.
- **Castle courtyard** (`world/Courtyard.js`, `world/Landscape.js`): curtain walls with
  instanced merlons and a wall-walk, four round towers with conical roofs and banners, a
  gatehouse with an open gate, cobbles (procedural Worley texture) around the sand, judges'
  table and bell, benches, weapon rack, pells, barrels, crates, hay, torches; beyond the
  walls, pine forest, boulders, grass and a ring of snow-capped mountains fading into
  distance fog. Built from merged batches and instanced meshes (swords and pillars merged
  too): a full frame — shadow, colour and velocity passes plus post — is about 280–340 draw
  calls and 80–90k triangles.
- **Procedural audio** (`audio/CombatAudio.js`, `audio/audioParams.js`): no sound files.
  Clashes ring as five inharmonic partials whose pitch, brightness and ring time follow
  impact speed, edge alignment, leverage and where on the blade it landed; binds scrape
  with filtered noise that follows the sliding speed; blades whoosh with tip speed; blows
  thud through the gambeson and clank on plate by zone; ragdolls hit the sand; footsteps
  crunch; breathing turns laboured as stamina runs out; a judges' bell starts each round.
  Stereo-panned and distance-attenuated from the camera, through a generated courtyard
  reverb and a compressor. The `AudioContext` starts on the first click or key; `M` mutes.
  Every parameter is a pure, clamped function, tested for bounds with NaN, ±Infinity and
  extreme inputs.
- **Round / match loop** (`game/Match.js`): `PHASE.READY / FIGHT / ROUND_OVER / MATCH_OVER`,
  first to N rounds, instant rematch, banners and score in the HUD.
- **Local 2P and spectating**: each fighter is driven by a human input source or its own
  seeded sparring AI (`match.setControl(i, 'human' | 'ai')`). Up to four gamepads are polled
  with latched button edges; `G` hands the partner to a second pad, `O` hands your sword to
  an AI.
- **PvP serialization** (`net/serialization.js`):
  - `encodeInputFrame(intent, tick)` / `decodeInputFrame(bytes)`: 25 bytes per fighter per
    tick (u32 tick, flag bits, int16 axes, uint16 crouch). Quantisation is idempotent, and
    the local player's intent goes through the same codec, so every peer integrates
    identical numbers.
  - `createSnapshot(match)` / `applySnapshot(match, snapshot)`: the complete simulation
    (bodies, swords, springs, footwork, hit volumes, ragdolls, controllers, both AIs and
    their RNG state, binds, swing tracks, round flow) as ~38 KB of plain JSON. A match
    restored from a snapshot continues bit-identically, which is what rollback, late join,
    desync checks and replays need.

### Project layout

```
src/
  main.js                 entry point
  game/Match.js           the simulation: fighters, AIs, combat, hitstop, round / match flow
  game/Game.js            presentation: renderer, world, input, effects, audio, HUD, modes
  game/cameraModes.js     First-person / Over-the-shoulder / Free orbit
  core/                   FixedLoop, Input (KBM + up to 4 gamepads), PlayerIntent, intent
  net/serialization.js    input frames, snapshots (lockstep / rollback plumbing)
  audio/                  CombatAudio (Web Audio synth), audioParams (pure, testable)
  math/                   util, springs
  ik/TwoBoneIK.js         analytical two-bone IK + basis helpers
  physics/                SwordBody (PD-driven rigid sword), collision (swept segments),
                          Ragdoll (verlet knock-downs)
  combat/                 CombatSystem, Hitboxes, Vitals, impact maths
  warrior/                Warrior, WarriorRig, Longsword, CombatController, Footwork,
                          PoseState, SparringAI
  world/                  Arena (sand, sky, lighting), Courtyard (walls, towers, props),
                          Landscape (forest, mountains)
  camera/                 FirstPersonRig (head mount), CameraRig (over the shoulder),
                          OrbitRig (free orbit)
  render/                 LensPipeline (passes and shaders), LensSettings (presets,
                          persistence), opticsMath (the shader maths, testable)
  fx/                     SwordTrail, Particles (sparks, dust)
  ui/                     Hud (vitals, callouts, guard pad, controls, telemetry),
                          OpticsPanel (live tuning)
  debug/                  DebugView (target-pose ghost, hit capsules, IK markers),
                          FrameProfiler (frame, sim and per-pass timing)
tests/                    node:test suites (no browser needed)
```

### Debugging and telemetry

Press `` ` `` to show the hit capsules colour-coded by zone, the wireframe *target* sword the
muscles are chasing, grip, elbow and anchor markers, and the last contact point. The same key
opens the combat telemetry log: clash speed, which part of the blade met it, parry leverage,
edge alignment and hitstop; hit zone, kind, contact speed, edge or point alignment and
damage; and every miss's evasion margin and reason, plus live bind and centreline status.
Above the log, frame timing: smoothed frame time and fps with the worst frame of the last
second, simulation time and ticks per frame, per-pass render time (scene, velocity, blur,
exposure, lens — real GPU time via `EXT_disjoint_timer_query_webgl2` where the browser
offers it, CPU submission time otherwise), draw calls and triangles.

In development builds the game is exposed as `window.__swords`. `__swords.match` is the
simulation, and `__swords.input.inject({ dx, dy, buttons: { 0: true } })` drives the player
without pointer lock.

### Tests

`npm test` runs 87 tests with `node:test`, without a browser:

- sword freeze: 45 s of bind-heavy sparring over three seeds never leaves a blade frozen or
  pinned, and a pre-penetrated sustained contact keeps its slide instead of rewinding;
- head camera: the lens sits in the visor line ahead of the head, the ready guard keeps the
  leading hand, cross and blade tip in frame at long and close measure, FOV compensation,
  and the First-person naming of the camera modes;
- models: triangle and draw budgets, smooth shading, tabard flaps vs thighs, elbows vs
  trunk and the blade vs its owner's body across stances, crouches, leans and swings;
- audio: every synthesis parameter finite and bounded for any input, loudness monotonic
  with impact speed / tip speed / damage, edge-on-edge and strong-on-weak timbre, breathing
  vs stamina, stereo panning, and a silent no-op without Web Audio;
- rounds: READY locks (and drains) inputs, the bell, KO → ROUND_OVER → next round, first to
  N → MATCH_OVER, rematch, double knock-down, AI-vs-AI, local 2P control hand-over;
- serialization: frame size, exact flags, quantisation bounds and idempotence, garbage
  clamping, lockstep peers from the same bytes, JSON snapshots restored into a different
  match continuing bit-identically, rollback, and a snapshot taken mid-knockout;
- frame profiler: smoothing, worst-frame window, sim ticks, per-pass timing, summary;
- first-person: spring stability under hostile frame times (2 kHz to 0.5 s stalls) and
  impulses, under-damped step response, calm vs raw horizon tilt, level horizon at zero
  sway, crouch and lean-back moving the lens, footfall decay, riding the ragdoll, and
  render/simulation decoupling;
- optics maths: velocity projection against the pinhole model, camera-only motion, a shutter
  that is independent of refresh rate, the readability curve, barrel framing (corners stay
  corners at every aspect), exposure adaptation and FOV conversion;
- swept segment collision: no tunnelling at 25 m/s and 80 m/s, a rotating blade cannot
  swing through a parry, near-miss distance;
- leverage (strong vs weak, crossguard, symmetry), strike classification, damage and
  lethality;
- hit validation: one head hit per swing, the blade stops at the body, edge vs flat, no
  self-hits, inactive blades don't wound;
- blade on blade at 25 m/s: caught, separated, never passed through;
- evasion against the real AI: ducking voids high cuts and leaning back voids lunging thrusts
  (zero vital hits), while standing still gets hit;
- parries with the strong, binds, stamina exhaustion and recovery, knock-down, ragdoll and
  round reset, two-minute stability, and bit-for-bit determinism;
- plus the Step 1 suites (IK, springs, sword physics, combat flow, footwork).

## Roadmap

1. ~~**Foundation**: repo, arena, articulated warrior and longsword, two-bone IK,
   spring-damped joints, analog guard / swings / feints / leaning / crouching.~~
2. ~~**Steel and flesh**: swept blade collisions, parries and binds, hit physics,
   stamina/posture, knock-downs, close-range sparring AI.~~
3. ~~**First-person lens**: spring-damped first-person camera, velocity motion blur,
   optical lens and sensor pipeline, live tuning.~~
4. ~~**Head camera, sound, rounds**: visor-line camera, freeze fix, clean low-poly
   warriors, castle courtyard, procedural audio, match loop, local 2P / spectator, input
   frames and snapshots.~~
5. Bind techniques (winding, *Durchwechseln*, thrusts from the bind), grappling at the
   cross, partial disarms; armour zones that turn edges.
6. Networked PvP: rollback over the fixed tick on top of the input frames and snapshots,
   relay / authoritative server, matchmaking.
7. More weapons (arming sword, messer, spear) and more arenas.
