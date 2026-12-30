export const PITCH_LENGTH = 105;
export const PITCH_WIDTH = 68;
export const HALF_LENGTH = PITCH_LENGTH / 2; // 52.5
export const HALF_WIDTH = PITCH_WIDTH / 2;   // 34.0

export const GOAL_WIDTH = 8.0;
export const GOAL_HALF_WIDTH = GOAL_WIDTH / 2; // 4.0
export const GOAL_HEIGHT = 2.6;
export const GOAL_DEPTH = 2.4;
export const POST_RADIUS = 0.12;

export const PENALTY_BOX_DEPTH = 16.5;
export const PENALTY_BOX_HALF_W = 20.16;
export const SIX_YARD_DEPTH = 5.5;
export const SIX_YARD_HALF_W = 9.16;
export const PENALTY_SPOT_DIST = 11.0;
export const CENTER_CIRCLE_R = 9.15;

export const BALL_RADIUS = 0.24;
export const GRAVITY = 18.0;
export const GROUND_FRICTION = 2.15;
export const AIR_DRAG = 0.18;
export const BOUNCE_RESTITUTION = 0.56;
export const NET_DAMPING = 7.5;

export const FIXED_DT = 1 / 60;
export const HALF_DURATION_SEC = 150; // 2m30s per half => 5:00 total match
export const FULL_DURATION_SEC = HALF_DURATION_SEC * 2;

export const PLAYER_BASE_SPEED = 7.45;
export const PLAYER_RADIUS = 0.42;
export const CONTROL_RADIUS = 0.92;
export const GK_CONTROL_RADIUS = 1.25;
export const TACKLE_RADIUS = 1.28;
export const SLIDE_TACKLE_RADIUS = 1.85;
export const KICK_COOLDOWN = 0.32;
export const KICKER_IMMUNE_TIME = 0.28;
export const STUN_AFTER_TACKLE = 0.72;
export const SLIDE_DURATION = 0.48;

export const DIFFICULTY_PARAMS = {
  club: {
    decisionInterval: 0.78,
    shootAccuracyErr: 1.55,
    passError: 1.4,
    gkReflexScale: 0.78,
    gkReach: 2.35,
    sprintScale: 0.91,
    pressAggression: 0.85,
  },
  pro: {
    decisionInterval: 0.48,
    shootAccuracyErr: 0.88,
    passError: 0.72,
    gkReflexScale: 0.96,
    gkReach: 2.65,
    sprintScale: 0.99,
    pressAggression: 1.0,
  },
  'world-class': {
    decisionInterval: 0.30,
    shootAccuracyErr: 0.42,
    passError: 0.34,
    gkReflexScale: 1.12,
    gkReach: 2.95,
    sprintScale: 1.06,
    pressAggression: 1.15,
  },
} as const;
