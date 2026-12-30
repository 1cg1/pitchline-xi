import { getAwayKitColors, getClubById } from '../data/clubs';
import { FORMATIONS, normToWorld } from '../data/formations';
import type {
  BallState,
  ClubData,
  DrawPreview,
  FormationId,
  GoalBannerInfo,
  HudSnapshot,
  KitColors,
  MatchConfig,
  MatchEvent,
  MatchPhase,
  MatchStats,
  Mentality,
  NetRole,
  PlayerState,
  PvpTempo,
  QueuedAction,
  SetPieceState,
  SetPieceType,
  ShootoutState,
  TeamSide,
  Vec2,
  Vec3,
} from '../types/game';
import { computeTeamTargets, decideAiBallAction } from './ai';
import {
  BALL_RADIUS,
  CONTROL_RADIUS,
  DIFFICULTY_PARAMS,
  FULL_DURATION_SEC,
  GK_CONTROL_RADIUS,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  HALF_DURATION_SEC,
  HALF_LENGTH,
  HALF_WIDTH,
  KICK_COOLDOWN,
  KICKER_IMMUNE_TIME,
  PENALTY_SPOT_DIST,
  PLAYER_BASE_SPEED,
  PLAYER_RADIUS,
  SLIDE_DURATION,
  SLIDE_TACKLE_RADIUS,
  STUN_AFTER_TACKLE,
  TACKLE_RADIUS,
} from './constants';
import {
  calculateShotXg,
  clamp,
  dist2,
  getOffsideLineX,
  isPlayerOffside,
  normalize2,
  solveCurvedKick,
  stepBallPhysics,
} from './physics';

function createEmptyStats(): MatchStats {
  return {
    goals: 0,
    shots: 0,
    shotsOnTarget: 0,
    passesAttempted: 0,
    passesCompleted: 0,
    possessionTime: 0,
    tackles: 0,
    interceptions: 0,
    saves: 0,
    xg: 0,
  };
}

