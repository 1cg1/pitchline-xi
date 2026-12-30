import type { MatchSimulation } from '../engine/simulation';
import type {
  DrawPreview,
  FormationId,
  GoalBannerInfo,
  MatchEvent,
  MatchPhase,
  MatchStats,
  Mentality,
  PlayerAnimState,
  PvpTempo,
  SetPieceState,
  ShootoutState,
  TeamSide,
} from '../types/game';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

export function normalizeRoomCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

const ANIM_LIST: PlayerAnimState[] = ['idle', 'run', 'kick', 'slide', 'dive', 'celebrate'];
const TRAIL_LIST = ['none', 'pass', 'loft', 'shot'] as const;

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export interface NetHello {
  role: 'host' | 'guest';
  clubId: string;
  formation: FormationId;
}

export interface NetLobbyConfig {
  homeClubId: string;
  awayClubId: string;
  homeFormation: FormationId;
  awayFormation: FormationId;
  pvpTempo: PvpTempo;
  offsideEnabled: boolean;
}

export type NetGuestInput =
  | { kind: 'draw'; preview: DrawPreview }
  | { kind: 'drawing'; active: boolean }
  | { kind: 'mentality'; mentality: Mentality }
  | { kind: 'formation'; formation: FormationId }
  | { kind: 'club'; clubId: string }
  | { kind: 'move'; x: number; z: number }
  | { kind: 'select_defender'; playerId: string | null };

export type NetControlMsg =
  | { kind: 'start'; cfg: NetLobbyConfig }
  | { kind: 'second_half' }
  | { kind: 'shootout' }
  | { kind: 'rematch'; cfg: NetLobbyConfig }
  | { kind: 'menu' }
  | { kind: 'pause' }
  | { kind: 'resume' };

// Tuple: [x, z, vx, vz, facing, animCode, animTime, diveZ]
export type PlayerTuple = [number, number, number, number, number, number, number, number];

export interface StateSnapshot {
  seq: number;
  epoch: number;
  phase: MatchPhase;
  half: 1 | 2;
  clock: number;
  homeScore: number;
  awayScore: number;
  atkDir: 1 | -1;
  slowMo: number;
  scorerId: string | null;
  paused: boolean;
  // [x, y, z, vx, vy, vz, spinX, spinY, spinZ, trailCode]
  ball: [number, number, number, number, number, number, number, number, number, number];
  ownerId: string | null;
  intendedId: string | null;
  passInProg: boolean;
  lastTouch: TeamSide;
  netPt: [number, number, number] | null;
  netSide: TeamSide | null;
  netTimer: number;
  players: PlayerTuple[];
  setPiece: SetPieceState | null;
  goalBanner: GoalBannerInfo | null;
  shootout: ShootoutState | null;
  homeStats: MatchStats;
  awayStats: MatchStats;
  homeFormation: FormationId;
  awayFormation: FormationId;
  awayMentality: Mentality;
  awayDefId: string | null;
  pvpTempo: PvpTempo;
  offsideEnabled: boolean;
  events: MatchEvent[];
}

