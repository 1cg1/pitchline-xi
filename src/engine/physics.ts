import type { BallState, PlayerState, TeamSide, Vec2, Vec3 } from '../types/game';
import {
  AIR_DRAG,
  BALL_RADIUS,
  BOUNCE_RESTITUTION,
  GOAL_DEPTH,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  GRAVITY,
  GROUND_FRICTION,
  HALF_LENGTH,
  NET_DAMPING,
  POST_RADIUS,
} from './constants';

export type KickKind = 'ground' | 'loft' | 'shot';

export interface SolvedKick {
  vel: Vec3;
  magnusAcc: Vec2;
  flightTime: number;
  spin: Vec3;
  curveOffset: number;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function normalize2(v: Vec2): Vec2 {
  const len = Math.hypot(v.x, v.z);
  if (len < 1e-6) return { x: 0, z: 0 };
  return { x: v.x / len, z: v.z / len };
}

/**
 * Signed distance from point p to segment a->b, plus closest point and t in [0,1].
 */
export function pointToSegment(
  p: Vec2,
  a: Vec2,
  b: Vec2,
): { dist: number; signed: number; t: number; closest: Vec2 } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) {
    const d = Math.hypot(p.x - a.x, p.z - a.z);
    return { dist: d, signed: 0, t: 0, closest: { x: a.x, z: a.z } };
  }
  const tRaw = ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq;
  const t = clamp(tRaw, 0, 1);
  const cx = a.x + t * dx;
  const cz = a.z + t * dz;
  const len = Math.sqrt(lenSq);
  // Right-hand perpendicular (-dz/len, dx/len)
  const rx = -dz / len;
  const rz = dx / len;
  const signed = (p.x - a.x) * rx + (p.z - a.z) * rz;
  const dist = Math.hypot(p.x - cx, p.z - cz);
  return { dist, signed, t, closest: { x: cx, z: cz } };
}

/**
 * Compute chord length and dominant lateral curve offset of a freehand stroke.
 * Positive curveOffset means bowing toward right-hand perpendicular (-dz, dx).
 */
export function measureStrokeCurve(points: Vec2[]): {
  start: Vec2;
  end: Vec2;
  length: number;
  curveOffset: number;
} {
  if (points.length < 2) {
    const p = points[0] ?? { x: 0, z: 0 };
    return { start: p, end: p, length: 0, curveOffset: 0 };
  }
  const start = points[0];
  const end = points[points.length - 1];
  const length = dist2(start, end);
  if (length < 0.5) {
    return { start, end, length, curveOffset: 0 };
  }

  let bestMag = 0;
  let bestSigned = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const seg = pointToSegment(points[i], start, end);
    if (seg.t > 0.08 && seg.t < 0.92 && Math.abs(seg.signed) > bestMag) {
      bestMag = Math.abs(seg.signed);
      bestSigned = seg.signed;
    }
  }

  // Average the top deviations smoothly to prevent jagged fingertip noise
  const maxCurve = Math.min(length * 0.42, 13.0);
  const curveOffset = clamp(bestSigned * 0.92, -maxCurve, maxCurve);
  return { start, end, length, curveOffset: Math.abs(curveOffset) < 0.55 ? 0 : curveOffset };
}

/**
 * Integrate one drag-compensated step for exact forward/preview parity.
 */
function dragFactor(k: number, t: number): number {
  // Position multiplier for v0 under exponential damping dv/dt = -k*v
  if (k * t < 1e-4) return t;
  return (1 - Math.exp(-k * t)) / k;
}

function accFactor(k: number, t: number): number {
  // Position multiplier for constant acceleration a under exponential damping dv/dt = a - k*v
  if (k * t < 1e-4) return 0.5 * t * t;
  return (t - (1 - Math.exp(-k * t)) / k) / k;
}

/**
 * Solve exact initial velocity and lateral Magnus acceleration so a kicked ball
 * follows the drawn curve apex (curveOffset) and reaches (end.x, targetY, end.z).
 */
