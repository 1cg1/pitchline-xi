import './style.css';
import { SoundEngine } from './audio/sound';
import { FIXED_DT } from './engine/constants';
import { resolveDrawnStroke } from './engine/inputResolver';
import { MatchSimulation } from './engine/simulation';
import { P2PClient } from './net/p2p';
import {
  encodeSnapshot,
  generateRoomCode,
  normalizeRoomCode,
  SnapshotInterpolator,
  type NetLobbyConfig,
} from './net/protocol';
import { TacticalRadar } from './render/radar';
import { GameRenderer } from './render/renderer';
import type {
  CameraMode,
  DrawPreview,
  DrawToolMode,
  GfxQuality,
  LobbyState,
  MatchConfigPrefs,
  MatchEvent,
  TeamSide,
  Vec2,
} from './types/game';
import { GameHud } from './ui/hud';

const PREFS_KEY = 'pitchline-xi-prefs-v1';
const SNAPSHOT_INTERVAL_SEC = 0.04; // 25Hz P2P state sync

const DEFAULT_PREFS: MatchConfigPrefs = {
  homeClubId: 'albion-azure',
  awayClubId: 'crimson-athletic',
  homeFormation: '4-3-3',
  difficulty: 'pro',
  slowMoMode: 'smooth',
  offsideEnabled: true,
  cameraMode: 'broadcast',
  gfxQuality: 'med',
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
    awayIsHuman: false,
    pvpTempo: 'tactical',
  });

  const sound = new SoundEngine(prefs.muted);
  let drawToolMode: DrawToolMode = 'auto';
  let paused = false;
  let shiftHeld = false;

  // Pointer drawing state
  let activePointerId: number | null = null;
  let activeStroke: Vec2[] = [];
  let currentPreview: DrawPreview | null = null;
  let lastPointerClient = { x: 0, y: 0 };
  let lastTickLen = 0;
  let strokeDirty = false;
  let radarFrameToggle = 0;

  // P2P Multiplayer state
  const interpolator = new SnapshotInterpolator();
  let netSeq = 0;
  let netEpoch = 1;
  let snapshotTimer = 0;
  let pendingNetEvents: MatchEvent[] = [];

  const lobby: LobbyState = {
    role: 'offline',
    status: 'idle',
    roomCode: '',
    statusText: '',
    pingMs: null,
    homeClubId: prefs.homeClubId,
    awayClubId: prefs.awayClubId === prefs.homeClubId ? 'crimson-athletic' : prefs.awayClubId,
    homeFormation: prefs.homeFormation,
    awayFormation: pickAwayFormation(prefs.homeFormation),
    pvpTempo: 'tactical',
    offsideEnabled: prefs.offsideEnabled,
  };

  const getLocalSide = (): TeamSide => (lobby.role === 'guest' ? 'away' : 'home');

  const getLobbyConfig = (): NetLobbyConfig => ({
    homeClubId: lobby.homeClubId,
    awayClubId: lobby.awayClubId,
    homeFormation: lobby.homeFormation,
    awayFormation: lobby.awayFormation,
    pvpTempo: lobby.pvpTempo,
    offsideEnabled: lobby.offsideEnabled,
  });

  const clearDrawing = () => {
    activePointerId = null;
    activeStroke = [];
    currentPreview = null;
    strokeDirty = false;
    hud.updateIntentPill(null, 0, 0);
    if (lobby.role === 'guest') {
      p2p.sendGuestInput({ kind: 'drawing', active: false });
    } else {
      sim.isDrawing = false;
    }
  };

  const applyLobbyToSim = (cfg: NetLobbyConfig, startNow: boolean) => {
    lobby.homeClubId = cfg.homeClubId;
    lobby.awayClubId = cfg.awayClubId;
    lobby.homeFormation = cfg.homeFormation;
    lobby.awayFormation = cfg.awayFormation;
    lobby.pvpTempo = cfg.pvpTempo;
    lobby.offsideEnabled = cfg.offsideEnabled;

    sim.resetMatch({
      homeClubId: cfg.homeClubId,
      awayClubId: cfg.awayClubId,
      homeFormation: cfg.homeFormation,
      awayFormation: cfg.awayFormation,
      difficulty: 'pro',
      slowMoMode: 'smooth',
      offsideEnabled: cfg.offsideEnabled,
      awayIsHuman: true,
      pvpTempo: cfg.pvpTempo,
    });
    if (startNow) {
      netEpoch++;
      netSeq = 0;
      pendingNetEvents = [];
      interpolator.reset();
      paused = false;
      hud.setPaused(false);
      clearDrawing();
      drawToolMode = 'auto';
      hud.setDrawModeActive('auto');
      sim.startMatch();
      hud.showDisconnectBanner(null);
    }
    hud.updateLobby(lobby);
  };

  const p2p = new P2PClient({
    onStatus: (status, text) => {
      lobby.status = status;
      lobby.statusText = text;
      hud.updateLobby(lobby);
    },
    onPing: (ms) => {
      lobby.pingMs = ms;
      if (sim.phase === 'PRE_MATCH') hud.updateLobby(lobby);
    },
    onHello: (hello) => {
      if (lobby.role === 'host') {
        lobby.awayClubId = hello.clubId;
        lobby.awayFormation = hello.formation;
        applyLobbyToSim(getLobbyConfig(), false);
        p2p.sendLobby(getLobbyConfig());
      } else if (lobby.role === 'guest') {
        lobby.homeClubId = hello.clubId;
        lobby.homeFormation = hello.formation;
        hud.updateLobby(lobby);
      }
    },
    onLobby: (cfg) => {
      if (lobby.role === 'guest') {
        applyLobbyToSim(cfg, sim.phase !== 'PRE_MATCH');
      }
    },
    onState: (snap) => {
      if (lobby.role !== 'guest') return;
      paused = snap.paused;
      hud.setPaused(paused);
      interpolator.push(sim, snap, performance.now());
      const events = interpolator.drainEvents();
      if (events.length > 0) {
        sound.playEvents(events);
        renderer.triggerEvents(events);
      }
    },
    onGuestInput: (msg) => {
      if (lobby.role !== 'host') return;
      if (msg.kind === 'drawing') {
        sim.isDrawingAway = msg.active;
      } else if (msg.kind === 'draw') {
        sim.applyDrawAction(msg.preview, 'away');
      } else if (msg.kind === 'mentality') {
        sim.setMentalityForSide('away', msg.mentality);
      } else if (msg.kind === 'formation') {
        lobby.awayFormation = msg.formation;
        sim.setFormationForSide('away', msg.formation);
        p2p.sendLobby(getLobbyConfig());
        hud.updateLobby(lobby);
      } else if (msg.kind === 'club') {
        lobby.awayClubId = msg.clubId;
        if (sim.phase === 'PRE_MATCH') {
          applyLobbyToSim(getLobbyConfig(), false);
        }
        p2p.sendLobby(getLobbyConfig());
        hud.updateLobby(lobby);
      }
    },
    onControl: (msg) => {
      if (lobby.role !== 'guest') return;
      if (msg.kind === 'start' || msg.kind === 'rematch') {
        applyLobbyToSim(msg.cfg, true);
      } else if (msg.kind === 'second_half') {
        clearDrawing();
        sim.startSecondHalf();
      } else if (msg.kind === 'shootout') {
        clearDrawing();
        sim.startShootout();
      } else if (msg.kind === 'pause') {
        paused = true;
        hud.setPaused(true);
      } else if (msg.kind === 'resume') {
        paused = false;
        hud.setPaused(false);
      } else if (msg.kind === 'menu') {
        paused = false;
        hud.setPaused(false);
        clearDrawing();
        interpolator.reset();
        applyLobbyToSim(getLobbyConfig(), false);
      }
    },
    onPeerDisconnected: (reason) => {
      lobby.status = 'disconnected';
      lobby.statusText = reason;
      lobby.pingMs = null;
      hud.updateLobby(lobby);
      if (sim.phase !== 'PRE_MATCH') {
        paused = true;
        hud.showDisconnectBanner(reason);
      }
    },
  });

  const leaveOnlineAndReset = async () => {
    await p2p.disconnect();
    lobby.role = 'offline';
    lobby.status = 'idle';
    lobby.roomCode = '';
    lobby.statusText = '';
    lobby.pingMs = null;
    paused = false;
    hud.setPaused(false);
    hud.showDisconnectBanner(null);
    clearDrawing();
    interpolator.reset();
    sim.resetMatch({
      homeClubId: prefs.homeClubId,
      awayClubId: prefs.awayClubId,
      homeFormation: prefs.homeFormation,
      awayFormation: pickAwayFormation(prefs.homeFormation),
      difficulty: prefs.difficulty,
      slowMoMode: prefs.slowMoMode,
      offsideEnabled: prefs.offsideEnabled,
      awayIsHuman: false,
    });
    hud.updateLobby(lobby);
  };

  const hud = new GameHud(root, prefs, {
    onStartMatch: () => {
      sound.unlock();
      if (lobby.role === 'host') {
        const cfg = getLobbyConfig();
        applyLobbyToSim(cfg, true);
        p2p.sendControl({ kind: 'rematch', cfg });
        return;
      }
      if (lobby.role === 'guest') return;
      paused = false;
      hud.setPaused(false);
      clearDrawing();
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
        awayIsHuman: false,
      });
      sim.startMatch();
    },
    onStartSecondHalf: () => {
      sound.unlock();
      if (lobby.role === 'guest') return;
      clearDrawing();
      sim.startSecondHalf();
      if (lobby.role === 'host') {
        p2p.sendControl({ kind: 'second_half' });
      }
    },
    onStartShootout: () => {
      sound.unlock();
      if (lobby.role === 'guest') return;
      clearDrawing();
      sim.startShootout();
      if (lobby.role === 'host') {
        p2p.sendControl({ kind: 'shootout' });
      }
    },
    onMainMenu: () => {
      if (lobby.role !== 'offline') {
        void leaveOnlineAndReset();
        return;
      }
      paused = false;
      hud.setPaused(false);
      clearDrawing();
      sim.resetMatch();
    },
    onTogglePause: () => {
      if (sim.phase === 'PRE_MATCH' || sim.phase === 'HALFTIME' || sim.phase === 'FULLTIME') return;
      if (lobby.role === 'guest') {
        // Guest toggles local pause menu overlay cleanly without freezing Host's clock
        paused = !paused;
        hud.setPaused(paused);
        return;
      }
      paused = !paused;
      clearDrawing();
      hud.setPaused(paused);
      if (lobby.role === 'host') {
        p2p.sendControl({ kind: paused ? 'pause' : 'resume' });
      }
    },
    onCycleCamera: () => {
      const order: CameraMode[] = ['broadcast', 'score', 'tactical'];
      prefs.cameraMode = order[(order.indexOf(prefs.cameraMode) + 1) % order.length];
      hud.setCameraLabel(prefs.cameraMode);
      savePrefs(prefs);
    },
    onCycleGfx: () => {
      const order: GfxQuality[] = ['low', 'med', 'high'];
      prefs.gfxQuality = order[(order.indexOf(prefs.gfxQuality) + 1) % order.length];
      renderer.setGfxQuality(prefs.gfxQuality);
      hud.setGfxLabel(prefs.gfxQuality);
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
      const side = getLocalSide();
      sim.setMentalityForSide(side, m);
      if (lobby.role === 'guest') {
        p2p.sendGuestInput({ kind: 'mentality', mentality: m });
      }
    },
    onChangeFormation: (f) => {
      const side = getLocalSide();
      if (lobby.role === 'offline') {
        prefs.homeFormation = f;
        sim.setHomeFormation(f);
        savePrefs(prefs);
      } else if (lobby.role === 'host') {
        lobby.homeFormation = f;
        sim.setFormationForSide('home', f);
        p2p.sendLobby(getLobbyConfig());
      } else {
        lobby.awayFormation = f;
        sim.setFormationForSide(side, f);
        p2p.sendGuestInput({ kind: 'formation', formation: f });
      }
    },
    onUpdatePrefs: (patch) => {
      Object.assign(prefs, patch);
      savePrefs(prefs);
      if (sim.phase === 'PRE_MATCH' && lobby.role === 'offline') {
        sim.resetMatch({
          homeClubId: prefs.homeClubId,
          awayClubId: prefs.awayClubId,
          homeFormation: prefs.homeFormation,
          awayFormation: pickAwayFormation(prefs.homeFormation),
          difficulty: prefs.difficulty,
          slowMoMode: prefs.slowMoMode,
          offsideEnabled: prefs.offsideEnabled,
          awayIsHuman: false,
        });
      }
    },
    onHostRoom: () => {
      sound.unlock();
      const code = generateRoomCode(6);
      lobby.role = 'host';
      lobby.roomCode = code;
      lobby.homeClubId = prefs.homeClubId;
      lobby.awayClubId = prefs.homeClubId === 'crimson-athletic' ? 'albion-azure' : 'crimson-athletic';
      lobby.homeFormation = prefs.homeFormation;
      lobby.awayFormation = pickAwayFormation(prefs.homeFormation);
      lobby.offsideEnabled = prefs.offsideEnabled;
      lobby.status = 'waiting';
      lobby.statusText = 'Waiting for your friend to join...';
      hud.updateLobby(lobby);
      void p2p.connect('host', code, {
        role: 'host',
        clubId: lobby.homeClubId,
        formation: lobby.homeFormation,
      });
    },
    onJoinRoom: (rawCode) => {
      sound.unlock();
      const code = normalizeRoomCode(rawCode);
      if (code.length < 4) {
        lobby.status = 'error';
        lobby.statusText = 'Enter a valid 6-character join code.';
        hud.updateLobby(lobby);
        return;
      }
      lobby.role = 'guest';
      lobby.roomCode = code;
      lobby.awayClubId = prefs.homeClubId === 'albion-azure' ? 'crimson-athletic' : prefs.homeClubId;
      lobby.awayFormation = prefs.homeFormation;
      lobby.status = 'connecting';
      lobby.statusText = 'Connecting to match room...';
      hud.updateLobby(lobby);
      void p2p.connect('guest', code, {
        role: 'guest',
        clubId: lobby.awayClubId,
        formation: lobby.awayFormation,
      });
    },
    onLeaveRoom: () => {
      void leaveOnlineAndReset();
    },
    onStartOnlineMatch: () => {
      sound.unlock();
      if (lobby.role !== 'host' || lobby.status !== 'connected') return;
      const cfg = getLobbyConfig();
      applyLobbyToSim(cfg, true);
      p2p.sendControl({ kind: 'start', cfg });
    },
    onUpdateLobby: (patch) => {
      if (lobby.role === 'host') {
        Object.assign(lobby, patch);
        applyLobbyToSim(getLobbyConfig(), false);
        p2p.sendLobby(getLobbyConfig());
      } else if (lobby.role === 'guest') {
        if (patch.awayClubId) {
          lobby.awayClubId = patch.awayClubId;
          p2p.sendGuestInput({ kind: 'club', clubId: patch.awayClubId });
        }
        if (patch.awayFormation) {
          lobby.awayFormation = patch.awayFormation;
          p2p.sendGuestInput({ kind: 'formation', formation: patch.awayFormation });
        }
        hud.updateLobby(lobby);
      }
    },
  });

  hud.setCameraLabel(prefs.cameraMode);
  hud.setGfxLabel(prefs.gfxQuality);
  hud.setMuteLabel(prefs.muted);
  hud.updateLobby(lobby);

  const canvasHost = root.querySelector('#canvas-host') as HTMLElement;
  const renderer = new GameRenderer(canvasHost, sim, prefs.gfxQuality);
  const radar = new TacticalRadar(hud.getRadarCanvas());

  // Auto-open online tab & join if URL contains ?join=XXXXXX
  try {
    const params = new URLSearchParams(window.location.search);
    const joinParam = normalizeRoomCode(params.get('join') ?? '');
    if (joinParam.length >= 4) {
      hud.showOnlineTab(true);
      hud.setJoinCodeInput(joinParam);
      lobby.role = 'guest';
      lobby.roomCode = joinParam;
      lobby.awayClubId = prefs.homeClubId === 'albion-azure' ? 'crimson-athletic' : prefs.homeClubId;
      lobby.awayFormation = prefs.homeFormation;
      lobby.status = 'connecting';
      lobby.statusText = 'Connecting to invited match...';
      hud.updateLobby(lobby);
      void p2p.connect('guest', joinParam, {
        role: 'guest',
        clubId: lobby.awayClubId,
        formation: lobby.awayFormation,
      });
    }
  } catch {
    // ignore malformed URL params
  }

  const isPlayableInputPhase = () => {
    if (paused) return false;
    const localSide = getLocalSide();
    if (sim.phase === 'PLAYING') return true;
    if (sim.phase === 'SET_PIECE' && sim.setPiece?.side === localSide) return true;
    if (sim.phase === 'SHOOTOUT' && sim.shootout?.phase === 'AIM') {
      if (sim.awayIsHuman) {
        const isKicking = sim.shootout.turnSide === localSide;
        return isKicking ? !sim.shootout.kickerLocked : !sim.shootout.keeperLocked;
      }
      return true;
    }
    return false;
  };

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
    strokeDirty = true;
    if (lobby.role === 'guest') {
      p2p.sendGuestInput({ kind: 'drawing', active: true });
    } else {
      sim.isDrawing = true;
    }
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

    if (lobby.role === 'guest') {
      p2p.sendGuestInput({ kind: 'drawing', active: false });
    } else {
      sim.isDrawing = false;
    }

    if (!cancelled && isPlayableInputPhase() && activeStroke.length > 0) {
      const localSide = getLocalSide();
      const preview = resolveDrawnStroke(
        sim,
        activeStroke,
        drawToolMode,
        shiftHeld || e.button === 2,
        localSide,
      );
      if (preview) {
        if (lobby.role === 'guest') {
          p2p.sendGuestInput({ kind: 'draw', preview });
        } else {
          sim.applyDrawAction(preview, localSide);
        }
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
    if (document.activeElement?.tagName === 'INPUT') return;
    if (e.key === 'Shift') shiftHeld = true;
    if (e.key === 'c' || e.key === 'C') {
      const order: CameraMode[] = ['broadcast', 'score', 'tactical'];
      prefs.cameraMode = order[(order.indexOf(prefs.cameraMode) + 1) % order.length];
      hud.setCameraLabel(prefs.cameraMode);
      savePrefs(prefs);
    }
    if (e.key === '1' || e.key === '2' || e.key === '3') {
      const m = e.key === '1' ? 'high-press' : e.key === '2' ? 'balanced' : 'low-block';
      sim.setMentalityForSide(getLocalSide(), m);
      if (lobby.role === 'guest') p2p.sendGuestInput({ kind: 'mentality', mentality: m });
      hud.setMentalityActive(m);
    } else if (e.key === ' ') {
      if (sim.phase === 'PLAYING' && lobby.role === 'offline') {
        e.preventDefault();
        sim.manualPauseSlowMo = !sim.manualPauseSlowMo;
      }
    } else if (e.key === 'Escape') {
      if (activePointerId !== null) {
        clearDrawing();
      } else if (sim.phase === 'PLAYING' || sim.phase === 'SET_PIECE') {
        paused = !paused;
        hud.setPaused(paused);
        if (lobby.role === 'host') {
          p2p.sendControl({ kind: paused ? 'pause' : 'resume' });
        }
      }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') shiftHeld = false;
  });

  // Resize listener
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
    const localSide = getLocalSide();

    if (lobby.role === 'guest') {
      // Guest smoothly interpolates authoritative host snapshots at 60fps
      interpolator.applyInterpolated(sim, ts);
      if (activePointerId !== null && activeStroke.length > 0 && strokeDirty) {
        currentPreview = resolveDrawnStroke(sim, activeStroke, drawToolMode, shiftHeld, localSide);
        strokeDirty = false;
      }
    } else {
      let steps = 0;
      if (!paused) {
        const timeScale = sim.getEffectiveTimeScale(rawDt);
        accumulator += rawDt * timeScale;
        while (accumulator >= FIXED_DT && steps < 6) {
          sim.step(FIXED_DT);
          accumulator -= FIXED_DT;
          steps++;
        }
        if (steps >= 6) accumulator = 0;

        // Resolve drawn stroke at most once per animation frame
        if (activePointerId !== null && activeStroke.length > 0 && (strokeDirty || steps > 0)) {
          currentPreview = resolveDrawnStroke(sim, activeStroke, drawToolMode, shiftHeld, localSide);
          strokeDirty = false;
        }

        const events = sim.drainEvents();
        if (events.length > 0) {
          sound.playEvents(events);
          renderer.triggerEvents(events);
          if (lobby.role === 'host') pendingNetEvents.push(...events);
        }
      }

      // Host broadcasts compact snapshots at 25Hz (even during pause/halftime/fulltime)
      if (lobby.role === 'host' && lobby.status === 'connected') {
        snapshotTimer += rawDt;
        if (snapshotTimer >= SNAPSHOT_INTERVAL_SEC || pendingNetEvents.length > 0) {
          snapshotTimer = 0;
          const snap = encodeSnapshot(sim, ++netSeq, netEpoch, pendingNetEvents, paused);
          pendingNetEvents = [];
          p2p.sendState(snap);
        }
      }
    }

    renderer.render(sim, currentPreview, prefs.cameraMode, rawDt, localSide);
    const snap = sim.getHudSnapshot(localSide, lobby.role, lobby.pingMs);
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
      const radarMask = prefs.gfxQuality === 'low' ? 3 : 1;
      if ((radarFrameToggle++ & radarMask) === 0) {
        radar.render(sim, localSide);
      }
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

bootstrap();
