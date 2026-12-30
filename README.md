# PITCHLINE XI — 11v11 Draw-The-Line Browser Football

A purely client-side 3D browser football game inspired by *Score!*, scaled up to a full **11 v 11** tactical match against a computer opponent. No backend, no database — runs 100% in the browser and deploys statically on GitHub Pages.

**Live Play:** https://1cg1.github.io/footy-game/

## Features
- **Draw-the-line 11v11 gameplay:** Drag from the ball to pass, play through-balls, loft crosses, dribble, and bend curved shots with real Magnus physics.
- **Off-ball & defensive control:** Drag from any off-ball teammate to send them on a curved run. When defending, tap the opponent ball carrier to press, or drag your own defenders to mark, cover lanes, or slide tackle.
- **Dynamic Score!-style slow-motion:** Time slows smoothly while you have the ball or draw lines, with optional *Smooth Slow-Mo*, *Freeze Draw*, and *Fast Flow* modes.
- **One-touch queueing:** Draw your next pass or volley while an incoming pass is still mid-air!
- **Full 5-minute matches:** Two 2:30 halves with end swaps, kick-offs, throw-ins, corners, goal kicks, optional offside calls, half-time stats & live formation switching, and penalty shootouts for ties.
- **Play a Friend (1v1 Online P2P):** Share a **6-character join code** or 1-click `?join=CODE` invite link to play head-to-head browser-to-browser via WebRTC (powered by Trystero, no game server or database required). Supports **Tactical Slow-Mo** (capped per possession) or **Live Real-Time** tempo and simultaneous lock-in penalty shootouts.
- **Semi-realistic stylised 3D graphics:** Three.js golden-hour stadium with mown grass stripes, billowing dynamic goal nets, articulated 22-player kits & numbers, animated crowd wave, grass/confetti particles, curved flight ribbons, and a 2D tactical minimap.
- **Procedural Web Audio:** Synthesized kicks, net swish, metallic post clang, referee whistles, and dynamic crowd ambience (no external audio assets).

## Controls
- **Desktop / Mouse or Trackpad:** Click & drag on the pitch to draw passes, curves, shots, runs, or defensive marks. Hold `Shift` (or right-drag) to force a lofted pass/cross.
- **Mobile / Touch:** Drag directly with your finger — responsive touch controls with `touch-action: none`.
- **Shortcuts:** `C` cycle camera (`TV` / `PRO` / `HIGH`), `1 / 2 / 3` defensive mentality (`High Press` / `Balanced` / `Low Block`), `Space` pause/resume slow-mo while holding the ball, `Esc` pause/cancel draw.

## Local Development
```bash
npm install
npm run dev
npm test
npm run build
```
