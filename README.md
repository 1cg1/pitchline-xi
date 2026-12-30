# PITCHLINE XI — 11v11 Draw-The-Line Browser Football

A purely client-side 3D browser football game inspired by *Score!*, scaled up to a full **11 v 11** tactical match against a computer opponent. No backend, no database — runs 100% in the browser and deploys statically on GitHub Pages.

**Live Play:** https://1cg1.github.io/pitchline-xi/

## Features
- **WASD movement + click-first 11v11 gameplay:** Move with the ball using `WASD` (or Arrow keys), and click anywhere for a straight floor pass or straight low driven shot at goal. Hold `Ctrl` to bend passes/shots (click for smart auto-curl or drag to shape the curve), and hold `Shift` for lobbed passes and air shots (`Ctrl`+`Shift` combines both).
- **AI-assisted defence with manual player control:** Your team handles defence and movement automatically (`AI Auto`). Click any of your outfield players to take control and move them with `WASD` (click the same player or empty pitch to hand back to AI). Hold `Ctrl` (or toggle `Press`) to close down the ball carrier, or hold `Shift` (or toggle `Cover`) to hold shape and block passing lanes. Drag directly from an off-ball teammate while attacking to send them on a run.
- **Dynamic Score!-style slow-motion:** Time slows smoothly while you have the ball or draw lines, with optional *Smooth Slow-Mo*, *Freeze Draw*, and *Fast Flow* modes.
- **One-touch queueing:** Draw your next pass or volley while an incoming pass is still mid-air!
- **Full 5-minute matches:** Two 2:30 halves with end swaps, kick-offs, throw-ins, corners, goal kicks, optional offside calls, half-time stats & live formation switching, and penalty shootouts for ties.
- **Play a Friend (1v1 Online P2P):** Share a **6-character join code** or 1-click `?join=CODE` invite link to play head-to-head browser-to-browser via WebRTC (powered by Trystero, no game server or database required). Supports **Tactical Slow-Mo** (capped per possession) or **Live Real-Time** tempo and simultaneous lock-in penalty shootouts.
- **Semi-realistic stylised 3D graphics:** Three.js golden-hour stadium with mown grass stripes, billowing dynamic goal nets, articulated 22-player kits & numbers, animated crowd wave, grass/confetti particles, curved flight ribbons, and a 2D tactical minimap.
- **Procedural Web Audio:** Synthesized kicks, net swish, metallic post clang, referee whistles, and dynamic crowd ambience (no external audio assets).

## Controls
- **Moving with the ball:** `W` `A` `S` `D` (or Arrow keys) to dribble and move freely at live speed.
- **Passing:** `Click` = Straight floor pass · `Ctrl` + Click/Drag = Curved pass · `Shift` + Click = Lobbed pass (`Ctrl`+`Shift` = curved lob).
- **Shooting (click goal):** `Click` = Straight low driven shot · `Ctrl` + Click/Drag = Curved shot · `Shift` + Click = Air shot (`Ctrl`+`Shift` = curved air shot).
- **Defending (AI auto-moves):** Default `AI Auto` handles defence and movement automatically. Click one of your outfield players to control them with `WASD` (click them again or empty pitch to return to AI). Hold `Ctrl` (+ Click) to **Press** the ball carrier, or hold `Shift` (+ Click) to **Cover** lanes and block passes.
- **Off-ball runs:** While attacking, drag directly from an off-ball teammate to command a run.
- **Mobile / Touch:** Tap anywhere to pass or shoot; use the bottom pills (`Straight`, `Curve`, `Lob / Air`, and `AI Auto` / `Press` / `Cover`).
- **Shortcuts:** `?` / `H` open Controls reference, `C` cycle camera (`TV` / `PRO` / `HIGH`), `1 / 2 / 3` toggle `Press` / `AI Auto` / `Cover`, `Space` pause/resume slow-mo while holding the ball, `Esc` close/cancel/pause.

## Local Development
```bash
npm install
npm run dev
npm test
npm run build
```