export function solveCurvedKick(
  start: Vec3,
  end: Vec2,
  rawCurveOffset: number,
  kind: KickKind,
  targetY: number = BALL_RADIUS,
): SolvedKick {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const L = Math.max(0.5, Math.hypot(dx, dz));
  const maxCurve = Math.min(L * 0.42, 13.0);
  const curveOffset = clamp(rawCurveOffset, -maxCurve, maxCurve);

  // Choose realistic speed & flight time per kick kind
  let speed: number;
  let kH: number; // horizontal damping used during flight
  if (kind === 'shot') {
    speed =
      targetY <= 0.65
        ? clamp(27.0 + L * 0.28, 27.5, 36.0)
        : clamp(24.0 + L * 0.26, 24.5, 33.0);
    kH = AIR_DRAG;
  } else if (kind === 'loft') {
    speed = clamp(16.5 + L * 0.16, 17.5, 25.5);
    kH = AIR_DRAG;
  } else {
    speed = clamp(16.5 + L * 0.22, 16.5, 25.5);
    // Match stepBallPhysics rolling curve damping (k = 1.0) 1:1
    kH = 1.0;
  }

  // Account slightly for arc length so curved passes don't feel sluggish
  const arcLen = Math.hypot(L, curveOffset * 1.6);
  const T = clamp(
    arcLen / speed,
    kind === 'shot' ? 0.22 : 0.26,
    kind === 'loft' ? 2.35 : kind === 'ground' ? 2.15 : 1.75,
  );

  const ux = dx / L;
  const uz = dz / L;
  // Right-hand perpendicular
  const rx = -uz;
  const rz = ux;

  // For a ball bowing +curveOffset along R at t = T/2 and returning to 0 at t = T:
  // lateral displacement: c(t) = vR0 * df(t) + aR * af(t)
  // Solve 2x2 system: c(T) = 0, c(T/2) = curveOffset
  const dfT = dragFactor(kH, T);
  const afT = accFactor(kH, T);
  const dfH = dragFactor(kH, T * 0.5);
  const afH = accFactor(kH, T * 0.5);

  const denom = afH - (afT * dfH) / Math.max(dfT, 1e-6);
  let aR = Math.abs(denom) > 1e-6 ? curveOffset / denom : (-8 * curveOffset) / (T * T);
  aR = clamp(aR, -38, 38);
  const vR0 = -(aR * afT) / Math.max(dfT, 1e-6);

  // Along chord u: cover L in time T
  const vU0 = L / Math.max(dfT, 1e-6);

  let vx = vU0 * ux + vR0 * rx;
  let vz = vU0 * uz + vR0 * rz;
  const magnusAccX = aR * rx;
  const magnusAccZ = aR * rz;

  // Vertical velocity (air drag also acts mildly on y, use approximate gravity solve)
  const effectiveY0 = Math.max(start.y, BALL_RADIUS);
  let vy: number;
  if (kind === 'ground') {
    // Crisp turf-hugging ground pass so rolling drag matches solver 1:1
    vy = 0;
  } else if (kind === 'loft') {
    const desiredT = Math.max(T, 0.72);
    const dy = targetY - effectiveY0;
    vy = (dy + 0.5 * GRAVITY * desiredT * desiredT) / desiredT;
    // Clamp apex so lofted balls feel athletic, not orbital
    vy = clamp(vy, 5.2, 16.5);
  } else {
    // Shot: hit (end.x, targetY, end.z) accurately under gravity + vertical drag
    const dy = targetY - effectiveY0;
    const rawVy = (dy + 0.5 * GRAVITY * T * T) / T;
    vy = rawVy * (1 + AIR_DRAG * T * 0.42);
    vy = clamp(vy, -2.0, 17.5);
  }

  // Visual spin matches Magnus bend direction
  const spinY = -aR * 1.4;
  const spinZ = -vx * 0.45;
  const spinX = vz * 0.45;

  // Cap total horizontal launch speed slightly to avoid tunneling through posts
  const hSpeed = Math.hypot(vx, vz);
  const maxHSpeed = kind === 'ground' ? 48 : kind === 'shot' ? 42 : 40;
  if (hSpeed > maxHSpeed) {
    const scale = maxHSpeed / hSpeed;
    vx *= scale;
    vz *= scale;
  }

  return {
    vel: { x: vx, y: vy, z: vz },
    magnusAcc: { x: magnusAccX, z: magnusAccZ },
    flightTime: T,
    spin: { x: spinX, y: spinY, z: spinZ },
    curveOffset,
  };
}

