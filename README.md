# Swords

A browser-based, physics- and IK-driven ancient sword-fighting PvP game. Geometric
skeleton warriors duel with longswords, and the focus is on hyper-realistic control,
body posture and the weight of every movement.

Built with [three.js](https://threejs.org) (`^0.187.0`) and [Vite](https://vite.dev) (`^8.4`),
plain JavaScript ES modules, no other runtime dependencies and no art assets. Everything
is generated in code.

> **Status: Step 3 — bodycam.** The fight is seen through a body-worn first-person camera
> on a spring-damped sternum mount, through a custom post-processing pipeline:
> per-object velocity motion blur tuned for combat readability, barrel distortion, edge
> chromatic aberration, auto-exposure, ACES grading, vignette and sensor grain, all
> live-tunable. Built on Step 2's swept blade collisions, parries, binds, hit physics,
> stamina and close-range sparring AI. Networking comes later (see the roadmap).

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # camera, optics, collision, impact, IK, springs, physics, headless duels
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
| V | Camera: **Bodycam FP** (default) → Over-the-shoulder → Free orbit (arrows orbit, `−`/`=` zoom; drag and wheel with the mouse released) |
| B | Bodycam optics / comfort panel; frees the mouse so you can drag the sliders |
| R · H · `` ` `` | Restart the match · controls card · debug view and combat telemetry |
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

### Bodycam optics / comfort (`B`)

Two presets and nine live sliders, saved per browser:

| Setting | Raw bodycam | Competitive clarity |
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
            Match: hitstop · vitals · knock-down (ragdoll) · rounds ─▶ events ─▶ FX / HUD
```

Everything above the last arrow is the **`Match`**: a fixed 120 Hz, seeded, deterministic
simulation with no rendering. The game wraps it for presentation, and the tests drive it
directly.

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

### Step 3: the bodycam

Everything here is presentation: it reads the interpolated pose at the display's frame
rate and never writes to the simulation. A test proves that rendering at irregular frame
rates leaves the 120 Hz results bit-for-bit identical.

- **Body-worn camera** (`camera/BodycamRig.js`): an upper-sternum mount, just above the
  breastplate, so your own hands, cross and blade sit right in front of the lens. It is
  steered by the stabilised head and drives the lens through a position spring and a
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
- **Post-processing pipeline** (`render/BodycamPipeline.js`): custom passes on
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
- **Optics panel** (`ui/OpticsPanel.js`, `render/BodycamSettings.js`): presets, sliders and
  persistence as listed above. The maths behind every shader is mirrored in
  `render/opticsMath.js` and unit-tested.

### Project layout

```
src/
  main.js                 entry point
  game/Match.js           the simulation: fighters, AI, combat, hitstop, rounds
  game/Game.js            presentation: renderer, world, input, effects, HUD
  core/                   FixedLoop, Input (KBM + gamepad), PlayerIntent, intent
  math/                   util, springs
  ik/TwoBoneIK.js         analytical two-bone IK + basis helpers
  physics/                SwordBody (PD-driven rigid sword), collision (swept segments),
                          Ragdoll (verlet knock-downs)
  combat/                 CombatSystem, Hitboxes, Vitals, impact maths
  warrior/                Warrior, WarriorRig, Longsword, CombatController, Footwork,
                          PoseState, SparringAI
  world/Arena.js          arena, sky, lighting, environment map
  camera/                 BodycamRig (first person), CameraRig (over the shoulder),
                          OrbitRig (free orbit)
  render/                 BodycamPipeline (passes and shaders), BodycamSettings (presets,
                          persistence), opticsMath (the shader maths, testable)
  fx/                     SwordTrail, Particles (sparks, dust)
  ui/                     Hud (vitals, callouts, guard pad, controls, telemetry),
                          OpticsPanel (live tuning)
  debug/DebugView.js      target-pose ghost, hit capsules, IK markers, contact marker
tests/                    node:test suites (no browser needed)
```

### Debugging and telemetry

Press `` ` `` to show the hit capsules colour-coded by zone, the wireframe *target* sword the
muscles are chasing, grip, elbow and anchor markers, and the last contact point. The same key
opens the combat telemetry log: clash speed, which part of the blade met it, parry leverage,
edge alignment and hitstop; hit zone, kind, contact speed, edge or point alignment and
damage; and every miss's evasion margin and reason, plus live bind and centreline status.

In development builds the game is exposed as `window.__swords`. `__swords.match` is the
simulation, and `__swords.input.inject({ dx, dy, buttons: { 0: true } })` drives the player
without pointer lock.

### Tests

`npm test` runs 59 tests with `node:test`, without a browser:

- bodycam: spring stability under hostile frame times (2 kHz to 0.5 s stalls) and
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
3. ~~**Bodycam**: spring-damped body-worn first-person camera, velocity motion blur,
   optical lens and sensor pipeline, live tuning.~~
4. Bind techniques (winding, *Durchwechseln*, thrusts from the bind), grappling at the
   cross, partial disarms; armour zones that turn edges.
5. Networked PvP: authoritative server, client prediction and rollback over the fixed
   tick (the `Match` and `WarriorIntent` are already shaped for it).
6. Matchmaking, more weapons (arming sword, messer, spear), more arenas, sound.
