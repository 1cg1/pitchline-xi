import './style.css';
import { SoundEngine } from './audio/sound';
import { FIXED_DT } from './engine/constants';
import { resolveDrawnStroke } from './engine/inputResolver';
import { MatchSimulation } from './engine/simulation';
import { TacticalRadar } from './render/radar';
import { GameRenderer } from './render/renderer';
import type {
  CameraMode,
  DrawPreview,
  DrawToolMode,
  MatchConfigPrefs,
  Vec2,
} from './types/game';
import { GameHud } from './ui/hud';

const PREFS_KEY = 'pitchline-xi-prefs-v1';

const DEFAULT_PREFS: MatchConfigPrefs = {
  homeClubId: 'albion-azure',
  awayClubId: 'crimson-athletic',
  homeFormation: '4-3-3',
  difficulty: 'pro',
  slowMoMode: 'smooth',
  offsideEnabled: true,
  cameraMode: 'broadcast',
  muted: false,
};

function loadPrefs(): MatchConfigPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<MatchConfigPrefs>;
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(prefs: MatchConfigPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

function pickAwayFormation(homeForm: MatchConfigPrefs['homeFormation']) {
  const options = ['4-3-3', '4-4-2', '3-5-2', '4-2-3-1'] as const;
  return options.find((f) => f !== homeForm) ?? '4-4-2';
}

function bootstrap(): void {
  const app = document.getElementById('app')!;
  const root = document.createElement('div');
  root.id = 'game-root';
  app.appendChild(root);

  const prefs = loadPrefs();
  const sim = new MatchSimulation({
    homeClubId: prefs.homeClubId,
    awayClubId: prefs.awayClubId,
    homeFormation: prefs.homeFormation,
    awayFormation: pickAwayFormation(prefs.homeFormation),
    difficulty: prefs.difficulty,
    slowMoMode: prefs.slowMoMode,
    offsideEnabled: prefs.offsideEnabled,
  });

  const sound = new SoundEngine(prefs.muted);
  let drawToolMode: DrawToolMode = 'auto';
  let paused = false;
  let shiftHeld = false;

  const hud = new GameHud(root, prefs, {
    onStartMatch: () => {
      sound.unlock();
      paused = false;
      hud.setPaused(false);
      activeStroke = [];
      currentPreview = null;
      sim.isDrawing = false;
      drawToolMode = 'auto';
      hud.setDrawModeActive('auto');
      sim.resetMatch({
        homeClubId: prefs.homeClubId,
        awayClubId: prefs.awayClubId,
        homeFormation: prefs.homeFormation,
        awayFormation: pickAwayFormation(prefs.homeFormation),
        difficulty: prefs.difficulty,
        slowMoMode: prefs.slowMoMode,
        offsideEnabled: prefs.offsideEnabled,
      });
      sim.startMatch();
    },
    onStartSecondHalf: () => {
      sound.unlock();
      activeStroke = [];
      currentPreview = null;
      sim.startSecondHalf();
    },
    onStartShootout: () => {
      sound.unlock();
      activeStroke = [];
      currentPreview = null;
      sim.startShootout();
    },
    onMainMenu: () => {
      paused = false;
      hud.setPaused(false);
      activeStroke = [];
      currentPreview = null;
      sim.isDrawing = false;
      sim.resetMatch();
    },
    onTogglePause: () => {
      if (sim.phase === 'PRE_MATCH' || sim.phase === 'HALFTIME' || sim.phase === 'FULLTIME') return;
      paused = !paused;
      activeStroke = [];
      currentPreview = null;
      sim.isDrawing = false;
      hud.setPaused(paused);
    },
    onCycleCamera: () => {
      const order: CameraMode[] = ['broadcast', 'score', 'tactical'];
      prefs.cameraMode = order[(order.indexOf(prefs.cameraMode) + 1) % order.length];
      hud.setCameraLabel(prefs.cameraMode);
      savePrefs(prefs);
    },
    onToggleMute: () => {
      sound.unlock();
      prefs.muted = sound.toggleMute();
      hud.setMuteLabel(prefs.muted);
      savePrefs(prefs);
    },
    onChangeDrawMode: (mode) => {
      drawToolMode = mode;
    },
    onChangeMentality: (m) => {
      sim.setMentality(m);
    },
    onChangeFormation: (f) => {
      prefs.homeFormation = f;
      sim.setHomeFormation(f);
      savePrefs(prefs);
    },
    onUpdatePrefs: (patch) => {
      Object.assign(prefs, patch);
      savePrefs(prefs);
      if (sim.phase === 'PRE_MATCH') {
        sim.resetMatch({
          homeClubId: prefs.homeClubId,
          awayClubId: prefs.awayClubId,
          homeFormation: prefs.homeFormation,
          awayFormation: pickAwayFormation(prefs.homeFormation),
          difficulty: prefs.difficulty,
          slowMoMode: prefs.slowMoMode,
          offsideEnabled: prefs.offsideEnabled,
        });
      }
    },
  });

  hud.setCameraLabel(prefs.cameraMode);
  hud.setMuteLabel(prefs.muted);

  const canvasHost = root.querySelector('#canvas-host') as HTMLElement;
  const renderer = new GameRenderer(canvasHost, sim);
  const radar = new TacticalRadar(hud.getRadarCanvas());

  // Pointer drawing state
  let activePointerId: number | null = null;
  let activeStroke: Vec2[] = [];
  let currentPreview: DrawPreview | null = null;
  let lastPointerClient = { x: 0, y: 0 };
  let lastTickLen = 0;
  let strokeDirty = false;
  let radarFrameToggle = 0;

  const isPlayableInputPhase = () =>
    !paused &&
    (sim.phase === 'PLAYING' ||
      (sim.phase === 'SET_PIECE' && sim.setPiece?.side === 'home') ||
      (sim.phase === 'SHOOTOUT' && sim.shootout?.phase === 'AIM'));

  canvasHost.addEventListener('pointerdown', (e: PointerEvent) => {
    sound.unlock();
    if (!isPlayableInputPhase()) return;
    if (activePointerId !== null) return;
    const hit = renderer.screenToPitch(e.clientX, e.clientY);
    if (!hit) return;

    activePointerId = e.pointerId;
    canvasHost.setPointerCapture?.(e.pointerId);
    activeStroke = [hit];
    lastPointerClient = { x: e.clientX, y: e.clientY };
    lastTickLen = 0;
    sim.isDrawing = true;
    strokeDirty = true;
  });

  canvasHost.addEventListener('pointermove', (e: PointerEvent) => {
    if (activePointerId !== e.pointerId || activeStroke.length === 0) return;
    const hit = renderer.screenToPitch(e.clientX, e.clientY);
    if (!hit) return;

    lastPointerClient = { x: e.clientX, y: e.clientY };
    const last = activeStroke[activeStroke.length - 1];
    const stepD = Math.hypot(hit.x - last.x, hit.z - last.z);
    if (stepD >= 0.45) {
      activeStroke.push(hit);
      if (activeStroke.length > 140) activeStroke.splice(1, 1);
      lastTickLen += stepD;
      if (lastTickLen > 5.5) {
        sound.playDrawTick();
        lastTickLen = 0;
      }
      strokeDirty = true;
    }
  });

  const finishStroke = (e: PointerEvent, cancelled: boolean) => {
    if (activePointerId !== e.pointerId) return;
    try {
      canvasHost.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore if already released
    }
    activePointerId = null;
    sim.isDrawing = false;

    if (!cancelled && isPlayableInputPhase() && activeStroke.length > 0) {
      const preview = resolveDrawnStroke(sim, activeStroke, drawToolMode, shiftHeld || e.button === 2);
      if (preview) {
        sim.applyDrawAction(preview);
        // Auto-return from one-shot Loft/Dribble pill only if user prefers? Keep active until toggled!
      }
    }
    activeStroke = [];
    currentPreview = null;
    strokeDirty = false;
    hud.updateIntentPill(null, 0, 0);
  };

  canvasHost.addEventListener('pointerup', (e) => finishStroke(e, false));
  canvasHost.addEventListener('pointercancel', (e) => finishStroke(e, true));
  canvasHost.addEventListener('contextmenu', (e) => e.preventDefault());

  // Keyboard shortcuts for crisp desktop play
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift') shiftHeld = true;
    if (e.key === 'c' || e.key === 'C') {
      const order: CameraMode[] = ['broadcast', 'score', 'tactical'];
      prefs.cameraMode = order[(order.indexOf(prefs.cameraMode) + 1) % order.length];
      hud.setCameraLabel(prefs.cameraMode);
      savePrefs(prefs);
    }
    if (e.key === '1') {
      sim.setMentality('high-press');
      hud.setMentalityActive('high-press');
    } else if (e.key === '2') {
      sim.setMentality('balanced');
      hud.setMentalityActive('balanced');
    } else if (e.key === '3') {
      sim.setMentality('low-block');
      hud.setMentalityActive('low-block');
    } else if (e.key === ' ') {
      if (sim.phase === 'PLAYING') {
        e.preventDefault();
        sim.manualPauseSlowMo = !sim.manualPauseSlowMo;
      }
    } else if (e.key === 'Escape') {
      if (activePointerId !== null) {
        activePointerId = null;
        activeStroke = [];
        currentPreview = null;
        sim.isDrawing = false;
        hud.updateIntentPill(null, 0, 0);
      } else if (sim.phase === 'PLAYING' || sim.phase === 'SET_PIECE') {
        paused = !paused;
        hud.setPaused(paused);
      }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') shiftHeld = false;
  });

  // Resize observer
  const handleResize = () => {
    renderer.resize(canvasHost.clientWidth || window.innerWidth, canvasHost.clientHeight || window.innerHeight);
  };
  window.addEventListener('resize', handleResize);

  // Main fixed-timestep simulation loop
  let lastTs = performance.now();
  let accumulator = 0;

  const frame = (ts: number) => {
    const rawDt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;

    if (!paused) {
      const timeScale = sim.getEffectiveTimeScale(rawDt);
      accumulator += rawDt * timeScale;
      let steps = 0;
      while (accumulator >= FIXED_DT && steps < 6) {
        sim.step(FIXED_DT);
        accumulator -= FIXED_DT;
        steps++;
      }
      if (steps >= 6) accumulator = 0;

      // Resolve drawn stroke at most once per animation frame (deduplicates 120Hz+ pointermove)
      if (activePointerId !== null && activeStroke.length > 0 && (strokeDirty || steps > 0)) {
        currentPreview = resolveDrawnStroke(sim, activeStroke, drawToolMode, shiftHeld);
        strokeDirty = false;
      }

      const events = sim.drainEvents();
      if (events.length > 0) {
        sound.playEvents(events);
        renderer.triggerEvents(events);
      }
    }

    renderer.render(sim, currentPreview, prefs.cameraMode, rawDt);
    const snap = sim.getHudSnapshot();
    hud.update(snap);
    if (currentPreview) {
      hud.updateIntentPill(currentPreview, lastPointerClient.x, lastPointerClient.y);
    } else {
      hud.updateIntentPill(null, 0, 0);
    }
    if (
      snap.phase === 'PLAYING' ||
      snap.phase === 'SET_PIECE' ||
      snap.phase === 'GOAL_CELEBRATION'
    ) {
      // Throttle 2D tactical minimap to ~30Hz (every 2nd frame)
      if ((radarFrameToggle++ & 1) === 0) {
        radar.render(sim);
      }
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

bootstrap();
