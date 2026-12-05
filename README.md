# Swords

A browser-based, physics- and IK-driven ancient sword-fighting PvP game. Geometric
skeleton warriors duel with longswords, and the focus is on hyper-realistic control,
body posture and the weight of every movement.

Built with [three.js](https://threejs.org) (`^0.187.0`) and [Vite](https://vite.dev) (`^8.4`),
plain JavaScript ES modules, no other runtime dependencies and no art assets. Everything
is generated in code.

> **Status: Step 1 — foundation.** One player against a scripted sparring partner in an
> arena. Blade contact, damage and networking come in later steps (see the roadmap).

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # IK, springs, sword physics and headless combat simulations
npm run build    # production bundle in dist/
```

Click the arena to take up the sword (pointer lock). `Esc` releases the mouse.

## Controls

| Input | Action |
| --- | --- |
| Mouse | Move the hands: your guard, fully analog |
| Wheel | Extend or withdraw the guard (Langort ↔ close guard) |
| LMB hold | Wind up (chamber). Move the mouse to choose the side the cut comes from |
| LMB release | Strike. A longer windup gives a bigger, faster, harder cut |
| RMB | Feint: abort a windup, or a cut that has not reached its commitment point |
| F / MMB | Thrust (hold to stay extended) |
| W A S D | Footwork; you always square up to your opponent |
| Q / E | Lean left / right |
| Space + mouse | Lean the torso freely (analog, both axes) |
| C (hold) | Crouch. Shift + wheel sets your resting stance depth |
| R · P · H · `` ` `` | Reset · pause the partner · controls card · debug view |
| Gamepad | LS move · RS guard / windup side · RT strike · B feint · X thrust · LT crouch (analog) · LB/RB lean · D-pad extension |

Guards follow the German longsword tradition and are named in the HUD: *Pflug*, *Ochs*,
*Alber*, *Langort*, *Mittelhut*; windups over the shoulder read as *Vom Tag*. Cuts are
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
                    PoseState snapshot (120 Hz) ──interpolate──▶ WarriorRig: two-bone IK
                                                                  arms → grip, legs → feet
```

- **Fixed-step simulation** (`core/FixedLoop.js`): the world ticks at 120 Hz. Rendering
  interpolates between the last two `PoseState` snapshots, so motion is smooth at any
  refresh rate and the simulation is deterministic (seeded RNG, no `Math.random` in the
  sim). That is groundwork for lockstep or rollback netcode.
- **Device-independent intents** (`core/intent.js`): local input, the AI and later the
  network all produce the same `WarriorIntent`, so the simulation never knows who is
  driving.
- **Combat state machine** (`warrior/CombatController.js`): GUARD → CHAMBER → STRIKE →
  RECOVER, plus FEINT and THRUST. It never moves the sword directly. It outputs a
  *target* pose relative to the shoulders and a muscle-gain profile. A cut starts from
  where the sword physically is, so a snap from guard is short and a full windup is a big
  arc. The true edge always leads.
- **Physical sword** (`physics/SwordBody.js`): the blade plus the moving share of the
  hands is a rigid body with anisotropic inertia (cheap to roll, expensive to swing),
  driven toward the target by a PD controller with finite force and torque. Gravity is
  only partly compensated. Momentum, lag, overshoot and follow-through come from this, not
  from keyframes. Position-based constraints keep both grips within arm's reach, the hands
  in front of the chest and the steel above the sand.
- **Spring-damped joints** (`math/springs.js`): crouch, lean, twist, weight shift and
  head look are joint DOFs with implicit-Euler springs (unconditionally stable) and hard
  limits. The body coils into windups, unwinds through cuts, leans into acceleration and
  keeps its eyes level on the opponent.
- **Analytical two-bone IK** (`ik/TwoBoneIK.js`): law-of-cosines solver with pole
  vectors, used for both arms (hands locked to the grip, with shoulder protraction for
  long reaches) and both legs (planted feet, knees tracking the toes).
- **Procedural footwork** (`warrior/Footwork.js`): feet stay planted until the body
  outgrows them, then step one at a time to a velocity-predicted landing spot. The pelvis
  drops automatically if a stance would over-extend a leg.
- **Rig** (`warrior/WarriorRig.js`): a bone hierarchy of `Object3D`s dressed in faceted
  primitives (helm, breastplate, tabard, plated limbs). Lighting is image-based, baked
  from the procedural sky so the steel reads as steel.

### Project layout

```
src/
  main.js                 entry point
  game/Game.js            renderer, world, fighters, loop
  core/                   FixedLoop, Input (KBM + gamepad), PlayerIntent, intent
  math/                   util, springs
  ik/TwoBoneIK.js         analytical two-bone IK + basis helpers
  physics/SwordBody.js    PD-driven rigid sword
  warrior/                Warrior, WarriorRig, Longsword, CombatController, Footwork,
                          PoseState, SparringAI
  world/Arena.js          arena, sky, lighting, environment map
  camera/CameraRig.js     duel camera
  fx/SwordTrail.js        speed-gated blade trail
  ui/Hud.js               HUD, analog guard pad, controls card
  debug/DebugView.js      target-pose ghost, IK markers
tests/                    node:test suites (no browser needed)
```

### Debugging

Press `` ` `` in game to show the wireframe *target* sword the muscles are chasing, the
grip and elbow markers, and the shoulder anchor. In development builds the game is exposed
as `window.__swords`. `__swords.input.inject({ dx, dy, buttons: { 0: true } })` drives the
player without pointer lock, which is useful for automation.

## Roadmap

1. **Foundation** (this step): repo, arena, articulated warrior + longsword, two-bone IK,
   spring-damped joints, analog guard / swings / feints / leaning / crouching.
2. Blade-on-blade and blade-on-body collision (swept capsules), binds, parries and edge
   alignment that matters.
3. Hit detection with momentum-based damage, armour zones, stagger and balance.
4. Stamina, fatigue in the muscle model, footwork refinements (passing steps, voids).
5. Networked PvP: authoritative server, client prediction / rollback over the fixed tick.
6. Matchmaking, more weapons (arming sword, messer, spear), arenas.