export function encodeSnapshot(
  sim: MatchSimulation,
  seq: number,
  epoch: number,
  events: MatchEvent[],
  paused: boolean = false,
): StateSnapshot {
  const b = sim.ball;
  const trailCode = TRAIL_LIST.indexOf(b.trailType);
  const players: PlayerTuple[] = sim.players.map((p) => [
    r2(p.pos.x),
    r2(p.pos.z),
    r2(p.vel.x),
    r2(p.vel.z),
    r3(p.facing),
    ANIM_LIST.indexOf(p.animState),
    r2(p.animTime),
    r2(p.diveDir.z),
  ]);

  return {
    seq,
    epoch,
    phase: sim.phase,
    half: sim.half,
    clock: r2(sim.clock),
    homeScore: sim.homeScore,
    awayScore: sim.awayScore,
    atkDir: sim.attackDirHome,
    slowMo: r2(sim.currentSlowMoFactor),
    scorerId: sim.scorerId,
    paused,
    ball: [
      r2(b.pos.x),
      r2(b.pos.y),
      r2(b.pos.z),
      r2(b.vel.x),
      r2(b.vel.y),
      r2(b.vel.z),
      r2(b.spin.x),
      r2(b.spin.y),
      r2(b.spin.z),
      trailCode >= 0 ? trailCode : 0,
    ],
    ownerId: b.ownerId,
    intendedId: b.intendedReceiverId,
    passInProg: b.passInProgress,
    lastTouch: b.lastTouchSide,
    netPt: b.netImpactPoint
      ? [r2(b.netImpactPoint.x), r2(b.netImpactPoint.y), r2(b.netImpactPoint.z)]
      : null,
    netSide: b.netImpactSide,
    netTimer: r2(b.netImpactTimer),
    players,
    setPiece: sim.setPiece ? { ...sim.setPiece, spot: { ...sim.setPiece.spot } } : null,
    goalBanner: sim.goalBanner ? { ...sim.goalBanner } : null,
    shootout: sim.shootout
      ? {
          active: sim.shootout.active,
          turnSide: sim.shootout.turnSide,
          round: sim.shootout.round,
          kicksHome: [...sim.shootout.kicksHome],
          kicksAway: [...sim.shootout.kicksAway],
          phase: sim.shootout.phase,
          phaseTimer: r2(sim.shootout.phaseTimer),
          playerDiveChosen: null,
          aiShotPlanned: null,
          takerId: sim.shootout.takerId,
          keeperId: sim.shootout.keeperId,
          winner: sim.shootout.winner,
          lastResultText: sim.shootout.lastResultText,
          kickerLocked: Boolean(sim.shootout.kickerLocked),
          keeperLocked: Boolean(sim.shootout.keeperLocked),
          lockedShot: null,
          lockedDive: null,
        }
      : null,
    homeStats: { ...sim.homeStats },
    awayStats: { ...sim.awayStats },
    homeFormation: sim.config.homeFormation,
    awayFormation: sim.config.awayFormation,
    awayMentality: sim.awayMentality,
    awayDefId: sim.selectedDefenderAwayId,
    pvpTempo: sim.pvpTempo,
    offsideEnabled: sim.config.offsideEnabled,
    events,
  };
}

function applyDiscreteState(sim: MatchSimulation, snap: StateSnapshot): void {
  sim.phase = snap.phase;
  sim.half = snap.half;
  sim.clock = snap.clock;
  sim.homeScore = snap.homeScore;
  sim.awayScore = snap.awayScore;
  sim.attackDirHome = snap.atkDir;
  sim.currentSlowMoFactor = snap.slowMo;
  sim.scorerId = snap.scorerId;
  sim.awayIsHuman = true;
  sim.pvpTempo = snap.pvpTempo;
  sim.config.homeFormation = snap.homeFormation;
  sim.config.awayFormation = snap.awayFormation;
  sim.config.offsideEnabled = snap.offsideEnabled;
  sim.awayMentality = snap.awayMentality;
  sim.selectedDefenderAwayId = snap.awayDefId ?? null;

  sim.ball.ownerId = snap.ownerId;
  sim.ball.intendedReceiverId = snap.intendedId;
  sim.ball.passInProgress = snap.passInProg;
  sim.ball.lastTouchSide = snap.lastTouch;
  sim.ball.vel.x = snap.ball[3];
  sim.ball.vel.y = snap.ball[4];
  sim.ball.vel.z = snap.ball[5];
  sim.ball.spin.x = snap.ball[6];
  sim.ball.spin.y = snap.ball[7];
  sim.ball.spin.z = snap.ball[8];
  sim.ball.trailType = TRAIL_LIST[snap.ball[9]] ?? 'none';
  sim.ball.netImpactPoint = snap.netPt
    ? { x: snap.netPt[0], y: snap.netPt[1], z: snap.netPt[2] }
    : null;
  sim.ball.netImpactSide = snap.netSide;
  sim.ball.netImpactTimer = snap.netTimer;

  sim.setPiece = snap.setPiece ? { ...snap.setPiece, spot: { ...snap.setPiece.spot } } : null;
  sim.goalBanner = snap.goalBanner ? { ...snap.goalBanner } : null;
  sim.shootout = snap.shootout ? { ...snap.shootout } : null;
  sim.homeStats = { ...snap.homeStats };
  sim.awayStats = { ...snap.awayStats };

  for (let i = 0; i < snap.players.length && i < sim.players.length; i++) {
    const t = snap.players[i];
    const p = sim.players[i];
    p.vel.x = t[2];
    p.vel.z = t[3];
    p.animState = ANIM_LIST[t[5]] ?? 'idle';
    p.animTime = t[6];
    p.diveDir.z = t[7];
  }
}