export interface BallStepResult {
  scored: TeamSide | null;
  postHit: boolean;
  outOfBounds: 'none' | 'sideline' | 'goal_line_home' | 'goal_line_away';
  bounced: boolean;
}

/**
 * Step the ball forward by dt seconds using the exact physics model
 * shared between live simulation and trajectory preview sampling.
 */
export function stepBallPhysics(
  ball: BallState,
  dt: number,
  isPreview: boolean = false,
): BallStepResult {
  const result: BallStepResult = {
    scored: null,
    postHit: false,
    outOfBounds: 'none',
    bounced: false,
  };

  if (ball.ownerId !== null && !isPreview) {
    return result;
  }

  const prevX = ball.pos.x;
  const grounded = ball.pos.y <= BALL_RADIUS + 0.03 && Math.abs(ball.vel.y) < 0.85;

  // Apply Magnus lateral curve acceleration while active
  if (ball.magnusTimer > 0) {
    ball.vel.x += ball.magnusAcc.x * dt;
    ball.vel.z += ball.magnusAcc.z * dt;
    ball.magnusTimer = Math.max(0, ball.magnusTimer - dt);
  }

  // Gravity & damping
  if (!grounded) {
    ball.vel.y -= GRAVITY * dt;
    const damp = Math.exp(-AIR_DRAG * dt);
    ball.vel.x *= damp;
    ball.vel.z *= damp;
    ball.vel.y *= damp;
  } else {
    // Low rolling pass keeps its active curve damping tuned to match solveCurvedKick
    const k = ball.magnusTimer > 0 ? 1.0 : GROUND_FRICTION;
    const damp = Math.exp(-k * dt);
    ball.vel.x *= damp;
    ball.vel.z *= damp;
    ball.vel.y = 0;
  }

  // Inside goal net: heavy damping so ball billows & settles cleanly
  const insideNet =
    Math.abs(ball.pos.x) > HALF_LENGTH + 0.05 &&
    Math.abs(ball.pos.z) < GOAL_HALF_WIDTH + 0.3 &&
    ball.pos.y < GOAL_HEIGHT + 0.3;
  if (insideNet && !isPreview) {
    const netDamp = Math.exp(-NET_DAMPING * dt);
    ball.vel.x *= netDamp;
    ball.vel.z *= netDamp;
    ball.vel.y *= netDamp;
  }

  // Integrate position
  ball.pos.x += ball.vel.x * dt;
  ball.pos.y += ball.vel.y * dt;
  ball.pos.z += ball.vel.z * dt;

  // Ground collision & bounce
  if (ball.pos.y <= BALL_RADIUS) {
    ball.pos.y = BALL_RADIUS;
    if (ball.vel.y < -1.15) {
      ball.vel.y = -ball.vel.y * BOUNCE_RESTITUTION;
      ball.vel.x *= 0.90;
      ball.vel.z *= 0.90;
      if (ball.magnusTimer > 0) {
        ball.magnusAcc.x *= 0.52;
        ball.magnusAcc.z *= 0.52;
        ball.magnusTimer = Math.min(ball.magnusTimer, 0.35);
      }
      result.bounced = true;
    } else {
      ball.vel.y = 0;
    }
  }

  // Update visual spin from rolling velocity when grounded
  if (grounded) {
    ball.spin.z = -ball.vel.x / BALL_RADIUS;
    ball.spin.x = ball.vel.z / BALL_RADIUS;
    ball.spin.y *= Math.exp(-3.0 * dt);
  } else {
    ball.spin.y *= Math.exp(-0.4 * dt);
  }
  ball.lastGrounded = grounded;

  if (isPreview) {
    return result;
  }

  // Goalpost & crossbar collisions at both goal lines
  const goalSigns: number[] = [-1, 1];
  for (const sgn of goalSigns) {
    const gx = sgn * HALF_LENGTH;
    if (Math.abs(ball.pos.x - gx) > 1.2) continue;

    // Two vertical posts at z = ±GOAL_HALF_WIDTH
    if (ball.pos.y <= GOAL_HEIGHT + BALL_RADIUS) {
      for (const pzSign of [-1, 1]) {
        const pz = pzSign * GOAL_HALF_WIDTH;
        const dx = ball.pos.x - gx;
        const dz = ball.pos.z - pz;
        const d = Math.hypot(dx, dz);
        const minDist = POST_RADIUS + BALL_RADIUS;
        if (d < minDist && d > 1e-5) {
          const nx = dx / d;
          const nz = dz / d;
          ball.pos.x = gx + nx * minDist;
          ball.pos.z = pz + nz * minDist;
          const vn = ball.vel.x * nx + ball.vel.z * nz;
          if (vn < 0) {
            ball.vel.x -= 1.82 * vn * nx;
            ball.vel.z -= 1.82 * vn * nz;
            ball.vel.x *= 0.85;
            ball.vel.z *= 0.85;
            ball.magnusTimer = 0;
            result.postHit = true;
          }
        }
      }
    }

    // Horizontal crossbar at y = GOAL_HEIGHT
    if (Math.abs(ball.pos.z) <= GOAL_HALF_WIDTH + POST_RADIUS) {
      const dx = ball.pos.x - gx;
      const dy = ball.pos.y - GOAL_HEIGHT;
      const d = Math.hypot(dx, dy);
      const minDist = POST_RADIUS + BALL_RADIUS;
      if (d < minDist && d > 1e-5) {
        const nx = dx / d;
        const ny = dy / d;
        ball.pos.x = gx + nx * minDist;
        ball.pos.y = GOAL_HEIGHT + ny * minDist;
        const vn = ball.vel.x * nx + ball.vel.y * ny;
        if (vn < 0) {
          ball.vel.x -= 1.82 * vn * nx;
          ball.vel.y -= 1.82 * vn * ny;
          ball.vel.x *= 0.85;
          ball.vel.y *= 0.85;
          ball.magnusTimer = 0;
          result.postHit = true;
        }
      }
    }
  }

  // Goal line crossing detection
  if (Math.abs(ball.pos.z) < GOAL_HALF_WIDTH - BALL_RADIUS * 0.25 && ball.pos.y < GOAL_HEIGHT - BALL_RADIUS * 0.1) {
    if (prevX <= HALF_LENGTH && ball.pos.x > HALF_LENGTH + BALL_RADIUS * 0.35) {
      result.scored = 'home'; // crossed +X goal line
      ball.netImpactPoint = { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z };
      ball.netImpactSide = 'home';
      ball.netImpactTimer = 1.6;
    } else if (prevX >= -HALF_LENGTH && ball.pos.x < -HALF_LENGTH - BALL_RADIUS * 0.35) {
      result.scored = 'away'; // crossed -X goal line
      ball.netImpactPoint = { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z };
      ball.netImpactSide = 'away';
      ball.netImpactTimer = 1.6;
    }
  }

  // Net containment (keep scored ball inside net box)
  if (Math.abs(ball.pos.x) > HALF_LENGTH && Math.abs(ball.pos.z) < GOAL_HALF_WIDTH && ball.pos.y < GOAL_HEIGHT) {
    const sign = Math.sign(ball.pos.x);
    const maxAbsX = HALF_LENGTH + GOAL_DEPTH - BALL_RADIUS;
    if (Math.abs(ball.pos.x) > maxAbsX) {
      ball.pos.x = sign * maxAbsX;
      ball.vel.x = -ball.vel.x * 0.22;
      if (!ball.netImpactPoint) {
        ball.netImpactPoint = { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z };
        ball.netImpactSide = sign > 0 ? 'home' : 'away';
        ball.netImpactTimer = 1.4;
      }
    }
    const maxZ = GOAL_HALF_WIDTH - BALL_RADIUS;
    if (Math.abs(ball.pos.z) > maxZ) {
      ball.pos.z = Math.sign(ball.pos.z) * maxZ;
      ball.vel.z = -ball.vel.z * 0.22;
    }
    if (ball.pos.y > GOAL_HEIGHT - BALL_RADIUS) {
      ball.pos.y = GOAL_HEIGHT - BALL_RADIUS;
      ball.vel.y = -Math.abs(ball.vel.y) * 0.22;
    }
  }

  return result;
}

