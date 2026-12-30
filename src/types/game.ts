export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type TeamSide = 'home' | 'away';

export type Role =
  | 'GK'
  | 'LB'
  | 'CB'
  | 'RB'
  | 'LWB'
  | 'RWB'
  | 'CDM'
  | 'CM'
  | 'CAM'
  | 'LM'
  | 'RM'
  | 'LW'
  | 'RW'
  | 'ST';

export type FormationId = '4-3-3' | '4-4-2' | '3-5-2' | '4-2-3-1';

export type Difficulty = 'club' | 'pro' | 'world-class';

export type SlowMoMode = 'smooth' | 'freeze' | 'fast';

export type PvpTempo = 'tactical' | 'live';

export type NetRole = 'offline' | 'host' | 'guest';

export type NetConnStatus =
  | 'idle'
  | 'connecting'
  | 'waiting'
  | 'connected'
  | 'disconnected'
  | 'error';

export type Mentality = 'high-press' | 'balanced' | 'low-block';

export type CameraMode = 'broadcast' | 'score' | 'tactical';

export type GfxQuality = 'low' | 'med' | 'high';

export type DrawToolMode = 'straight' | 'curve' | 'loft';

export interface InputModifiers {
  ctrl: boolean;  // Curved pass/shot (attack) or Press (defence)
  shift: boolean; // Lobbed pass / Air shot (attack) or Cover (defence)
}

export type MatchPhase =
  | 'PRE_MATCH'
  | 'KICKOFF'
  | 'PLAYING'
  | 'GOAL_CELEBRATION'
  | 'SET_PIECE'
  | 'HALFTIME'
  | 'FULLTIME'
  | 'SHOOTOUT';

export type SetPieceType =
  | 'KICKOFF'
  | 'THROW_IN'
  | 'GOAL_KICK'
  | 'CORNER'
  | 'FREE_KICK';

export type KitPattern = 'stripes' | 'hoops' | 'sash' | 'solid' | 'halves';

export interface PlayerStats {
  pace: number;      // 50-99
  passing: number;   // 50-99
  shooting: number;  // 50-99
  dribbling: number; // 50-99
  defending: number; // 50-99
  reflexes: number;  // 50-99 (used heavily by GK)
}

export interface ClubRosterPlayer {
  number: number;
  name: string;
  role: Role;
  skinTone: string;
  hairColor: string;
  stats: PlayerStats;
}

export interface KitColors {
  primary: string;
  secondary: string;
  shorts: string;
  socks: string;
  gkPrimary: string;
  gkSecondary: string;
  numberColor: string;
  pattern: KitPattern;
}

export interface ClubData {
  id: string;
  name: string;
  shortCode: string;
  city: string;
  kits: KitColors;
  awayKit: KitColors;
  roster: ClubRosterPlayer[];
}

export type PlayerAnimState =
  | 'idle'
  | 'run'
  | 'kick'
  | 'slide'
  | 'dive'
  | 'celebrate';

export type ManualOrderType = 'run' | 'dribble' | 'press' | 'mark' | 'slide';

export interface ManualOrder {
  type: ManualOrderType;
  path: Vec2[];
  targetPlayerId?: string;
  expiresAt: number;
  cursor: number;
}

export interface PlayerState {
  id: string;
  side: TeamSide;
  slotIndex: number; // 0 = GK, 1..10 = outfield
  number: number;
  name: string;
  role: Role;
  pos: Vec2;
  vel: Vec2;
  facing: number;
  stamina: number; // 0..1
  stats: PlayerStats;
  skinTone: string;
  hairColor: string;
  animState: PlayerAnimState;
  animTime: number;
  kickCooldown: number;
  stunTimer: number;
  diveDir: Vec3;
  diveTimer: number;
  diveCooldown: number;
  slideTimer: number;
  slideDir: Vec2;
  manualOrder: ManualOrder | null;
  targetPos: Vec2;
}

export interface BallState {
  pos: Vec3;
  vel: Vec3;
  magnusAcc: Vec2;
  magnusTimer: number;
  spin: Vec3;
  ownerId: string | null;
  lastTouchSide: TeamSide;
  lastKickerId: string | null;
  lastKickerSide: TeamSide;
  lastKickerImmuneTimer: number;
  intendedReceiverId: string | null;
  passStartedInOffside: Set<string>;
  passOriginX: number;
  passInProgress: boolean;
  isShot: boolean;
  shotOriginDist: number;
  shotCurveAmt: number;
  shotXg: number;
  shotTakerId: string | null;
  shotWasVolley: boolean;
  lastGrounded: boolean;
  netImpactPoint: Vec3 | null;
  netImpactSide: TeamSide | null;
  netImpactTimer: number;
  setPieceGraceTimer: number;
  trailType: 'none' | 'pass' | 'loft' | 'shot';
}

export type DrawnActionType =
  | 'PASS'
  | 'THROUGH_BALL'
  | 'LOFT'
  | 'SHOT'
  | 'DRIBBLE'
  | 'OFF_BALL_RUN'
  | 'DEFEND_PRESS'
  | 'DEFEND_MARK'
  | 'DEFEND_SLIDE'
  | 'DEFEND_SELECT'
  | 'SHOOTOUT_SHOT'
  | 'SHOOTOUT_DIVE';