function createFreshBall(): BallState {
  return {
    pos: { x: 0, y: BALL_RADIUS, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    magnusAcc: { x: 0, z: 0 },
    magnusTimer: 0,
    spin: { x: 0, y: 0, z: 0 },
    ownerId: null,
    lastTouchSide: 'home',
    lastKickerId: null,
    lastKickerSide: 'home',
    lastKickerImmuneTimer: 0,
    intendedReceiverId: null,
    passStartedInOffside: new Set<string>(),
    passOriginX: 0,
    passInProgress: false,
    isShot: false,
    shotOriginDist: 0,
    shotCurveAmt: 0,
    shotXg: 0,
    shotTakerId: null,
    shotWasVolley: false,
    lastGrounded: true,
    netImpactPoint: null,
    netImpactSide: null,
    netImpactTimer: 0,
    setPieceGraceTimer: 0,
    trailType: 'none',
  };
}

function buildTeamPlayers(
  club: ClubData,
  side: TeamSide,
  formationId: FormationId,
  attackDir: 1 | -1,
): PlayerState[] {
  const shape = FORMATIONS[formationId];
  return club.roster.map((r, idx) => {
    const pos = normToWorld(
      shape.kickoff[idx].fx,
      shape.kickoff[idx].fz,
      attackDir,
      HALF_LENGTH,
      HALF_WIDTH,
    );
    return {
      id: `${side}-${idx}`,
      side,
      slotIndex: idx,
      number: r.number,
      name: r.name,
      role: r.role,
      pos: { ...pos },
      vel: { x: 0, z: 0 },
      facing: attackDir > 0 ? Math.PI / 2 : -Math.PI / 2,
      stamina: 1.0,
      stats: { ...r.stats },
      skinTone: r.skinTone,
      hairColor: r.hairColor,
      animState: 'idle',
      animTime: idx * 0.4,
      kickCooldown: 0,
      stunTimer: 0,
      diveDir: { x: 0, y: 0, z: 0 },
      diveTimer: 0,
      diveCooldown: 0,
      slideTimer: 0,
      slideDir: { x: 0, z: 0 },
      manualOrder: null,
      targetPos: { ...pos },
    };
  });
}

export class MatchSimulation {
  config: MatchConfig;
  homeClub: ClubData;
  awayClub: ClubData;
  awayActiveKit: KitColors;

  phase: MatchPhase = 'PRE_MATCH';
  half: 1 | 2 = 1;
  clock: number = 0; // simulation match clock in seconds (0..300)
  attackDirHome: 1 | -1 = 1; // 1st half home attacks +X, 2nd half swaps to -X

  players: PlayerState[] = [];
  homePlayers: PlayerState[] = [];
  awayPlayers: PlayerState[] = [];
  ball: BallState = createFreshBall();

  homeScore: number = 0;
  awayScore: number = 0;
  homeStats: MatchStats = createEmptyStats();
  awayStats: MatchStats = createEmptyStats();
  mentality: Mentality = 'balanced';
  awayMentality: Mentality = 'balanced';
  awayIsHuman: boolean = false;
  pvpTempo: PvpTempo = 'tactical';

  setPiece: SetPieceState | null = null;
  goalBanner: GoalBannerInfo | null = null;
  goalCelebrationTimer: number = 0;
  scorerId: string | null = null;
  kickoffSide: TeamSide = 'home';

  queuedAction: QueuedAction | null = null;
  queuedActionAway: QueuedAction | null = null;
  shootout: ShootoutState | null = null;

  // Dynamic slow-motion state (updated in real time seconds)
  isDrawing: boolean = false;
  isDrawingAway: boolean = false;
  manualPauseSlowMo: boolean = false;
  moveInputHome: Vec2 = { x: 0, z: 0 };
  moveInputAway: Vec2 = { x: 0, z: 0 };
  selectedDefenderHomeId: string | null = null;
  selectedDefenderAwayId: string | null = null;
  private possessionRealTimer: number = 0;
  private lastPlayerOwned: boolean = false;
  private pvpSlowMoBudget: number = 1.35;
  private lastPvpOwnerId: string | null = null;
  currentSlowMoFactor: number = 1.0;

  // AI cadence
  private aiDecisionTimer: number = 0;
  private aiTargetTimer: number = 0;

  // Event queue drained by renderer/audio
  events: MatchEvent[] = [];

  private playerMap: Map<string, PlayerState> = new Map();

  constructor(config: MatchConfig) {
    this.config = { ...config };
    this.homeClub = getClubById(config.homeClubId);
    this.awayClub = getClubById(config.awayClubId);
    this.awayActiveKit = getAwayKitColors(this.homeClub, this.awayClub);
    this.resetMatch(config);
  }

  getPlayerById(id: string | null): PlayerState | null {
    if (!id) return null;
    return this.playerMap.get(id) ?? null;
  }

  resetMatch(config?: Partial<MatchConfig>): void {
    if (config) {
      this.config = { ...this.config, ...config };
    }
    this.homeClub = getClubById(this.config.homeClubId);
    this.awayClub = getClubById(this.config.awayClubId);
    this.awayActiveKit = getAwayKitColors(this.homeClub, this.awayClub);
    this.awayIsHuman = Boolean(this.config.awayIsHuman);
    this.pvpTempo = this.config.pvpTempo ?? 'tactical';

    this.half = 1;
    this.clock = 0;
    this.attackDirHome = 1;
    this.homeScore = 0;
    this.awayScore = 0;
    this.homeStats = createEmptyStats();
    this.awayStats = createEmptyStats();
    this.mentality = 'balanced';
    this.awayMentality = 'balanced';
    this.goalBanner = null;
    this.goalCelebrationTimer = 0;
    this.scorerId = null;
    this.queuedAction = null;
    this.queuedActionAway = null;
    this.shootout = null;
    this.possessionRealTimer = 0;
    this.lastPlayerOwned = false;
    this.isDrawingAway = false;
    this.moveInputHome = { x: 0, z: 0 };
    this.moveInputAway = { x: 0, z: 0 };
    this.selectedDefenderHomeId = null;
    this.selectedDefenderAwayId = null;
    this.pvpSlowMoBudget = 1.35;
    this.lastPvpOwnerId = null;
    this.currentSlowMoFactor = 1.0;
    this.aiDecisionTimer = 0.25;
    this.aiTargetTimer = 0;
    this.events = [];

    this.rebuildPlayers();
    this.setupSetPiece('KICKOFF', 'home', { x: 0, z: 0 }, false);
    this.phase = 'PRE_MATCH';
  }

  private rebuildPlayers(): void {
    const home = buildTeamPlayers(
      this.homeClub,
      'home',
      this.config.homeFormation,
      this.attackDirHome,
    );
    const away = buildTeamPlayers(
      this.awayClub,
      'away',
      this.config.awayFormation,
      (this.attackDirHome * -1) as 1 | -1,
    );
    this.homePlayers = home;
    this.awayPlayers = away;
    this.players = [...home, ...away];
    this.playerMap = new Map(this.players.map((p) => [p.id, p]));
  }

  startMatch(): void {
    this.resetMatch();
    this.phase = 'SET_PIECE';
    this.setupSetPiece('KICKOFF', 'home', { x: 0, z: 0 }, true);
    this.events.push({ type: 'WHISTLE', text: 'KICK OFF' });
  }

  startSecondHalf(): void {
    this.half = 2;
    this.clock = HALF_DURATION_SEC;
    this.attackDirHome = -1;
    this.goalBanner = null;
    this.queuedAction = null;
    this.queuedActionAway = null;
    this.selectedDefenderHomeId = null;
    this.selectedDefenderAwayId = null;
    this.setupSetPiece('KICKOFF', 'away', { x: 0, z: 0 }, true);
    this.phase = 'SET_PIECE';
    this.events.push({ type: 'WHISTLE', text: '2ND HALF' });
  }

  getAttackDir(side: TeamSide): 1 | -1 {
    return side === 'home' ? this.attackDirHome : ((this.attackDirHome * -1) as 1 | -1);
  }

  setHomeFormation(formation: FormationId): void {
    this.config.homeFormation = formation;
  }

  setFormationForSide(side: TeamSide, formation: FormationId): void {
    if (side === 'home') this.config.homeFormation = formation;
    else this.config.awayFormation = formation;
  }

  setMentality(mentality: Mentality): void {
    this.mentality = mentality;
  }

  setMentalityForSide(side: TeamSide, mentality: Mentality): void {
    if (side === 'home') this.mentality = mentality;
    else this.awayMentality = mentality;
  }

  setMoveInput(side: TeamSide, dir: Vec2): void {
    const mag = Math.hypot(dir.x, dir.z);
    const norm: Vec2 = mag > 0.05 ? { x: dir.x / mag, z: dir.z / mag } : { x: 0, z: 0 };
    if (side === 'home') this.moveInputHome = norm;
    else this.moveInputAway = norm;
  }

  setSelectedDefender(side: TeamSide, playerId: string | null): void {
    let validId: string | null = null;
    if (playerId !== null) {
      const p = this.getPlayerById(playerId);
      if (p && p.side === side && p.role !== 'GK') {
        validId = p.id;
      }
    }
    if (side === 'home') this.selectedDefenderHomeId = validId;
    else this.selectedDefenderAwayId = validId;
  }

  startShootout(): void {
    this.attackDirHome = 1;
    this.phase = 'SHOOTOUT';
    this.goalBanner = null;
    this.setPiece = null;
    this.queuedAction = null;
    this.queuedActionAway = null;
    this.selectedDefenderHomeId = null;
    this.selectedDefenderAwayId = null;
    this.shootout = {
      active: true,
      turnSide: 'home',
      round: 1,
      kicksHome: [],
      kicksAway: [],
      phase: 'AIM',
      phaseTimer: 0,
      playerDiveChosen: null,
      aiShotPlanned: null,
      takerId: 'home-8', // #9 ST
      keeperId: 'away-0',
      winner: null,
      lastResultText: '',
      kickerLocked: false,
      keeperLocked: false,
      lockedShot: null,
      lockedDive: null,
    };
    this.positionForShootoutTurn();
    this.events.push({ type: 'WHISTLE', text: 'PENALTIES' });
  }

  private positionForShootoutTurn(): void {
    if (!this.shootout) return;
    const kickSide = this.shootout.turnSide;
    const goalX = HALF_LENGTH; // Always stage shootout at the +X goal for dramatic camera
    const spotX = goalX - PENALTY_SPOT_DIST;

    this.ball = createFreshBall();
    this.ball.pos = { x: spotX, y: BALL_RADIUS, z: 0 };

    // Put everyone else politely near halfway circle
    this.players.forEach((p, idx) => {
      p.vel = { x: 0, z: 0 };
      p.animState = 'idle';
      p.manualOrder = null;
      p.diveTimer = 0;
      p.slideTimer = 0;
      p.kickCooldown = 0;
      p.pos = { x: 6 + (idx % 5) * 1.4, z: ((idx - 10) * 1.6) };
      p.facing = Math.PI / 2;
    });

    const takerId = kickSide === 'home' ? 'home-8' : 'away-8';
    const keeperId = kickSide === 'home' ? 'away-0' : 'home-0';
    this.shootout.takerId = takerId;
    this.shootout.keeperId = keeperId;

    const taker = this.getPlayerById(takerId);
    const keeper = this.getPlayerById(keeperId);
    if (taker) {
      taker.pos = { x: spotX - 1.4, z: 0 };
      taker.facing = Math.PI / 2;
      this.ball.ownerId = kickSide === 'home' ? taker.id : null;
    }
    if (keeper) {
      keeper.pos = { x: goalX - 0.55, z: 0 };
      keeper.facing = -Math.PI / 2;
    }
    this.shootout.phase = 'AIM';
    this.shootout.playerDiveChosen = null;
    this.shootout.aiShotPlanned = null;
    this.shootout.kickerLocked = false;
    this.shootout.keeperLocked = false;
    this.shootout.lockedShot = null;
    this.shootout.lockedDive = null;
  }

  drainEvents(): MatchEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  /**
   * Compute dynamic Score!-style time dilation (real seconds drive decay).
   */
  getEffectiveTimeScale(realDt: number): number {
    if (this.phase === 'PRE_MATCH' || this.phase === 'HALFTIME' || this.phase === 'FULLTIME') {
      this.currentSlowMoFactor = 1.0;
      return 1.0;
    }
    if (this.phase === 'SHOOTOUT' || this.phase === 'GOAL_CELEBRATION') {
      this.currentSlowMoFactor = 1.0;
      return 1.0;
    }

    const owner = this.ball.ownerId ? this.getPlayerById(this.ball.ownerId) : null;

    // Symmetric PvP tempo (live real-time OR short capped tactical slow-mo while ball-owner draws)
    if (this.awayIsHuman) {
      if (this.pvpTempo === 'live' || this.phase !== 'PLAYING') {
        this.currentSlowMoFactor += (1.0 - this.currentSlowMoFactor) * Math.min(1, realDt * 10);
        return this.phase === 'SET_PIECE' ? 1.0 : this.currentSlowMoFactor;
      }
      if (this.ball.ownerId !== this.lastPvpOwnerId) {
        this.lastPvpOwnerId = this.ball.ownerId;
        this.pvpSlowMoBudget = 1.35;
      }
      const ownerDrawing = owner
        ? (owner.side === 'home' ? this.isDrawing : this.isDrawingAway)
        : false;
      if (ownerDrawing && this.pvpSlowMoBudget > 0 && owner?.manualOrder?.type !== 'dribble') {
        this.pvpSlowMoBudget = Math.max(0, this.pvpSlowMoBudget - realDt);
        this.currentSlowMoFactor = 0.28;
        return 0.28;
      }
      this.currentSlowMoFactor += (1.0 - this.currentSlowMoFactor) * Math.min(1, realDt * 10);
      return this.currentSlowMoFactor;
    }

    const isPlayerOwned = owner?.side === 'home' && owner.manualOrder?.type !== 'dribble';
    const isPlayerSetPiece = this.phase === 'SET_PIECE' && this.setPiece?.side === 'home' && this.setPiece.ready;
    const isHomeMoving = Math.hypot(this.moveInputHome.x, this.moveInputHome.z) > 0.05;

    if (isPlayerOwned && isHomeMoving && !this.isDrawing) {
      this.possessionRealTimer = 10;
      this.manualPauseSlowMo = false;
      this.lastPlayerOwned = true;
      this.currentSlowMoFactor += (1.0 - this.currentSlowMoFactor) * Math.min(1, realDt * 14);
      return this.currentSlowMoFactor;
    }

    if (isPlayerOwned && !this.lastPlayerOwned) {
      this.possessionRealTimer = 0;
      if (this.config.slowMoMode !== 'fast') {
        this.events.push({ type: 'SLOMO_ENTER' });
      }
    }
    this.lastPlayerOwned = isPlayerOwned;

    if (this.isDrawing) {
      const target =
        this.config.slowMoMode === 'freeze'
          ? 0.008
          : isPlayerOwned || isPlayerSetPiece
            ? 0.055
            : 0.24;
      this.currentSlowMoFactor = target;
      return target;
    }

    if (this.manualPauseSlowMo && (isPlayerOwned || isPlayerSetPiece)) {
      this.currentSlowMoFactor = 0.01;
      return 0.01;
    }

    if (isPlayerSetPiece) {
      this.currentSlowMoFactor = 0.08;
      return 0.08;
    }

    if (isPlayerOwned) {
      this.possessionRealTimer += realDt;
      const mode = this.config.slowMoMode;
      const slowFloor = mode === 'freeze' ? 0.008 : mode === 'fast' ? 0.62 : 0.16;
      const holdSec = mode === 'freeze' ? 3.2 : mode === 'fast' ? 0.9 : 2.1;
      if (this.possessionRealTimer < holdSec) {
        this.currentSlowMoFactor = slowFloor;
      } else {
        const ramp = clamp((this.possessionRealTimer - holdSec) / 0.85, 0, 1);
        this.currentSlowMoFactor = slowFloor + (1 - slowFloor) * ramp;
      }
      return this.currentSlowMoFactor;
    }

    // One-touch volley anticipation dip
    if (
      owner === null &&
      this.ball.passInProgress &&
      this.ball.intendedReceiverId?.startsWith('home-') &&
      !this.queuedAction
    ) {
      const rec = this.getPlayerById(this.ball.intendedReceiverId);
      if (rec && dist2(rec.pos, this.ball.pos) < 5.5 && this.ball.pos.y < 3.0) {
        this.currentSlowMoFactor = this.config.slowMoMode === 'fast' ? 0.8 : 0.42;
        return this.currentSlowMoFactor;
      }
    }

    this.currentSlowMoFactor += (1.0 - this.currentSlowMoFactor) * Math.min(1, realDt * 8);
    return this.currentSlowMoFactor;
  }

  /**
   * Apply a player-drawn tactical action immediately (or queue it for one-touch volley!).
   */
  applyDrawAction(preview: DrawPreview, side: TeamSide = 'home'): void {
    // Handle shootout actions
    if (this.phase === 'SHOOTOUT' && this.shootout && this.shootout.phase === 'AIM') {
      const so = this.shootout;
      if (this.awayIsHuman) {
        // PvP simultaneous lock-in: wait for both kicker and keeper before launching!
        if (preview.type === 'SHOOTOUT_SHOT' && side === so.turnSide && preview.goalTarget) {
          so.lockedShot = { target: { ...preview.goalTarget }, curve: preview.curveOffset };
          so.kickerLocked = true;
        } else if (preview.type === 'SHOOTOUT_DIVE' && side !== so.turnSide) {
          so.lockedDive = { z: preview.end.z, y: preview.targetY ?? 1.2 };
          so.keeperLocked = true;
        }
        if (so.kickerLocked && so.keeperLocked && so.lockedShot && so.lockedDive) {
          const taker = this.getPlayerById(so.takerId);
          const keeper = this.getPlayerById(so.keeperId);
          if (taker && keeper) {
            this.executeKick(
              taker,
              { x: so.lockedShot.target.x, z: so.lockedShot.target.z },
              so.lockedShot.curve,
              'shot',
              so.lockedShot.target.y,
              undefined,
              true,
            );
            const dz = so.lockedDive.z - keeper.pos.z;
            keeper.diveTimer = 0.48;
            keeper.diveDir = {
              x: 0,
              y: clamp(so.lockedDive.y, 0.4, 2.2),
              z: clamp(dz, -3.1, 3.1),
            };
            keeper.animState = 'dive';
            keeper.animTime = 0;
            keeper.vel.z = keeper.diveDir.z / 0.34;
          }
          so.phase = 'BALL_IN_FLIGHT';
          so.phaseTimer = 0;
        }
        return;
      }

      if (preview.type === 'SHOOTOUT_SHOT' && preview.goalTarget) {
        const taker = this.getPlayerById(so.takerId);
        if (!taker) return;
        this.executeKick(
          taker,
          { x: preview.goalTarget.x, z: preview.goalTarget.z },
          preview.curveOffset,
          'shot',
          preview.targetY ?? 1.2,
          undefined,
          true,
        );
        // Away GK dives toward a reaction guess
        const awayGk = this.getPlayerById(so.keeperId);
        if (awayGk) {
          const diff = DIFFICULTY_PARAMS[this.config.difficulty];
          const readChance = this.config.difficulty === 'world-class' ? 0.56 : this.config.difficulty === 'pro' ? 0.42 : 0.28;
          const readsRight = Math.random() < readChance;
          const guessZ = readsRight
            ? preview.goalTarget.z
            : (Math.random() > 0.5 ? 1 : -1) * (1.8 + Math.random() * 1.8);
          awayGk.diveTimer = 0.48;
          awayGk.diveDir = {
            x: 0,
            y: clamp(preview.goalTarget.y, 0.4, 2.1),
            z: clamp(guessZ, -diff.gkReach, diff.gkReach),
          };
          awayGk.animState = 'dive';
          awayGk.animTime = 0;
          awayGk.vel.z = awayGk.diveDir.z / 0.36;
        }
        so.phase = 'BALL_IN_FLIGHT';
        so.phaseTimer = 0;
        return;
      }
      if (preview.type === 'SHOOTOUT_DIVE') {
        so.playerDiveChosen = { ...preview.end };
        // Trigger AI penalty shot!
        const taker = this.getPlayerById(so.takerId);
        const homeGk = this.getPlayerById(so.keeperId);
        if (taker && homeGk) {
          const corners = [-3.15, -2.2, 0.0, 2.2, 3.15];
          const targetZ = corners[Math.floor(Math.random() * corners.length)] + (Math.random() - 0.5) * 0.5;
          const targetY = clamp(0.45 + Math.random() * 1.85, 0.4, 2.3);
          const curve = (Math.random() - 0.5) * 3.0;
          this.executeKick(
            taker,
            { x: HALF_LENGTH, z: targetZ },
            curve,
            'shot',
            targetY,
            undefined,
            true,
          );
          const dz = preview.end.z - homeGk.pos.z;
          homeGk.diveTimer = 0.48;
          homeGk.diveDir = {
            x: 0,
            y: preview.targetY ?? 1.2,
            z: clamp(dz, -3.1, 3.1),
          };
          homeGk.animState = 'dive';
          homeGk.animTime = 0;
          homeGk.vel.z = homeGk.diveDir.z / 0.34;
        }
        so.phase = 'BALL_IN_FLIGHT';
        so.phaseTimer = 0;
        return;
      }
    }

    const actor = this.getPlayerById(preview.actorId);
    if (!actor || actor.side !== side) return;

    // One-touch queued kick while ball is still arriving!
    if (
      preview.isOneTouch &&
      this.ball.ownerId === null &&
      (preview.type === 'PASS' ||
        preview.type === 'THROUGH_BALL' ||
        preview.type === 'LOFT' ||
        preview.type === 'SHOT')
    ) {
      const qa: QueuedAction = {
        preview,
        receiverId: actor.id,
        expiresAt: this.clock + 2.2,
      };
      if (side === 'home') this.queuedAction = qa;
      else this.queuedActionAway = qa;
      return;
    }

    if (preview.type === 'OFF_BALL_RUN') {
      actor.manualOrder = {
        type: 'run',
        path: preview.rawPath.length > 0 ? preview.rawPath : [preview.end],
        expiresAt: this.clock + 4.8,
        cursor: 0,
      };
      return;
    }

    if (preview.type === 'DEFEND_SELECT') {
      this.setSelectedDefender(side, preview.targetPlayerId ?? null);
      return;
    }

    if (preview.type === 'DEFEND_PRESS') {
      actor.manualOrder = {
        type: 'press',
        path: [preview.end],
        targetPlayerId: preview.targetPlayerId,
        expiresAt: this.clock + 3.5,
        cursor: 0,
      };
      return;
    }

    if (preview.type === 'DEFEND_MARK') {
      actor.manualOrder = {
        type: 'mark',
        path: preview.rawPath.length > 0 ? preview.rawPath : [preview.end],
        targetPlayerId: preview.targetPlayerId,
        expiresAt: this.clock + 5.0,
        cursor: 0,
      };
      return;
    }

    if (preview.type === 'DEFEND_SLIDE') {
      const dir = normalize2({ x: preview.end.x - actor.pos.x, z: preview.end.z - actor.pos.z });
      actor.slideTimer = SLIDE_DURATION;
      actor.slideDir = dir;
      actor.vel = { x: dir.x * PLAYER_BASE_SPEED * 1.48, z: dir.z * PLAYER_BASE_SPEED * 1.48 };
      actor.animState = 'slide';
      actor.animTime = 0;
      actor.facing = Math.atan2(dir.x, dir.z);
      return;
    }

    if (preview.type === 'DRIBBLE') {
      actor.manualOrder = {
        type: 'dribble',
        path: preview.rawPath.length > 0 ? preview.rawPath : [preview.end],
        expiresAt: this.clock + 5.0,
        cursor: 0,
      };
      this.possessionRealTimer = 10; // resume brisk game speed while dribbling!
      this.manualPauseSlowMo = false;
      return;
    }

    // Immediate Kick (Pass / Through Ball / Loft / Shot)
    if (
      preview.type === 'PASS' ||
      preview.type === 'THROUGH_BALL' ||
      preview.type === 'LOFT' ||
      preview.type === 'SHOT'
    ) {
      const isAllowed =
        this.ball.ownerId === actor.id ||
        (this.phase === 'SET_PIECE' && this.setPiece?.side === actor.side) ||
        dist2(actor.pos, this.ball.pos) < 3.6;

      if (!isAllowed) return;

      const kind = preview.kickKind ?? (preview.type === 'SHOT' ? 'shot' : preview.type === 'LOFT' ? 'loft' : 'ground');
      const endTarget =
        preview.type === 'SHOT' && preview.goalTarget
          ? { x: preview.goalTarget.x, z: preview.goalTarget.z }
          : preview.end;

      this.executeKick(
        actor,
        endTarget,
        preview.curveOffset,
        kind,
        preview.targetY ?? (kind === 'loft' ? 0.5 : BALL_RADIUS),
        preview.targetPlayerId,
        false,
      );
      if (side === 'home') {
        this.manualPauseSlowMo = false;
        this.possessionRealTimer = 0;
      }
      this.pvpSlowMoBudget = 1.35;
    }
  }

  /** Execute a physics-accurate kick by a player (shared by human and AI). */
  executeKick(
    kicker: PlayerState,
    target: Vec2,
    curveOffset: number,
    kind: 'ground' | 'loft' | 'shot',
    targetY: number,
    intendedReceiverId?: string,
    isVolley: boolean = false,
  ): void {
    const start: Vec3 = {
      x: this.ball.pos.x,
      y: Math.max(this.ball.pos.y, BALL_RADIUS),
      z: this.ball.pos.z,
    };
    const solved = solveCurvedKick(start, target, curveOffset, kind, targetY);

    const side = kicker.side;
    const attackDir: 1 | -1 = side === 'home' ? this.attackDirHome : (this.attackDirHome * -1) as 1 | -1;
    const stats = side === 'home' ? this.homeStats : this.awayStats;

    // Record offside snapshots at moment of kick
    const offsideLineX = getOffsideLineX(this.players, side, attackDir, this.ball.pos.x);
    const offsideSet = new Set<string>();
    if (
      this.config.offsideEnabled &&
      this.phase === 'PLAYING' &&
      kind !== 'shot'
    ) {
      for (const mate of this.players) {
        if (mate.side === side && mate.id !== kicker.id && isPlayerOffside(mate, offsideLineX, attackDir)) {
          offsideSet.add(mate.id);
        }
      }
    }

    this.ball.ownerId = null;
    this.ball.pos = { ...start };
    this.ball.vel = { ...solved.vel };
    this.ball.magnusAcc = { ...solved.magnusAcc };
    this.ball.magnusTimer = solved.flightTime * 1.15;
    this.ball.spin = { ...solved.spin };
    this.ball.lastTouchSide = side;
    this.ball.lastKickerId = kicker.id;
    this.ball.lastKickerSide = side;
    this.ball.lastKickerImmuneTimer = KICKER_IMMUNE_TIME;
    this.ball.intendedReceiverId = intendedReceiverId ?? null;
    this.ball.passStartedInOffside = offsideSet;
    this.ball.passOriginX = start.x;
    this.ball.passInProgress = kind !== 'shot';
    this.ball.isShot = kind === 'shot';
    this.ball.trailType = kind === 'shot' ? 'shot' : kind === 'loft' ? 'loft' : 'pass';
    this.ball.setPieceGraceTimer = this.phase === 'SET_PIECE' ? 0.35 : 0;

    kicker.kickCooldown = KICK_COOLDOWN;
    kicker.manualOrder = null;
    kicker.animState = 'kick';
    kicker.animTime = 0;
    const kickDir = normalize2({ x: target.x - kicker.pos.x, z: target.z - kicker.pos.z });
    if (kickDir.x !== 0 || kickDir.z !== 0) {
      kicker.facing = Math.atan2(kickDir.x, kickDir.z);
    }

    if (this.phase === 'SET_PIECE') {
      this.phase = 'PLAYING';
      this.setPiece = null;
    }

    const power = clamp(Math.hypot(solved.vel.x, solved.vel.z) / 30, 0.35, 1.0);
    if (kind === 'shot') {
      const oppGoalCenter = { x: HALF_LENGTH * attackDir, z: 0 };
      const defenders = side === 'home' ? this.awayPlayers : this.homePlayers;
      const xg = calculateShotXg(start, oppGoalCenter, defenders);
      this.ball.shotOriginDist = dist2(start, oppGoalCenter);
      this.ball.shotCurveAmt = Math.abs(curveOffset);
      this.ball.shotXg = xg;
      this.ball.shotTakerId = kicker.id;
      this.ball.shotWasVolley = isVolley;

      if (this.phase !== 'SHOOTOUT') {
        stats.shots++;
        stats.xg += xg;
        if (Math.abs(target.z) < GOAL_HALF_WIDTH && targetY < GOAL_HEIGHT + 0.05) {
          stats.shotsOnTarget++;
        }
      }
      this.events.push({
        type: 'SHOT',
        side,
        playerId: kicker.id,
        power,
        pos: { ...start },
        xg,
      });
    } else {
      if (this.phase !== 'SHOOTOUT') {
        stats.passesAttempted++;
      }
      this.events.push({
        type: 'KICK',
        side,
        playerId: kicker.id,
        power,
        pos: { ...start },
      });
    }
  }

  /** Advance the headless match simulation by one fixed step (dt = 1/60). */
  step(dt: number): void {
    // Net ripple decays regardless of phase
    if (this.ball.netImpactTimer > 0) {
      this.ball.netImpactTimer = Math.max(0, this.ball.netImpactTimer - dt);
    }

    if (this.phase === 'PRE_MATCH' || this.phase === 'HALFTIME' || this.phase === 'FULLTIME') {
      // Gentle idle animation on live stadium backdrop
      for (const p of this.players) {
        p.animTime += dt * 0.8;
      }
      return;
    }

    if (this.phase === 'SHOOTOUT') {
      this.stepShootout(dt);
      return;
    }

    if (this.phase === 'GOAL_CELEBRATION') {
      this.goalCelebrationTimer -= dt;
      // Keep ball settling in the net
      if (this.ball.ownerId === null) {
        stepBallPhysics(this.ball, dt, false);
      }
      for (const p of this.players) {
        p.animTime += dt;
        if (p.id === this.scorerId) {
          p.animState = 'celebrate';
          // Sprint joyfully toward near touchline corner
          const targetZ = p.pos.z >= 0 ? Math.min(26, p.pos.z + 5) : Math.max(-26, p.pos.z - 5);
          const d = normalize2({ x: p.pos.x - 3 * Math.sign(p.pos.x) - p.pos.x, z: targetZ - p.pos.z });
          p.pos.x = clamp(p.pos.x + d.x * 4.5 * dt, -HALF_LENGTH + 2, HALF_LENGTH - 2);
          p.pos.z = clamp(p.pos.z + d.z * 4.5 * dt, -HALF_WIDTH + 2, HALF_WIDTH - 2);
          p.facing = Math.atan2(d.x, d.z);
        } else {
          p.vel.x *= 0.88;
          p.vel.z *= 0.88;
        }
      }
      if (this.goalCelebrationTimer <= 0) {
        this.goalBanner = null;
        this.scorerId = null;
        const concedingSide: TeamSide = this.kickoffSide;
        this.setupSetPiece('KICKOFF', concedingSide, { x: 0, z: 0 }, true);
        this.phase = 'SET_PIECE';
        this.events.push({ type: 'WHISTLE', text: 'KICK OFF' });
      }
      return;
    }

    if (this.phase === 'SET_PIECE' && this.setPiece) {
      this.stepSetPiece(dt);
      return;
    }

    // --- Active PLAYING phase ---
    this.clock += dt;
    if (this.half === 1 && this.clock >= HALF_DURATION_SEC) {
      this.clock = HALF_DURATION_SEC;
      this.phase = 'HALFTIME';
      this.selectedDefenderHomeId = null;
      this.selectedDefenderAwayId = null;
      this.events.push({ type: 'WHISTLE', text: 'HALF TIME' });
      this.events.push({ type: 'HALFTIME' });
      return;
    }
    if (this.half === 2 && this.clock >= FULL_DURATION_SEC) {
      this.clock = FULL_DURATION_SEC;
      this.phase = 'FULLTIME';
      this.selectedDefenderHomeId = null;
      this.selectedDefenderAwayId = null;
      this.events.push({ type: 'WHISTLE', text: 'FULL TIME' });
      this.events.push({ type: 'FULLTIME' });
      return;
    }

    // Track possession stats
    const owner = this.ball.ownerId ? this.getPlayerById(this.ball.ownerId) : null;
    if (owner) {
      if (owner.side === 'home') this.homeStats.possessionTime += dt;
      else this.awayStats.possessionTime += dt;
    } else {
      if (this.ball.lastTouchSide === 'home') this.homeStats.possessionTime += dt;
      else this.awayStats.possessionTime += dt;
    }

    // Update cooldowns
    if (this.ball.lastKickerImmuneTimer > 0) {
      this.ball.lastKickerImmuneTimer = Math.max(0, this.ball.lastKickerImmuneTimer - dt);
    }
    if (this.ball.setPieceGraceTimer > 0) {
      this.ball.setPieceGraceTimer = Math.max(0, this.ball.setPieceGraceTimer - dt);
    }

    // Periodically recompute team formation targets (10Hz for smoothness & speed)
    this.aiTargetTimer -= dt;
    if (this.aiTargetTimer <= 0) {
      this.aiTargetTimer = 0.09;
      computeTeamTargets(this, 'home', this.config.homeFormation, this.mentality);
      computeTeamTargets(this, 'away', this.config.awayFormation, this.awayMentality);
    }

    // AI ball carrier decisions for computer opponent (disabled in PvP)
    if (!this.awayIsHuman && owner && owner.side === 'away' && owner.kickCooldown <= 0 && owner.stunTimer <= 0) {
      this.aiDecisionTimer -= dt;
      if (this.aiDecisionTimer <= 0) {
        const diff = DIFFICULTY_PARAMS[this.config.difficulty];
        this.aiDecisionTimer = diff.decisionInterval * (0.78 + Math.random() * 0.44);
        const decision = decideAiBallAction(this, owner, this.config.difficulty);
        if (decision.kind === 'dribble') {
          owner.manualOrder = {
            type: 'dribble',
            path: [decision.target],
            expiresAt: this.clock + 1.4,
            cursor: 0,
          };
        } else {
          const kind = decision.kind === 'shot' ? 'shot' : decision.kind === 'loft' ? 'loft' : 'ground';
          this.executeKick(
            owner,
            decision.target,
            decision.curveOffset,
            kind,
            decision.targetY,
            decision.targetPlayerId,
            false,
          );
        }
      }
    }

    // Move all 22 players + animations
    this.stepPlayers(dt);

    // Step ball physics or glue to owner's feet
    if (this.ball.ownerId !== null) {
      const ballOwner = this.getPlayerById(this.ball.ownerId);
      if (ballOwner) {
        const leadDist = ballOwner.role === 'GK' ? 0.52 : 0.62;
        this.ball.pos.x = ballOwner.pos.x + Math.sin(ballOwner.facing) * leadDist;
        this.ball.pos.z = ballOwner.pos.z + Math.cos(ballOwner.facing) * leadDist;
        this.ball.pos.y = BALL_RADIUS;
        this.ball.vel.x = ballOwner.vel.x;
        this.ball.vel.z = ballOwner.vel.z;
        this.ball.vel.y = 0;
        // Rolling ball spin at carrier's feet
        this.ball.spin.z = -ballOwner.vel.x / BALL_RADIUS;
        this.ball.spin.x = ballOwner.vel.z / BALL_RADIUS;
        this.ball.trailType = 'none';
      } else {
        this.ball.ownerId = null;
      }
    } else {
      const ballResult = stepBallPhysics(this.ball, dt, false);
      if (ballResult.postHit) {
        this.events.push({ type: 'POST_HIT', pos: { ...this.ball.pos } });
        this.events.push({ type: 'CROWD_OH' });
        this.ball.isShot = false;
        this.ball.trailType = 'none';
      }
      if (ballResult.scored) {
        this.handleGoalScored(ballResult.scored);
        return;
      }
      this.checkOutOfBounds();
    }

    // Ball capture, GK saves, interceptions & tackles
    this.resolvePlayerBallInteractions();
  }

  private stepSetPiece(dt: number): void {
    const sp = this.setPiece!;
    sp.setupTimer = Math.max(0, sp.setupTimer - dt);

    // Move players crisply toward set-piece positions during setup
    for (const p of this.players) {
      p.animTime += dt;
      const dx = p.targetPos.x - p.pos.x;
      const dz = p.targetPos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.25) {
        const move = Math.min(d, PLAYER_BASE_SPEED * 1.9 * dt);
        p.pos.x += (dx / d) * move;
        p.pos.z += (dz / d) * move;
        p.facing = Math.atan2(dx, dz);
        p.animState = 'run';
      } else {
        p.vel = { x: 0, z: 0 };
        p.animState = 'idle';
      }
    }

    // Ensure taker holds ball visually
    const taker = this.getPlayerById(sp.takerId);
    if (taker) {
      const aimDir = normalize2({ x: -sp.spot.x, z: -sp.spot.z });
      if (sp.type === 'KICKOFF') {
        const atkDir = sp.side === 'home' ? this.attackDirHome : (this.attackDirHome * -1) as 1 | -1;
        taker.facing = atkDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      } else if (aimDir.x !== 0 || aimDir.z !== 0) {
        taker.facing = Math.atan2(aimDir.x, aimDir.z);
      }
    }

    if (sp.setupTimer <= 0) {
      sp.ready = true;
      // AI executes its set piece automatically after brief natural pause (watchdog!)
      if (!this.awayIsHuman && sp.side === 'away') {
        sp.aiWaitTimer -= dt;
        if (sp.aiWaitTimer <= 0 && taker) {
          const decision = decideAiBallAction(this, taker, this.config.difficulty);
          const atkDir = (this.attackDirHome * -1) as 1 | -1;
          const fallbackTarget = {
            x: clamp(sp.spot.x + 12 * atkDir, -HALF_LENGTH + 4, HALF_LENGTH - 4),
            z: clamp(sp.spot.z * 0.5, -HALF_WIDTH + 4, HALF_WIDTH - 4),
          };
          if (decision.kind === 'dribble') {
            this.executeKick(taker, fallbackTarget, 0, sp.type === 'CORNER' ? 'loft' : 'ground', sp.type === 'CORNER' ? 0.6 : BALL_RADIUS);
          } else {
            const kKind = sp.type === 'CORNER' || sp.type === 'GOAL_KICK' ? 'loft' : decision.kind === 'shot' ? 'shot' : decision.kind === 'loft' ? 'loft' : 'ground';
            this.executeKick(taker, decision.target, decision.curveOffset, kKind, kKind === 'loft' ? 0.55 : decision.targetY, decision.targetPlayerId);
          }
        }
      } else if (this.awayIsHuman) {
        // 14s AFK safety watchdog so an idle friend can't freeze a PvP set piece forever
        sp.aiWaitTimer -= dt;
        if (sp.aiWaitTimer <= 0 && taker) {
          const atkDir = this.getAttackDir(sp.side);
          const fallbackTarget = {
            x: clamp(sp.spot.x + 12 * atkDir, -HALF_LENGTH + 4, HALF_LENGTH - 4),
            z: clamp(sp.spot.z * 0.5, -HALF_WIDTH + 4, HALF_WIDTH - 4),
          };
          this.executeKick(
            taker,
            fallbackTarget,
            0,
            sp.type === 'CORNER' || sp.type === 'GOAL_KICK' ? 'loft' : 'ground',
            sp.type === 'CORNER' || sp.type === 'GOAL_KICK' ? 0.55 : BALL_RADIUS,
          );
        }
      }
    }
  }

  private stepShootout(dt: number): void {
    const so = this.shootout!;
    for (const p of this.players) {
      p.animTime += dt;
      if (p.diveTimer > 0) {
        p.diveTimer = Math.max(0, p.diveTimer - dt);
        p.pos.z = clamp(p.pos.z + p.vel.z * dt, -GOAL_HALF_WIDTH - 0.5, GOAL_HALF_WIDTH + 0.5);
        p.animState = 'dive';
      }
    }

    if (so.phase === 'BALL_IN_FLIGHT') {
      so.phaseTimer += dt;
      const res = stepBallPhysics(this.ball, dt, false);
      if (res.postHit) {
        this.events.push({ type: 'POST_HIT', pos: { ...this.ball.pos } });
      }
      // Check GK save in shootout
      const gk = this.getPlayerById(so.keeperId);
      if (
        gk &&
        Math.abs(this.ball.pos.x - gk.pos.x) < 1.15 &&
        Math.abs(this.ball.pos.z - gk.pos.z) < 1.55 &&
        this.ball.pos.y < 2.35 &&
        this.ball.vel.x > 0
      ) {
        this.ball.vel.x = -this.ball.vel.x * 0.45;
        this.ball.vel.z += (this.ball.pos.z - gk.pos.z) * 4;
        this.events.push({ type: 'SAVE', pos: { ...this.ball.pos } });
        this.finishShootoutKick(false, 'SAVED!');
        return;
      }
      if (res.scored) {
        this.events.push({ type: 'GOAL', side: so.turnSide, pos: { ...this.ball.pos } });
        this.finishShootoutKick(true, 'SCORED!');
        return;
      }
      if (this.ball.pos.x > HALF_LENGTH + 0.8 || so.phaseTimer > 2.2) {
        this.events.push({ type: 'CROWD_OH' });
        this.finishShootoutKick(false, this.ball.pos.y > GOAL_HEIGHT ? 'OVER!' : 'WIDE!');
      }
    } else if (so.phase === 'RESULT') {
      so.phaseTimer += dt;
      if (this.ball.ownerId === null) {
        stepBallPhysics(this.ball, dt, false);
      }
      if (so.phaseTimer >= 1.55) {
        if (so.winner) {
          this.phase = 'FULLTIME';
          this.events.push({ type: 'FULLTIME' });
          return;
        }
        if (so.turnSide === 'home') {
          so.turnSide = 'away';
        } else {
          so.turnSide = 'home';
          so.round++;
        }
        this.positionForShootoutTurn();
      }
    }
  }

  private finishShootoutKick(scored: boolean, text: string): void {
    const so = this.shootout!;
    if (so.turnSide === 'home') so.kicksHome.push(scored);
    else so.kicksAway.push(scored);
    so.lastResultText = text;
    so.phase = 'RESULT';
    so.phaseTimer = 0;
    this.events.push({ type: 'SHOOTOUT_RESULT', side: so.turnSide, text });

    // Determine if shootout is mathematically decided
    const hTaken = so.kicksHome.length;
    const aTaken = so.kicksAway.length;
    const hScore = so.kicksHome.filter(Boolean).length;
    const aScore = so.kicksAway.filter(Boolean).length;

    if (hTaken <= 5 && aTaken <= 5) {
      const hRem = 5 - hTaken;
      const aRem = 5 - aTaken;
      if (hScore > aScore + aRem) so.winner = 'home';
      else if (aScore > hScore + hRem) so.winner = 'away';
      else if (hTaken === 5 && aTaken === 5 && hScore !== aScore) {
        so.winner = hScore > aScore ? 'home' : 'away';
      }
    } else if (hTaken === aTaken && hScore !== aScore) {
      so.winner = hScore > aScore ? 'home' : 'away';
    }
  }

  private stepPlayers(dt: number): void {
    const diff = DIFFICULTY_PARAMS[this.config.difficulty];
    const ownerId = this.ball.ownerId;
    const ownerObj = ownerId ? this.getPlayerById(ownerId) : null;

    for (const p of this.players) {
      p.kickCooldown = Math.max(0, p.kickCooldown - dt);
      p.stunTimer = Math.max(0, p.stunTimer - dt);
      p.diveCooldown = Math.max(0, p.diveCooldown - dt);

      if (p.diveTimer > 0) {
        p.diveTimer = Math.max(0, p.diveTimer - dt);
        p.pos.z = clamp(p.pos.z + p.vel.z * dt, -HALF_WIDTH + 1, HALF_WIDTH - 1);
        p.animState = 'dive';
        p.animTime += dt;
        continue;
      }

      if (p.slideTimer > 0) {
        p.slideTimer = Math.max(0, p.slideTimer - dt);
        const drag = Math.exp(-2.8 * dt);
        p.vel.x *= drag;
        p.vel.z *= drag;
        p.pos.x = clamp(p.pos.x + p.vel.x * dt, -HALF_LENGTH + 0.8, HALF_LENGTH - 0.8);
        p.pos.z = clamp(p.pos.z + p.vel.z * dt, -HALF_WIDTH + 0.8, HALF_WIDTH - 0.8);
        p.animState = 'slide';
        p.animTime += dt;
        continue;
      }

      if (p.stunTimer > 0) {
        p.vel.x *= 0.85;
        p.vel.z *= 0.85;
        p.animState = 'idle';
        p.animTime += dt;
        continue;
      }

      // Compute desired velocity toward targetPos (no AI sprint handicap in PvP)
      const diffScale = !this.awayIsHuman && p.side === 'away' ? diff.sprintScale : 1.0;
      const paceScale = (0.76 + (p.stats.pace / 100) * 0.34) * diffScale;
      const hasBall = ownerId === p.id;
      const carryScale = hasBall ? 0.84 + (p.stats.dribbling / 100) * 0.1 : 1.0;
      const staminaScale = 0.86 + p.stamina * 0.14;
      const teamMentality = p.side === 'home' ? this.mentality : this.awayMentality;
      const isDefending = ownerObj !== null ? ownerObj.side !== p.side : this.ball.lastTouchSide !== p.side;
      const isHumanSide = p.side === 'home' || this.awayIsHuman;
      const selectedDefId = p.side === 'home' ? this.selectedDefenderHomeId : this.selectedDefenderAwayId;
      const isManualDef = isHumanSide && isDefending && p.role !== 'GK' && p.id === selectedDefId;
      const isWasdControlled = isHumanSide && (hasBall || isManualDef);
      const pressBurst =
        p.manualOrder?.type === 'press' ||
        (isDefending && teamMentality === 'high-press' && dist2(p.pos, this.ball.pos) < 16);
      const maxSpeed = PLAYER_BASE_SPEED * paceScale * carryScale * staminaScale * (pressBurst ? 1.07 : 1.0);

      let desVx = 0;
      let desVz = 0;
      let accelRate = 13.5;
      let turnRate = 11;

      if (isWasdControlled) {
        accelRate = 22.0;
        turnRate = 16;
        const moveIn = p.side === 'home' ? this.moveInputHome : this.moveInputAway;
        const moveMag = Math.hypot(moveIn.x, moveIn.z);
        if (moveMag > 0.05) {
          const nx = moveIn.x / moveMag;
          const nz = moveIn.z / moveMag;
          desVx = nx * maxSpeed;
          desVz = nz * maxSpeed;
          p.manualOrder = null;
          p.targetPos = {
            x: clamp(p.pos.x + nx * 3, -HALF_LENGTH + 0.7, HALF_LENGTH - 0.7),
            z: clamp(p.pos.z + nz * 3, -HALF_WIDTH + 0.7, HALF_WIDTH - 0.7),
          };
        } else {
          desVx = 0;
          desVz = 0;
          p.targetPos = { x: p.pos.x, z: p.pos.z };
        }
      } else {
        const dx = p.targetPos.x - p.pos.x;
        const dz = p.targetPos.z - p.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.22) {
          const speedFactor = clamp(d / 2.2, 0.32, 1.0);
          desVx = (dx / d) * maxSpeed * speedFactor;
          desVz = (dz / d) * maxSpeed * speedFactor;
        }
      }

      const accel = accelRate * dt;
      p.vel.x += clamp(desVx - p.vel.x, -accel, accel);
      p.vel.z += clamp(desVz - p.vel.z, -accel, accel);

      p.pos.x = clamp(p.pos.x + p.vel.x * dt, -HALF_LENGTH + 0.7, HALF_LENGTH - 0.7);
      p.pos.z = clamp(p.pos.z + p.vel.z * dt, -HALF_WIDTH + 0.7, HALF_WIDTH - 0.7);

      const speed = Math.hypot(p.vel.x, p.vel.z);
      if (speed > 0.35) {
        const targetFacing = Math.atan2(p.vel.x, p.vel.z);
        let delta = targetFacing - p.facing;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        p.facing += delta * Math.min(1, dt * turnRate);
        p.stamina = Math.max(0.32, p.stamina - 0.004 * dt * (speed / maxSpeed));
      } else {
        p.stamina = Math.min(1.0, p.stamina + 0.015 * dt);
        // Face ball when stationary
        const bAng = Math.atan2(this.ball.pos.x - p.pos.x, this.ball.pos.z - p.pos.z);
        let delta = bAng - p.facing;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        p.facing += delta * Math.min(1, dt * 6);
      }

      p.animTime += dt;
      if (p.animState === 'kick' && p.animTime > 0.28) {
        p.animState = speed > 0.45 ? 'run' : 'idle';
      } else if (p.animState !== 'kick') {
        p.animState = speed > 0.45 ? 'run' : 'idle';
      }
    }

    // Gentle player-to-player separation so teammates never clip inside each other
    const sepMin = PLAYER_RADIUS * 2.15;
    for (let i = 0; i < this.players.length; i++) {
      for (let j = i + 1; j < this.players.length; j++) {
        const a = this.players[i];
        const b = this.players[j];
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 1e-4 && d < sepMin) {
          const push = (sepMin - d) * 0.45;
          const nx = dx / d;
          const nz = dz / d;
          a.pos.x -= nx * push;
          a.pos.z -= nz * push;
          b.pos.x += nx * push;
          b.pos.z += nz * push;
        }
      }
    }
  }

  private resolvePlayerBallInteractions(): void {
    const owner = this.ball.ownerId ? this.getPlayerById(this.ball.ownerId) : null;

    // 1. Loose or airborne ball capture & goalkeeper saves
    if (!owner) {
      let bestCapturer: PlayerState | null = null;
      let bestDist = Infinity;
      const b2: Vec2 = { x: this.ball.pos.x, z: this.ball.pos.z };

      for (const p of this.players) {
        if (p.stunTimer > 0 || p.kickCooldown > 0) continue;
        if (p.id === this.ball.lastKickerId && this.ball.lastKickerImmuneTimer > 0) continue;

        const isGk = p.role === 'GK';
        const defMentality = p.side === 'home' ? this.mentality : this.awayMentality;
        const selectedDefId = p.side === 'home' ? this.selectedDefenderHomeId : this.selectedDefenderAwayId;
        const isManualDefIntercept =
          !isGk &&
          this.ball.passInProgress &&
          p.side !== this.ball.lastKickerSide &&
          p.id === selectedDefId;
        const isCoverIntercept =
          !isGk &&
          this.ball.passInProgress &&
          p.side !== this.ball.lastKickerSide &&
          (defMentality === 'low-block' || p.manualOrder?.type === 'mark');
        const reach = isGk
          ? (p.diveTimer > 0 ? 1.75 : GK_CONTROL_RADIUS)
          : p.slideTimer > 0
            ? SLIDE_TACKLE_RADIUS
            : CONTROL_RADIUS + (isCoverIntercept ? 0.24 : isManualDefIntercept ? 0.18 : 0);
        const maxY = isGk ? (p.diveTimer > 0 ? 2.35 : 2.05) : 1.45;

        if (this.ball.pos.y > maxY) continue;

        const d = dist2(p.pos, b2);
        if (d < reach && d < bestDist) {
          bestDist = d;
          bestCapturer = p;
        }
      }

      if (bestCapturer) {
        // Check authentic offside whistle before completing pass!
        if (
          this.config.offsideEnabled &&
          this.ball.passInProgress &&
          this.ball.lastKickerSide === bestCapturer.side &&
          this.ball.passStartedInOffside.has(bestCapturer.id)
        ) {
          this.events.push({ type: 'OFFSIDE', side: bestCapturer.side, pos: { ...this.ball.pos } });
          this.events.push({ type: 'WHISTLE', text: 'OFFSIDE' });
          const oppSide: TeamSide = bestCapturer.side === 'home' ? 'away' : 'home';
          this.setupSetPiece('FREE_KICK', oppSide, {
            x: clamp(bestCapturer.pos.x, -HALF_LENGTH + 4, HALF_LENGTH - 4),
            z: clamp(bestCapturer.pos.z, -HALF_WIDTH + 4, HALF_WIDTH - 4),
          }, true);
          this.phase = 'SET_PIECE';
          this.queuedAction = null;
          return;
        }

        const wasShot = this.ball.isShot;
        const wasPass = this.ball.passInProgress;
        const fromSide = this.ball.lastKickerSide;

        // If keeper catches/parries an opponent shot
        if (wasShot && bestCapturer.role === 'GK' && bestCapturer.side !== fromSide) {
          const gkStats = bestCapturer.side === 'home' ? this.homeStats : this.awayStats;
          gkStats.saves++;
          this.events.push({ type: 'SAVE', side: bestCapturer.side, pos: { ...this.ball.pos } });
          this.events.push({ type: 'CROWD_OH' });

          const ballSpeed = Math.hypot(this.ball.vel.x, this.ball.vel.z);
          if (ballSpeed > 24 && Math.random() < 0.42) {
            // Dramatic parry deflection!
            const atkDir = bestCapturer.side === 'home' ? this.attackDirHome : (this.attackDirHome * -1) as 1 | -1;
            this.ball.vel.x = atkDir * 8.5;
            this.ball.vel.z = (bestCapturer.pos.z >= 0 ? 1 : -1) * (6.5 + Math.random() * 5);
            this.ball.vel.y = 3.2;
            this.ball.magnusTimer = 0;
            this.ball.isShot = false;
            this.ball.lastTouchSide = bestCapturer.side;
            this.ball.lastKickerId = bestCapturer.id;
            this.ball.lastKickerImmuneTimer = 0.42;
            bestCapturer.kickCooldown = 0.45;
            return;
          }
        } else if (wasPass && bestCapturer.side === fromSide) {
          const s = fromSide === 'home' ? this.homeStats : this.awayStats;
          s.passesCompleted++;
        } else if (wasPass && bestCapturer.side !== fromSide) {
          const s = bestCapturer.side === 'home' ? this.homeStats : this.awayStats;
          s.interceptions++;
          this.events.push({ type: 'INTERCEPTION', side: bestCapturer.side });
        }

        // Capture ball!
        this.ball.ownerId = bestCapturer.id;
        if (bestCapturer.side === 'home') this.selectedDefenderHomeId = null;
        else this.selectedDefenderAwayId = null;
        this.ball.isShot = false;
        this.ball.passInProgress = false;
        this.ball.intendedReceiverId = null;
        this.ball.magnusTimer = 0;
        this.ball.lastTouchSide = bestCapturer.side;
        this.ball.trailType = 'none';
        bestCapturer.manualOrder = null;

        // If player queued a one-touch volley / pass for this receiver, fire it immediately!
        const activeQueue = bestCapturer.side === 'home' ? this.queuedAction : this.queuedActionAway;
        if (
          activeQueue &&
          activeQueue.receiverId === bestCapturer.id &&
          this.clock <= activeQueue.expiresAt
        ) {
          const q = activeQueue.preview;
          if (bestCapturer.side === 'home') this.queuedAction = null;
          else this.queuedActionAway = null;
          const kind = q.kickKind ?? (q.type === 'SHOT' ? 'shot' : q.type === 'LOFT' ? 'loft' : 'ground');
          this.executeKick(
            bestCapturer,
            q.type === 'SHOT' && q.goalTarget ? { x: q.goalTarget.x, z: q.goalTarget.z } : q.end,
            q.curveOffset,
            kind,
            q.targetY ?? (kind === 'loft' ? 0.5 : BALL_RADIUS),
            q.targetPlayerId,
            true,
          );
          return;
        }

        // Fresh AI possession schedules brisk decision
        if (!this.awayIsHuman && bestCapturer.side === 'away') {
          this.aiDecisionTimer = 0.22 + Math.random() * 0.25;
        }
      }
      return;
    }

    // 2. Standing & Slide Tackles against an opponent ball carrier
    if (owner.kickCooldown > 0 || owner.role === 'GK') return;
    for (const def of this.players) {
      if (def.side === owner.side || def.stunTimer > 0 || def.kickCooldown > 0) continue;
      const isSlide = def.slideTimer > 0;
      const reach = isSlide ? SLIDE_TACKLE_RADIUS : TACKLE_RADIUS;
      const d = dist2(def.pos, owner.pos);
      if (d < reach) {
        // Resolve fair tackle contest using defending vs dribbling stats
        const defMentality = def.side === 'home' ? this.mentality : this.awayMentality;
        const selectedDefId = def.side === 'home' ? this.selectedDefenderHomeId : this.selectedDefenderAwayId;
        const isManualDef = def.id === selectedDefId;
        const isPressing = def.manualOrder?.type === 'press' || defMentality === 'high-press';
        const defBonus = def.stats.defending + (isSlide ? 14 : 0) + (isPressing || isManualDef ? 10 : 0);
        const atkBonus = owner.stats.dribbling + 6;
        const winChance = clamp(0.45 + (defBonus - atkBonus) * 0.015, 0.28, 0.85);
        const tackleMult = isManualDef ? 0.6 : isPressing ? 0.55 : 0.28;
        if (isSlide || Math.random() < winChance * tackleMult || def.manualOrder?.type === 'press') {
          const defStats = def.side === 'home' ? this.homeStats : this.awayStats;
          defStats.tackles++;
          owner.stunTimer = STUN_AFTER_TACKLE;
          owner.kickCooldown = 0.55;
          owner.manualOrder = null;
          def.manualOrder = null;
          this.ball.ownerId = def.id;
          if (def.side === 'home') this.selectedDefenderHomeId = null;
          else this.selectedDefenderAwayId = null;
          this.ball.lastTouchSide = def.side;
          this.ball.passInProgress = false;
          this.ball.isShot = false;
          this.events.push({ type: 'TACKLE', side: def.side, pos: { ...this.ball.pos } });
          if (def.side === 'away') {
            this.aiDecisionTimer = 0.28;
          }
          break;
        }
      }
    }
  }

  private checkOutOfBounds(): void {
    if (this.ball.setPieceGraceTimer > 0) return;

    const { x, z } = this.ball.pos;
    // Sideline -> Throw-In
    if (Math.abs(z) > HALF_WIDTH + 0.45) {
      const sideIn: TeamSide = this.ball.lastTouchSide === 'home' ? 'away' : 'home';
      const spot: Vec2 = {
        x: clamp(x, -HALF_LENGTH + 3, HALF_LENGTH - 3),
        z: Math.sign(z) * (HALF_WIDTH - 0.65),
      };
      this.setupSetPiece('THROW_IN', sideIn, spot, true);
      this.phase = 'SET_PIECE';
      this.events.push({ type: 'SET_PIECE', setPiece: 'THROW_IN', side: sideIn, text: 'THROW-IN' });
      return;
    }

    // Byline (outside goal mouth) -> Corner Kick or Goal Kick
    if (Math.abs(x) > HALF_LENGTH + 0.65) {
      const outSide = Math.sign(x); // +1 = +X goal line, -1 = -X goal line
      const homeAttacksThisEnd = outSide === this.attackDirHome;
      const defendingSide: TeamSide = homeAttacksThisEnd ? 'away' : 'home';
      const attackingSide: TeamSide = homeAttacksThisEnd ? 'home' : 'away';

      if (this.ball.lastTouchSide === defendingSide) {
        // Corner kick for attacking team!
        const spot: Vec2 = {
          x: outSide * (HALF_LENGTH - 0.85),
          z: (z >= 0 ? 1 : -1) * (HALF_WIDTH - 0.85),
        };
        this.setupSetPiece('CORNER', attackingSide, spot, true);
        this.phase = 'SET_PIECE';
        this.events.push({ type: 'SET_PIECE', setPiece: 'CORNER', side: attackingSide, text: 'CORNER KICK' });
      } else {
        // Goal kick for defending team!
        const spot: Vec2 = {
          x: outSide * (HALF_LENGTH - 5.5),
          z: z >= 0 ? 3.5 : -3.5,
        };
        this.setupSetPiece('GOAL_KICK', defendingSide, spot, true);
        this.phase = 'SET_PIECE';
        this.events.push({ type: 'SET_PIECE', setPiece: 'GOAL_KICK', side: defendingSide, text: 'GOAL KICK' });
      }
    }
  }

  private handleGoalScored(scoringSide: TeamSide): void {
    const isHome = scoringSide === 'home';
    if (isHome) {
      this.homeScore++;
      this.homeStats.goals++;
    } else {
      this.awayScore++;
      this.awayStats.goals++;
    }
    this.kickoffSide = isHome ? 'away' : 'home';
    const scorer = this.getPlayerById(this.ball.shotTakerId ?? this.ball.lastKickerId);
    this.scorerId = scorer?.id ?? null;

    const club = isHome ? this.homeClub : this.awayClub;
    const min = Math.floor(this.clock / 60);
    const sec = Math.floor(this.clock % 60);
    const minuteText = `${min}:${sec.toString().padStart(2, '0')}`;

    let flairTag = 'GOAL!';
    if (this.ball.shotWasVolley) flairTag = 'VOLLEY FINISH!';
    else if (this.ball.shotCurveAmt > 2.2) flairTag = `${Math.round(this.ball.shotOriginDist)}m CURLER!`;
    else if (this.ball.shotOriginDist > 22) flairTag = `${Math.round(this.ball.shotOriginDist)}m SCREAMER!`;
    else if (this.ball.pos.y > 1.75) flairTag = 'TOP BINS!';

    this.goalBanner = {
      side: scoringSide,
      scorerName: scorer?.name ?? club.name,
      scorerNumber: scorer?.number ?? 9,
      clubCode: club.shortCode,
      clubColor: isHome ? club.kits.primary : this.awayActiveKit.primary,
      minuteText,
      flairTag,
    };

    this.phase = 'GOAL_CELEBRATION';
    this.goalCelebrationTimer = 2.6;
    this.queuedAction = null;
    this.selectedDefenderHomeId = null;
    this.selectedDefenderAwayId = null;
    this.ball.isShot = false;
    this.ball.passInProgress = false;
    this.ball.trailType = 'none';

    this.events.push({
      type: 'GOAL',
      side: scoringSide,
      playerId: scorer?.id,
      playerName: this.goalBanner.scorerName,
      playerNumber: this.goalBanner.scorerNumber,
      pos: { ...this.ball.pos },
      tag: flairTag,
    });
  }

  private setupSetPiece(
    type: SetPieceType,
    side: TeamSide,
    spot: Vec2,
    snapImmediately: boolean,
  ): void {
    this.ball = createFreshBall();
    this.ball.pos = { x: spot.x, y: BALL_RADIUS, z: spot.z };
    this.ball.lastTouchSide = side;
    this.ball.setPieceGraceTimer = 0.4;
    this.queuedAction = null;
    this.queuedActionAway = null;
    this.selectedDefenderHomeId = null;
    this.selectedDefenderAwayId = null;

    // Select appropriate taker
    const own = side === 'home' ? this.homePlayers : this.awayPlayers;
    let taker: PlayerState;
    if (type === 'GOAL_KICK') {
      taker = own[0]; // GK
    } else if (type === 'KICKOFF') {
      taker = own[8]; // ST
    } else if (type === 'CORNER') {
      taker = own[6] ?? own[9]; // winger/CAM
    } else {
      taker = own
        .filter((p) => p.role !== 'GK')
        .sort((a, b) => dist2(a.pos, spot) - dist2(b.pos, spot))[0] ?? own[8];
    }

    this.ball.ownerId = taker.id;

    // Position all 22 players nicely for the set piece
    for (const s of ['home', 'away'] as TeamSide[]) {
      const fId = s === 'home' ? this.config.homeFormation : this.config.awayFormation;
      const atkDir: 1 | -1 = s === 'home' ? this.attackDirHome : (this.attackDirHome * -1) as 1 | -1;
      const shape = FORMATIONS[fId];
      const teamPlayers = s === 'home' ? this.homePlayers : this.awayPlayers;

      for (const p of teamPlayers) {
        p.manualOrder = null;
        p.vel = { x: 0, z: 0 };
        p.stunTimer = 0;
        p.kickCooldown = 0;
        p.diveTimer = 0;
        p.slideTimer = 0;

        let target: Vec2;
        if (type === 'KICKOFF') {
          target = normToWorld(
            shape.kickoff[p.slotIndex].fx,
            shape.kickoff[p.slotIndex].fz,
            atkDir,
            HALF_LENGTH,
            HALF_WIDTH,
          );
          if (p.id === taker.id) {
            target = { x: -0.6 * atkDir, z: 0 };
          } else if (s !== side && Math.hypot(target.x, target.z) < 9.8) {
            target.x = -10.5 * atkDir;
          }
        } else if (type === 'CORNER' && s === side) {
          target = normToWorld(
            shape.attacking[p.slotIndex].fx,
            shape.attacking[p.slotIndex].fz,
            atkDir,
            HALF_LENGTH,
            HALF_WIDTH,
          );
          if (p.role === 'ST' || p.role === 'CB' || p.role === 'CAM') {
            // Pack box for juicy corner cross!
            target = {
              x: Math.sign(spot.x) * (HALF_LENGTH - 7.5 - Math.random() * 5.0),
              z: (p.slotIndex - 5) * 1.9,
            };
          }
        } else if (type === 'CORNER' && s !== side) {
          target = normToWorld(
            shape.defending[p.slotIndex].fx,
            shape.defending[p.slotIndex].fz,
            atkDir,
            HALF_LENGTH,
            HALF_WIDTH,
          );
          if (p.role === 'CB' || p.role === 'CDM' || p.role === 'ST') {
            target = {
              x: Math.sign(spot.x) * (HALF_LENGTH - 6.0 - (p.slotIndex % 3) * 3.0),
              z: (p.slotIndex - 5) * 1.8,
            };
          }
        } else {
          target = normToWorld(
            (s === side ? shape.attacking : shape.defending)[p.slotIndex].fx,
            (s === side ? shape.attacking : shape.defending)[p.slotIndex].fz,
            atkDir,
            HALF_LENGTH,
            HALF_WIDTH,
          );
          // Push defending team at least 9.5m away from free kicks / throw-ins
          if (s !== side && dist2(target, spot) < 10.0) {
            const away = normalize2({ x: target.x - spot.x, z: target.z - spot.z });
            target = {
              x: clamp(spot.x + (away.x || -atkDir) * 10.5, -HALF_LENGTH + 2, HALF_LENGTH - 2),
              z: clamp(spot.z + away.z * 10.5, -HALF_WIDTH + 2, HALF_WIDTH - 2),
            };
          }
        }

        if (p.id === taker.id) {
          target = {
            x: clamp(spot.x - 0.55 * atkDir, -HALF_LENGTH + 0.8, HALF_LENGTH - 0.8),
            z: clamp(spot.z, -HALF_WIDTH + 0.8, HALF_WIDTH - 0.8),
          };
        }

        p.targetPos = {
          x: clamp(target.x, -HALF_LENGTH + 1.1, HALF_LENGTH - 1.1),
          z: clamp(target.z, -HALF_WIDTH + 1.1, HALF_WIDTH - 1.1),
        };
        if (snapImmediately || type === 'KICKOFF') {
          p.pos = { ...p.targetPos };
          p.facing = atkDir > 0 ? Math.PI / 2 : -Math.PI / 2;
        }
      }
    }

    this.setPiece = {
      type,
      side,
      spot: { ...spot },
      takerId: taker.id,
      setupTimer: snapImmediately ? 0.35 : 0.65,
      aiWaitTimer: this.awayIsHuman ? 14.0 : 1.05,
      ready: false,
    };
  }

  getHudSnapshot(
    localSide: TeamSide = 'home',
    netRole: NetRole = 'offline',
    pingMs: number | null = null,
  ): HudSnapshot {
    const owner = this.ball.ownerId ? this.getPlayerById(this.ball.ownerId) : null;
    const intended =
      owner === null && this.ball.passInProgress
        ? this.getPlayerById(this.ball.intendedReceiverId)
        : null;
    const playerHasBall =
      owner?.side === localSide || (this.phase === 'SET_PIECE' && this.setPiece?.side === localSide);
    const playerReceiving = intended?.side === localSide;

    let setPiecePill: string | null = null;
    if (this.phase === 'SET_PIECE' && this.setPiece) {
      const labelMap: Record<SetPieceType, string> = {
        KICKOFF: 'KICK-OFF',
        THROW_IN: 'THROW-IN',
        GOAL_KICK: 'GOAL KICK',
        CORNER: 'CORNER KICK',
        FREE_KICK: 'FREE KICK',
      };
      const teamCode = this.setPiece.side === 'home' ? this.homeClub.shortCode : this.awayClub.shortCode;
      setPiecePill = `${labelMap[this.setPiece.type]} · ${teamCode}`;
    }

    const selectedDefId = localSide === 'home' ? this.selectedDefenderHomeId : this.selectedDefenderAwayId;
    const selectedDef =
      this.phase === 'PLAYING' && !playerHasBall && selectedDefId
        ? this.getPlayerById(selectedDefId)
        : null;

    return {
      phase: this.phase,
      half: this.half,
      matchClock: this.clock,
      homeScore: this.homeScore,
      awayScore: this.awayScore,
      homeClub: this.homeClub,
      awayClub: this.awayClub,
      awayActiveKit: this.awayActiveKit,
      attackDirHome: this.attackDirHome,
      playerHasBall,
      playerReceiving,
      possessionSide: owner?.side ?? this.ball.lastTouchSide,
      setPiece: this.setPiece ? { ...this.setPiece } : null,
      goalBanner: this.goalBanner ? { ...this.goalBanner } : null,
      setPiecePill,
      slowMoFactor: this.currentSlowMoFactor,
      homeStats: { ...this.homeStats },
      awayStats: { ...this.awayStats },
      shootout: this.shootout ? { ...this.shootout } : null,
      mentality: localSide === 'home' ? this.mentality : this.awayMentality,
      homeFormation: this.config.homeFormation,
      localSide,
      attackDirLocal: this.getAttackDir(localSide),
      localFormation: localSide === 'home' ? this.config.homeFormation : this.config.awayFormation,
      awayIsHuman: this.awayIsHuman,
      netRole,
      pingMs,
      selectedDefenderNumber: selectedDef?.number ?? null,
    };
  }
}
