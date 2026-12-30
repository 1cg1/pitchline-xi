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
  Mentality,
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
  const MOVE_CODES = new Set([
    'KeyW',
    'KeyA',
    'KeyS',
    'KeyD',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
  ]);
  const moveKeys = new Set<string>();
  let lastSentMove = { x: 0, z: 0 };
  let drawToolMode: DrawToolMode = 'straight';
  let defToggleMode: Mentality = 'balanced';
  let appliedMentality: Mentality = 'balanced';
  let paused = false;
  let controlsOpen = false;
  let pausedBeforeControls = false;
  let shiftHeld = false;
  let ctrlHeld = false;

  // Pointer drawing & hover preview state
  let activePointerId: number | null = null;
  let activePointerDrawing = false;
  let activeStroke: Vec2[] = [];
  let hoverPitchPos: Vec2 | null = null;
  let hoverPointerClient = { x: 0, y: 0 };
  let hoverDirty = false;
  let hoverRefreshTick = 0;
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

  const isLocalDefending = (): boolean => {
    if (sim.phase !== 'PLAYING') return false;
    const localSide = getLocalSide();
    const owner = sim.ball.ownerId ? sim.getPlayerById(sim.ball.ownerId) : null;
    if (owner) return owner.side !== localSide;
    if (sim.ball.passInProgress && sim.ball.intendedReceiverId) {
      const rec = sim.getPlayerById(sim.ball.intendedReceiverId);
      if (rec) return rec.side !== localSide;
    }
    return sim.ball.lastTouchSide !== localSide;
  };

  const getEffectiveMentality = (): Mentality => {
    if (isLocalDefending()) {
      if (ctrlHeld) return 'high-press';
      if (shiftHeld) return 'low-block';
    }
    return defToggleMode;
  };

  const syncEffectiveMentality = () => {
    const eff = getEffectiveMentality();
    if (eff !== appliedMentality) {
      appliedMentality = eff;
      const side = getLocalSide();
      sim.setMentalityForSide(side, eff);
      if (lobby.role === 'guest') {
        p2p.sendGuestInput({ kind: 'mentality', mentality: eff });
      }
    }
    hud.setMentalityActive(eff);
  };

  const syncMoveInput = () => {
    let x = 0;
    let z = 0;
    if (!paused && !controlsOpen && sim.phase === 'PLAYING') {
      if (moveKeys.has('KeyD') || moveKeys.has('ArrowRight')) x += 1;
      if (moveKeys.has('KeyA') || moveKeys.has('ArrowLeft')) x -= 1;
      if (moveKeys.has('KeyS') || moveKeys.has('ArrowDown')) z += 1;
      if (moveKeys.has('KeyW') || moveKeys.has('ArrowUp')) z -= 1;
    }
    if (x !== lastSentMove.x || z !== lastSentMove.z) {
      lastSentMove = { x, z };
      sim.setMoveInput(getLocalSide(), { x, z });
      if (lobby.role === 'guest') {
        p2p.sendGuestInput({ kind: 'move', x, z });
      }
    }
  };

  const getLobbyConfig = (): NetLobbyConfig => ({
    homeClubId: lobby.homeClubId,
    awayClubId: lobby.awayClubId,
    homeFormation: lobby.homeFormation,
    awayFormation: lobby.awayFormation,
    pvpTempo: lobby.pvpTempo,
    offsideEnabled: lobby.offsideEnabled,
  });

  const clearDrawing = () => {
    const wasDrawing = activePointerDrawing;
    activePointerId = null;
    activePointerDrawing = false;
    activeStroke = [];
    currentPreview = null;
    strokeDirty = false;
    hoverDirty = hoverPitchPos !== null;
    hud.updateIntentPill(null, 0, 0);
    if (lobby.role === 'guest') {
      if (wasDrawing) p2p.sendGuestInput({ kind: 'drawing', active: false });
    } else {
      sim.isDrawing = false;
    }
  };

  const setControlsModal = (open: boolean) => {
    if (controlsOpen === open) return;
    controlsOpen = open;
    hud.setControlsOpen(open);
    if (
      lobby.role === 'offline' &&
      (sim.phase === 'PLAYING' || sim.phase === 'SET_PIECE' || sim.phase === 'SHOOTOUT')
    ) {
      if (open) {
        pausedBeforeControls = paused;
        if (!paused) {
          paused = true;
          clearDrawing();
        }
      } else {
        paused = pausedBeforeControls;
      }
    }
    syncMoveInput();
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
    appliedMentality = 'balanced';
    defToggleMode = 'balanced';
    moveKeys.clear();
    lastSentMove = { x: 0, z: 0 };
    if (startNow) {
      netEpoch++;
      netSeq = 0;
      pendingNetEvents = [];
      interpolator.reset();
      paused = false;
      controlsOpen = false;
      hud.setControlsOpen(false);
      hud.setPaused(false);
      clearDrawing();
      drawToolMode = 'straight';
      hud.setAttackModifiersActive('straight', ctrlHeld, shiftHeld);
      syncEffectiveMentality();
      sim.startMatch();
      hud.showKickoffControls();
      hud.showDisconnectBanner(null);
    } else {
      hud.dismissKickoffControls();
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
      } else if (msg.kind === 'move') {
        sim.setMoveInput('away', { x: msg.x, z: msg.z });
      } else if (msg.kind === 'select_defender') {
        sim.setSelectedDefender('away', msg.playerId);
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
    controlsOpen = false;
    hud.setControlsOpen(false);
    hud.setPaused(false);
    hud.dismissKickoffControls();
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
    defToggleMode = 'balanced';
    appliedMentality = 'balanced';
    drawToolMode = 'straight';
    moveKeys.clear();
    lastSentMove = { x: 0, z: 0 };
    hud.setAttackModifiersActive('straight', ctrlHeld, shiftHeld);
    hud.setMentalityActive('balanced');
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
      controlsOpen = false;
      hud.setControlsOpen(false);
      hud.setPaused(false);
      clearDrawing();
      drawToolMode = 'straight';
      defToggleMode = 'balanced';
      appliedMentality = 'balanced';
      moveKeys.clear();
      lastSentMove = { x: 0, z: 0 };
      hud.setAttackModifiersActive('straight', ctrlHeld, shiftHeld);
      hud.setMentalityActive('balanced');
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
      hud.showKickoffControls();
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
      controlsOpen = false;
      hud.setControlsOpen(false);
      hud.setPaused(false);
      hud.dismissKickoffControls();
      clearDrawing();
      sim.resetMatch();
      defToggleMode = 'balanced';
      appliedMentality = 'balanced';
      moveKeys.clear();
      lastSentMove = { x: 0, z: 0 };
      hud.setMentalityActive('balanced');
    },
    onTogglePause: () => {
      if (sim.phase === 'PRE_MATCH' || sim.phase === 'HALFTIME' || sim.phase === 'FULLTIME') return;
      if (controlsOpen) {
        setControlsModal(false);
        return;
      }
      if (lobby.role === 'guest') {
        // Guest toggles local pause menu overlay cleanly without freezing Host's clock
        paused = !paused;
        hud.setPaused(paused);
        syncMoveInput();
        return;
      }
      paused = !paused;
      clearDrawing();
      hud.setPaused(paused);
      syncMoveInput();
      if (lobby.role === 'host') {
        p2p.sendControl({ kind: paused ? 'pause' : 'resume' });
      }
    },
    onToggleControls: () => {
      setControlsModal(!controlsOpen);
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
      drawToolMode = mode !== 'straight' && mode === drawToolMode ? 'straight' : mode;
      hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
      hoverDirty = true;
      strokeDirty = true;
    },
    onChangeMentality: (m) => {
      defToggleMode = m !== 'balanced' && m === defToggleMode ? 'balanced' : m;
      syncEffectiveMentality();
      hoverDirty = true;
      strokeDirty = true;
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
  hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
  hud.setMentalityActive('balanced');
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
    if (paused || controlsOpen) return false;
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
    // Accept left click, touch/pen, or Mac Ctrl+Click; ignore plain right click
    if (e.button === 2 && !e.ctrlKey) return;
    if (e.button !== 0 && e.button !== 2) return;
    ctrlHeld = e.ctrlKey;
    shiftHeld = e.shiftKey;
    hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
    syncEffectiveMentality();
    if (!isPlayableInputPhase()) return;
    if (activePointerId !== null) return;
    const hit = renderer.screenToPitch(e.clientX, e.clientY);
    if (!hit) return;

    activePointerId = e.pointerId;
    canvasHost.setPointerCapture?.(e.pointerId);
    activeStroke = [hit];
    hoverPitchPos = hit;
    hoverPointerClient = { x: e.clientX, y: e.clientY };
    lastPointerClient = { x: e.clientX, y: e.clientY };
    lastTickLen = 0;
    strokeDirty = true;
    const isPureDefSelect =
      isLocalDefending() && !ctrlHeld && !shiftHeld && defToggleMode === 'balanced';
    activePointerDrawing = !isPureDefSelect;
    if (activePointerDrawing) {
      if (lobby.role === 'guest') {
        p2p.sendGuestInput({ kind: 'drawing', active: true });
      } else {
        sim.isDrawing = true;
      }
    }
  });

  canvasHost.addEventListener('pointermove', (e: PointerEvent) => {
    if (ctrlHeld !== e.ctrlKey || shiftHeld !== e.shiftKey) {
      ctrlHeld = e.ctrlKey;
      shiftHeld = e.shiftKey;
      hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
      syncEffectiveMentality();
      strokeDirty = true;
      hoverDirty = true;
    }
    const hit = renderer.screenToPitch(e.clientX, e.clientY);
    if (!hit) return;

    if (activePointerId === e.pointerId && activeStroke.length > 0) {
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
      return;
    }

    if (activePointerId === null && e.pointerType === 'mouse' && isPlayableInputPhase()) {
      hoverPitchPos = hit;
      hoverPointerClient = { x: e.clientX, y: e.clientY };
      hoverDirty = true;
    }
  });

  canvasHost.addEventListener('pointerleave', () => {
    if (activePointerId === null) {
      hoverPitchPos = null;
      hoverDirty = false;
      currentPreview = null;
      hud.updateIntentPill(null, 0, 0);
    }
  });

  const finishStroke = (e: PointerEvent, cancelled: boolean) => {
    if (activePointerId !== e.pointerId) return;
    try {
      canvasHost.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore if already released
    }
    const wasDrawing = activePointerDrawing;
    activePointerId = null;
    activePointerDrawing = false;
    ctrlHeld = e.ctrlKey;
    shiftHeld = e.shiftKey;
    hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
    syncEffectiveMentality();

    if (lobby.role === 'guest') {
      if (wasDrawing) p2p.sendGuestInput({ kind: 'drawing', active: false });
    } else {
      sim.isDrawing = false;
    }

    if (!cancelled && isPlayableInputPhase() && activeStroke.length > 0) {
      const localSide = getLocalSide();
      const preview = resolveDrawnStroke(
        sim,
        activeStroke,
        drawToolMode,
        { ctrl: ctrlHeld, shift: shiftHeld },
        localSide,
        getEffectiveMentality(),
      );
      if (preview) {
        hud.dismissKickoffControls();
        if (preview.type === 'DEFEND_SELECT') {
          const nextId = preview.targetPlayerId ?? null;
          sim.setSelectedDefender(localSide, nextId);
          if (lobby.role === 'guest') {
            p2p.sendGuestInput({ kind: 'select_defender', playerId: nextId });
          }
        } else if (lobby.role === 'guest') {
          p2p.sendGuestInput({ kind: 'draw', preview });
        } else {
          sim.applyDrawAction(preview, localSide);
        }
      } else if (
        isLocalDefending() &&
        !ctrlHeld &&
        !shiftHeld &&
        defToggleMode === 'balanced'
      ) {
        const curSel =
          localSide === 'home' ? sim.selectedDefenderHomeId : sim.selectedDefenderAwayId;
        if (curSel !== null) {
          sim.setSelectedDefender(localSide, null);
          if (lobby.role === 'guest') {
            p2p.sendGuestInput({ kind: 'select_defender', playerId: null });
          }
        }
      }
    }
    activeStroke = [];
    currentPreview = null;
    strokeDirty = false;
    hoverDirty = hoverPitchPos !== null;
    hud.updateIntentPill(null, 0, 0);
  };

  canvasHost.addEventListener('pointerup', (e) => finishStroke(e, false));
  canvasHost.addEventListener('pointercancel', (e) => finishStroke(e, true));
  canvasHost.addEventListener('contextmenu', (e) => e.preventDefault());

  // Keyboard shortcuts for crisp desktop play
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT') return;
    if (e.key === 'Shift') {
      shiftHeld = true;
      strokeDirty = true;
      hoverDirty = true;
      hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
      syncEffectiveMentality();
      return;
    }
    if (e.key === 'Control') {
      ctrlHeld = true;
      strokeDirty = true;
      hoverDirty = true;
      hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
      syncEffectiveMentality();
      return;
    }
    if (e.key === 'Escape') {
      if (controlsOpen) {
        setControlsModal(false);
      } else if (activePointerId !== null) {
        clearDrawing();
      } else if (sim.phase === 'PLAYING' || sim.phase === 'SET_PIECE') {
        paused = !paused;
        hud.setPaused(paused);
        syncMoveInput();
        if (lobby.role === 'host') {
          p2p.sendControl({ kind: paused ? 'pause' : 'resume' });
        }
      }
      return;
    }
    if ((e.key === '?' || e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey) {
      setControlsModal(!controlsOpen);
      return;
    }
    if (controlsOpen) return;

    if (MOVE_CODES.has(e.code)) {
      if (e.code.startsWith('Arrow') || e.ctrlKey) {
        e.preventDefault();
      }
      moveKeys.add(e.code);
      syncMoveInput();
      return;
    }

    if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey) {
      const order: CameraMode[] = ['broadcast', 'score', 'tactical'];
      prefs.cameraMode = order[(order.indexOf(prefs.cameraMode) + 1) % order.length];
      hud.setCameraLabel(prefs.cameraMode);
      savePrefs(prefs);
    } else if (e.key === '1' || e.key === '2' || e.key === '3') {
      defToggleMode = e.key === '1' ? 'high-press' : e.key === '2' ? 'balanced' : 'low-block';
      syncEffectiveMentality();
      hoverDirty = true;
      strokeDirty = true;
    } else if (e.key === ' ') {
      if (sim.phase === 'PLAYING' && lobby.role === 'offline') {
        e.preventDefault();
        sim.manualPauseSlowMo = !sim.manualPauseSlowMo;
      }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (MOVE_CODES.has(e.code)) {
      moveKeys.delete(e.code);
      syncMoveInput();
      return;
    }
    if (e.key === 'Shift') {
      shiftHeld = false;
      strokeDirty = true;
      hoverDirty = true;
      hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
      syncEffectiveMentality();
    } else if (e.key === 'Control') {
      ctrlHeld = false;
      strokeDirty = true;
      hoverDirty = true;
      hud.setAttackModifiersActive(drawToolMode, ctrlHeld, shiftHeld);
      syncEffectiveMentality();
    }
  });
  window.addEventListener('blur', () => {
    moveKeys.clear();
    syncMoveInput();
    ctrlHeld = false;
    shiftHeld = false;
    hoverPitchPos = null;
    hoverDirty = false;
    strokeDirty = true;
    hud.setAttackModifiersActive(drawToolMode, false, false);
    syncEffectiveMentality();
    if (activePointerId === null) {
      currentPreview = null;
      hud.updateIntentPill(null, 0, 0);
    }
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
    syncEffectiveMentality();
    syncMoveInput();
    const mods = { ctrl: ctrlHeld, shift: shiftHeld };
    const effMent = getEffectiveMentality();
    const playable = isPlayableInputPhase();
    hoverRefreshTick++;

    if (lobby.role === 'guest') {
      // Guest smoothly interpolates authoritative host snapshots at 60fps
      interpolator.applyInterpolated(sim, ts);
      if (activePointerId !== null && activeStroke.length > 0 && (strokeDirty || (hoverRefreshTick & 3) === 0)) {
        currentPreview = resolveDrawnStroke(sim, activeStroke, drawToolMode, mods, localSide, effMent);
        strokeDirty = false;
      } else if (activePointerId === null && hoverPitchPos !== null && playable && (hoverDirty || (hoverRefreshTick & 3) === 0)) {
        currentPreview = resolveDrawnStroke(sim, [hoverPitchPos], drawToolMode, mods, localSide, effMent);
        hoverDirty = false;
      } else if (!playable) {
        currentPreview = null;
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

        const events = sim.drainEvents();
        if (events.length > 0) {
          sound.playEvents(events);
          renderer.triggerEvents(events);
          if (lobby.role === 'host') pendingNetEvents.push(...events);
        }
      }

      if (activePointerId !== null && activeStroke.length > 0 && (strokeDirty || steps > 0)) {
        currentPreview = resolveDrawnStroke(sim, activeStroke, drawToolMode, mods, localSide, effMent);
        strokeDirty = false;
      } else if (activePointerId === null && hoverPitchPos !== null && playable && (hoverDirty || steps > 0)) {
        currentPreview = resolveDrawnStroke(sim, [hoverPitchPos], drawToolMode, mods, localSide, effMent);
        hoverDirty = false;
      } else if (!playable) {
        currentPreview = null;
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
    if (currentPreview && playable) {
      const pillPos = activePointerId !== null ? lastPointerClient : hoverPointerClient;
      hud.updateIntentPill(currentPreview, pillPos.x, pillPos.y);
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
