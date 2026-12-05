# Swords

A browser-based, physics- and IK-driven ancient sword-fighting PvP game. Geometric
skeleton warriors duel with longswords, and the focus is on hyper-realistic control,
body posture and the weight of every movement.

Built with [three.js](https://threejs.org) (`^0.187.0`) and [Vite](https://vite.dev) (`^8.4`),
plain JavaScript ES modules, no other runtime dependencies and no art assets. Everything
is generated in code.

> **Status: Step 2 — steel and flesh.** Swept blade-on-blade collisions with parries,
> deflections and binds; capsule hit volumes with damage by speed, edge alignment and
> anatomy; health, stamina/posture and ragdoll knock-downs with round resets; and a
> close-range sparring partner with practice modes. Networking comes later (see the roadmap).

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # collision, impact, IK, springs, sword physics and headless duels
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
  camera/CameraRig.js     duel camera with impact shake
  fx/                     SwordTrail, Particles (sparks, dust)
  ui/Hud.js               vitals, callouts, guard pad, controls, telemetry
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

`npm test` runs 44 tests with `node:test`, without a browser:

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
3. Bind techniques (winding, *Durchwechseln*, thrusts from the bind), grappling at the
   cross, partial disarms; armour zones that turn edges.
4. Networked PvP: authoritative server, client prediction and rollback over the fixed
   tick (the `Match` and `WarriorIntent` are already shaped for it).
5. Matchmaking, more weapons (arming sword, messer, spear), more arenas, sound.