/**
 * Sample the exact trajectory curve for the 3D ribbon preview using stepBallPhysics.
 */
export function sampleBallTrajectory(
  start: Vec3,
  solved: SolvedKick,
  sampleCount: number = 28,
): Vec3[] {
  const ghost: BallState = {
    pos: { x: start.x, y: Math.max(start.y, BALL_RADIUS), z: start.z },
    vel: { x: solved.vel.x, y: solved.vel.y, z: solved.vel.z },
    magnusAcc: { x: solved.magnusAcc.x, z: solved.magnusAcc.z },
    magnusTimer: solved.flightTime * 1.15,
    spin: { x: 0, y: 0, z: 0 },
    ownerId: null,
    lastTouchSide: 'home',
    lastKickerId: null,
    lastKickerSide: 'home',
    lastKickerImmuneTimer: 0,
    intendedReceiverId: null,
    passStartedInOffside: new Set<string>(),
    passOriginX: start.x,
    passInProgress: false,
    isShot: false,
    shotOriginDist: 0,
    shotCurveAmt: 0,
    shotXg: 0,
    shotTakerId: null,
    shotWasVolley: false,
    lastGrounded: false,
    netImpactPoint: null,
    netImpactSide: null,
    netImpactTimer: 0,
    setPieceGraceTimer: 0,
    trailType: 'none',
  };

  const out: Vec3[] = [{ x: ghost.pos.x, y: ghost.pos.y, z: ghost.pos.z }];
  const subDt = 1 / 60;
  const totalSteps = Math.max(6, Math.round(solved.flightTime / subDt));
  const recordEvery = Math.max(1, totalSteps / sampleCount);

  let nextRecord = recordEvery;
  for (let i = 1; i <= totalSteps; i++) {
    stepBallPhysics(ghost, subDt, true);
    if (i >= nextRecord || i === totalSteps) {
      out.push({ x: ghost.pos.x, y: ghost.pos.y, z: ghost.pos.z });
      nextRecord += recordEvery;
    }
  }
  return out;
}