export interface DrawPreview {
  type: DrawnActionType;
  start: Vec2;
  end: Vec2;
  curveOffset: number;
  rawPath: Vec2[];
  sampledArc: Vec3[];
  flightTime: number;
  targetPlayerId?: string;
  targetPlayerNumber?: number;
  interceptPoint?: Vec2;
  goalTarget?: Vec3;
  isOverBar?: boolean;
  isOffsideWarning?: boolean;
  isOneTouch?: boolean;
  actorId: string;
  label: string;
  subLabel?: string;
  kickKind?: 'ground' | 'loft' | 'shot';
  targetY?: number;
}

export interface QueuedAction {
  preview: DrawPreview;
  receiverId: string;
  expiresAt: number;
}

export interface MatchStats {
  goals: number;
  shots: number;
  shotsOnTarget: number;
  passesAttempted: number;
  passesCompleted: number;
  possessionTime: number;
  tackles: number;
  interceptions: number;
  saves: number;
  xg: number;
}

export type MatchEventType =
  | 'KICK'
  | 'SHOT'
  | 'GOAL'
  | 'POST_HIT'
  | 'SAVE'
  | 'TACKLE'
  | 'INTERCEPTION'
  | 'WHISTLE'
  | 'CROWD_OH'
  | 'OFFSIDE'
  | 'SET_PIECE'
  | 'HALFTIME'
  | 'FULLTIME'
  | 'SLOMO_ENTER'
  | 'SHOOTOUT_RESULT';

export interface MatchEvent {
  type: MatchEventType;
  side?: TeamSide;
  playerId?: string;
  playerName?: string;
  playerNumber?: number;
  power?: number;
  pos?: Vec3;
  tag?: string;
  setPiece?: SetPieceType;
  text?: string;
  xg?: number;
}

export interface SetPieceState {
  type: SetPieceType;
  side: TeamSide;
  spot: Vec2;
  takerId: string | null;
  setupTimer: number;
  aiWaitTimer: number;
  ready: boolean;
}

export interface ShootoutAttempt {
  side: TeamSide;
  scored: boolean;
}

export interface ShootoutState {
  active: boolean;
  turnSide: TeamSide; // who is kicking this turn
  round: number;      // 1-indexed
  kicksHome: boolean[];
  kicksAway: boolean[];
  phase: 'AIM' | 'BALL_IN_FLIGHT' | 'RESULT';
  phaseTimer: number;
  playerDiveChosen: Vec2 | null;
  aiShotPlanned: { target: Vec3; curve: number } | null;
  takerId: string;
  keeperId: string;
  winner: TeamSide | null;
  lastResultText: string;
  // Simultaneous lock-in state for online PvP shootouts
  kickerLocked?: boolean;
  keeperLocked?: boolean;
  lockedShot?: { target: Vec3; curve: number } | null;
  lockedDive?: { z: number; y: number } | null;
}

export interface MatchConfig {
  homeClubId: string;
  awayClubId: string;
  homeFormation: FormationId;
  awayFormation: FormationId;
  difficulty: Difficulty;
  slowMoMode: SlowMoMode;
  offsideEnabled: boolean;
  awayIsHuman?: boolean;
  pvpTempo?: PvpTempo;
}

export interface GoalBannerInfo {
  side: TeamSide;
  scorerName: string;
  scorerNumber: number;
  clubCode: string;
  clubColor: string;
  minuteText: string;
  flairTag: string;
}

export interface HudSnapshot {
  phase: MatchPhase;
  half: 1 | 2;
  matchClock: number; // 0..300 seconds
  homeScore: number;
  awayScore: number;
  homeClub: ClubData;
  awayClub: ClubData;
  awayActiveKit: KitColors;
  attackDirHome: 1 | -1;
  playerHasBall: boolean;
  playerReceiving: boolean;
  possessionSide: TeamSide;
  setPiece: SetPieceState | null;
  goalBanner: GoalBannerInfo | null;
  setPiecePill: string | null;
  slowMoFactor: number;
  homeStats: MatchStats;
  awayStats: MatchStats;
  shootout: ShootoutState | null;
  mentality: Mentality;
  homeFormation: FormationId;
  localSide: TeamSide;
  attackDirLocal: 1 | -1;
  localFormation: FormationId;
  awayIsHuman: boolean;
  netRole: NetRole;
  pingMs: number | null;
  selectedDefenderNumber: number | null;
}

export interface LobbyState {
  role: NetRole;
  status: NetConnStatus;
  roomCode: string;
  statusText: string;
  pingMs: number | null;
  homeClubId: string;
  awayClubId: string;
  homeFormation: FormationId;
  awayFormation: FormationId;
  pvpTempo: PvpTempo;
  offsideEnabled: boolean;
}

export interface MatchConfigPrefs {
  homeClubId: string;
  awayClubId: string;
  homeFormation: FormationId;
  difficulty: Difficulty;
  slowMoMode: SlowMoMode;
  offsideEnabled: boolean;
  cameraMode: CameraMode;
  gfxQuality: GfxQuality;
  muted: boolean;
}