export function decodeAndApplyInstant(sim: MatchSimulation, snap: StateSnapshot): void {
  applyDiscreteState(sim, snap);
  sim.ball.pos.x = snap.ball[0];
  sim.ball.pos.y = snap.ball[1];
  sim.ball.pos.z = snap.ball[2];
  for (let i = 0; i < snap.players.length && i < sim.players.length; i++) {
    const t = snap.players[i];
    const p = sim.players[i];
    p.pos.x = t[0];
    p.pos.z = t[1];
    p.facing = t[4];
  }
}

function lerpAngle(a: number, b: number, t: number): number {
  let delta = b - a;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return a + delta * t;
}

/**
 * Buffers two host snapshots so the Guest renders 25Hz network updates at smooth 60fps.
 * Automatically snaps on teleports > 6m (e.g., kick-off reset or shootout setup).
 */
export class SnapshotInterpolator {
  private prev: StateSnapshot | null = null;
  private curr: StateSnapshot | null = null;
  private prevTimeMs = 0;
  private currTimeMs = 0;
  private pendingEvents: MatchEvent[] = [];
  private lastSeq = -1;
  private lastEpoch = -1;

  reset(): void {
    this.prev = null;
    this.curr = null;
    this.prevTimeMs = 0;
    this.currTimeMs = 0;
    this.pendingEvents = [];
    this.lastSeq = -1;
    this.lastEpoch = -1;
  }

  push(sim: MatchSimulation, snap: StateSnapshot, nowMs: number): void {
    if (snap.epoch !== this.lastEpoch) {
      this.prev = null;
      this.curr = null;
      this.lastSeq = -1;
      this.lastEpoch = snap.epoch;
    } else if (snap.seq <= this.lastSeq) {
      return; // drop stale out-of-order packets
    }
    this.lastSeq = snap.seq;

    this.prev = this.curr;
    this.prevTimeMs = this.currTimeMs;
    this.curr = snap;
    this.currTimeMs = nowMs;

    if (snap.events.length > 0) {
      this.pendingEvents.push(...snap.events);
    }

    applyDiscreteState(sim, snap);
    if (!this.prev) {
      decodeAndApplyInstant(sim, snap);
    }
  }

  drainEvents(): MatchEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const out = this.pendingEvents;
    this.pendingEvents = [];
    return out;
  }

  applyInterpolated(sim: MatchSimulation, nowMs: number): void {
    if (!this.curr) return;
    if (!this.prev) {
      decodeAndApplyInstant(sim, this.curr);
      return;
    }

    const span = Math.max(16, this.currTimeMs - this.prevTimeMs);
    // Slight extrapolation headroom prevented by clamp at 1.0
    const alpha = Math.max(0, Math.min(1, (nowMs - this.currTimeMs + span) / span));

    const pb = this.prev.ball;
    const cb = this.curr.ball;
    const bDist = Math.hypot(cb[0] - pb[0], cb[2] - pb[2]);
    if (bDist > 6.5) {
      sim.ball.pos.x = cb[0];
      sim.ball.pos.y = cb[1];
      sim.ball.pos.z = cb[2];
    } else {
      sim.ball.pos.x = pb[0] + (cb[0] - pb[0]) * alpha;
      sim.ball.pos.y = pb[1] + (cb[1] - pb[1]) * alpha;
      sim.ball.pos.z = pb[2] + (cb[2] - pb[2]) * alpha;
    }

    const n = Math.min(sim.players.length, this.curr.players.length, this.prev.players.length);
    for (let i = 0; i < n; i++) {
      const pp = this.prev.players[i];
      const cp = this.curr.players[i];
      const p = sim.players[i];
      const d = Math.hypot(cp[0] - pp[0], cp[1] - pp[1]);
      if (d > 6.0) {
        p.pos.x = cp[0];
        p.pos.z = cp[1];
        p.facing = cp[4];
      } else {
        p.pos.x = pp[0] + (cp[0] - pp[0]) * alpha;
        p.pos.z = pp[1] + (cp[1] - pp[1]) * alpha;
        p.facing = lerpAngle(pp[4], cp[4], alpha);
      }
    }
  }
}