/**
 * Compute the offside line X coordinate for an attacking team.
 * Defined as the X coordinate of the 2nd-last opponent (or ball X, whichever is closer
 * to the opponent goal line), clamped to never be behind the halfway line.
 */
export function getOffsideLineX(
  players: PlayerState[],
  attackingSide: TeamSide,
  attackDir: 1 | -1,
  ballX: number,
): number {
  const defenders = players.filter((p) => p.side !== attackingSide);
  // Sort opponents by closeness to their own goal line (i.e. largest x * attackDir)
  defenders.sort((a, b) => b.pos.x * attackDir - a.pos.x * attackDir);
  const secondLast = defenders[1]?.pos.x ?? (HALF_LENGTH * attackDir);
  // Compare in attacking-direction coordinates: max(0, ballX * dir, secondLast * dir)
  const line = Math.max(0, ballX * attackDir, secondLast * attackDir);
  return line * attackDir;
}

/** Check if a specific player is in an offside position. */
export function isPlayerOffside(
  player: PlayerState,
  offsideLineX: number,
  attackDir: 1 | -1,
): boolean {
  if (player.role === 'GK') return false;
  return player.pos.x * attackDir > offsideLineX * attackDir + 0.38;
}

/** Calculate shot expected goals (xG) from shot distance, angle, and nearest defender pressure. */
export function calculateShotXg(
  origin: Vec2,
  goalCenter: Vec2,
  defenders: PlayerState[],
): number {
  const d = Math.max(1.5, dist2(origin, goalCenter));
  const angle = Math.abs(Math.atan2(origin.z - goalCenter.z, Math.abs(origin.x - goalCenter.x)));
  const distFactor = Math.exp(-0.115 * (d - 4.0));
  const angleFactor = Math.max(0.18, Math.cos(angle * 0.92));

  let nearestDef = 99;
  for (const def of defenders) {
    if (def.role === 'GK') continue;
    const dd = dist2(origin, def.pos);
    if (dd < nearestDef) nearestDef = dd;
  }
  const pressureFactor = nearestDef < 1.8 ? 0.65 : nearestDef < 3.5 ? 0.85 : 1.0;

  return clamp(0.62 * distFactor * angleFactor * pressureFactor, 0.02, 0.82);
}
