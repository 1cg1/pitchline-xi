import { describe, expect, it } from 'vitest';
import {
  BALL_RADIUS,
  FIXED_DT,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  HALF_LENGTH,
  POST_RADIUS,
} from '../src/engine/constants';
import { resolveDrawnStroke } from '../src/engine/inputResolver';
import {
  getOffsideLineX,
  isPlayerOffside,
  solveCurvedKick,
  stepBallPhysics,
} from '../src/engine/physics';
import { MatchSimulation } from '../src/engine/simulation';
import {
  encodeSnapshot,
  generateRoomCode,
  normalizeRoomCode,
  SnapshotInterpolator,
} from '../src/net/protocol';
import type { BallState, MatchConfig } from '../src/types/game';

const BASE_CONFIG: MatchConfig = {
  homeClubId: 'albion-azure',
  awayClubId: 'crimson-athletic',
  homeFormation: '4-3-3',
  awayFormation: '4-4-2',
  difficulty: 'pro',
  slowMoMode: 'smooth',
  offsideEnabled: true,
};

function makeBallAt(x: number, y: number, z: number): BallState {
  return {
    pos: { x, y, z },
    vel: { x: 0, y: 0, z: 0 },
    magnusAcc: { x: 0, z: 0 },
    magnusTimer: 0,
    spin: { x: 0, y: 0, z: 0 },
    ownerId: null,
    lastTouchSide: 'home',
    lastKickerId: 'home-8',
    lastKickerSide: 'home',
    lastKickerImmuneTimer: 0,
    intendedReceiverId: null,
    passStartedInOffside: new Set(),
    passOriginX: x,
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
}

describe('Curved trajectory physics solver', () => {
  it('hits target accurately on curved ground pass and bends through apex', () => {
    const start = { x: 0, y: BALL_RADIUS, z: 0 };
    const end = { x: 24, z: 6 };
    const curve = 4.2;
    const solved = solveCurvedKick(start, end, curve, 'ground', BALL_RADIUS);
    const ball = makeBallAt(start.x, start.y, start.z);
    ball.vel = { ...solved.vel };
    ball.magnusAcc = { ...solved.magnusAcc };
    ball.magnusTimer = solved.flightTime * 1.15;

    const steps = Math.round(solved.flightTime / FIXED_DT);
    let maxBow = 0;
    for (let i = 0; i < steps; i++) {
      stepBallPhysics(ball, FIXED_DT, true);
      if (i === Math.floor(steps / 2)) {
        // Check lateral deviation from chord at midpoint
        const dx = end.x - start.x;
        const dz = end.z - start.z;
        const len = Math.hypot(dx, dz);
        const rx = -dz / len;
        const rz = dx / len;
        maxBow = (ball.pos.x - start.x) * rx + (ball.pos.z - start.z) * rz;
      }
    }

    const err = Math.hypot(ball.pos.x - end.x, ball.pos.z - end.z);
    expect(err).toBeLessThan(1.2);
    expect(maxBow).toBeGreaterThan(2.0); // genuinely curved!
  });

  it('hits 3D goal corner on a curved shot', () => {
    const start = { x: 30, y: BALL_RADIUS, z: -8 };
    const end = { x: HALF_LENGTH, z: 2.8 };
    const targetY = 1.9;
    const solved = solveCurvedKick(start, end, -3.5, 'shot', targetY);
    const ball = makeBallAt(start.x, start.y, start.z);
    ball.vel = { ...solved.vel };
    ball.magnusAcc = { ...solved.magnusAcc };
    ball.magnusTimer = solved.flightTime * 1.15;

    const steps = Math.round(solved.flightTime / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      stepBallPhysics(ball, FIXED_DT, true);
    }

    expect(Math.abs(ball.pos.x - end.x)).toBeLessThan(1.2);
    expect(Math.abs(ball.pos.z - end.z)).toBeLessThan(0.95);
    expect(Math.abs(ball.pos.y - targetY)).toBeLessThan(0.65);
  });

  it('lands lofted cross accurately over defenders', () => {
    const start = { x: 32, y: BALL_RADIUS, z: 24 };
    const end = { x: 42, z: -4 };
    const solved = solveCurvedKick(start, end, 4.0, 'loft', 0.5);
    const ball = makeBallAt(start.x, start.y, start.z);
    ball.vel = { ...solved.vel };
    ball.magnusAcc = { ...solved.magnusAcc };
    ball.magnusTimer = solved.flightTime * 1.15;

    let maxHeight = 0;
    const steps = Math.round(solved.flightTime / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      stepBallPhysics(ball, FIXED_DT, true);
      if (ball.pos.y > maxHeight) maxHeight = ball.pos.y;
    }

    expect(maxHeight).toBeGreaterThan(2.5); // clears defenders' heads!
    expect(Math.hypot(ball.pos.x - end.x, ball.pos.z - end.z)).toBeLessThan(2.2);
  });
});

describe('Goal detection, post collision & offside rules', () => {
  it('detects clean goal when ball crosses inside mouth', () => {
    const ball = makeBallAt(HALF_LENGTH - 0.3, 1.2, 0.5);
    ball.vel = { x: 25, y: 0, z: 0 };
    const res = stepBallPhysics(ball, FIXED_DT, false);
    expect(res.scored).toBe('home');
    expect(ball.netImpactPoint).not.toBeNull();
  });

  it('bounces ball off vertical goalpost and triggers postHit', () => {
    const ball = makeBallAt(HALF_LENGTH - POST_RADIUS - BALL_RADIUS - 0.05, 1.2, GOAL_HALF_WIDTH);
    ball.vel = { x: 22, y: 0, z: 0 };
    const res = stepBallPhysics(ball, FIXED_DT, false);
    expect(res.postHit).toBe(true);
    expect(res.scored).toBeNull();
    expect(ball.vel.x).toBeLessThan(0); // reflected back toward pitch
  });

  it('does not count shot sailing above crossbar as a goal', () => {
    const ball = makeBallAt(HALF_LENGTH - 0.2, GOAL_HEIGHT + 0.5, 0);
    ball.vel = { x: 26, y: 0, z: 0 };
    const res = stepBallPhysics(ball, FIXED_DT, false);
    expect(res.scored).toBeNull();
  });

  it('accurately evaluates offside line and flags ahead attacker', () => {
    const sim = new MatchSimulation(BASE_CONFIG);
    sim.startMatch();
    sim.phase = 'PLAYING';
    const striker = sim.players.find((p) => p.id === 'home-8')!;
    const awayDefenders = sim.players.filter((p) => p.side === 'away');
    // Put away GK near goal line and 2nd last defender at x = 25
    awayDefenders[0].pos = { x: 50, z: 0 };
    awayDefenders.slice(1).forEach((d, idx) => {
      d.pos = { x: 25 - idx * 2, z: (idx - 4) * 3 };
    });
    sim.ball.pos = { x: 10, y: BALL_RADIUS, z: 0 };
    const lineX = getOffsideLineX(sim.players, 'home', 1, 10);
    expect(lineX).toBeCloseTo(25, 1);

    striker.pos = { x: 28, z: 1 };
    expect(isPlayerOffside(striker, lineX, 1)).toBe(true);

    striker.pos = { x: 22, z: 1 };
    expect(isPlayerOffside(striker, lineX, 1)).toBe(false);

    // Never offside in own half
    striker.pos = { x: -5, z: 1 };
    expect(isPlayerOffside(striker, lineX, 1)).toBe(false);
  });
});

describe('Input resolver (click-first + Ctrl/Shift modifiers & defence)', () => {
  const NO_MODS = { ctrl: false, shift: false };

  it('classifies pass, curved shot, off-ball run, and Ctrl press', () => {
    const sim = new MatchSimulation(BASE_CONFIG);
    sim.startMatch();
    sim.phase = 'PLAYING';
    sim.setPiece = null;

    const carrier = sim.players.find((p) => p.id === 'home-9')!; // CAM
    const mate = sim.players.find((p) => p.id === 'home-8')!; // ST
    const winger = sim.players.find((p) => p.id === 'home-6')!; // RW
    carrier.pos = { x: 26, z: 0 };
    mate.pos = { x: 36, z: 8 };
    winger.pos = { x: 32, z: 22 };
    sim.ball.ownerId = carrier.id;
    sim.ball.pos = { x: 26.5, y: BALL_RADIUS, z: 0 };

    // 1. Default straight pass to teammate
    const passPreview = resolveDrawnStroke(
      sim,
      [
        { x: 26.5, z: 0 },
        { x: 31, z: 6 },
        { x: 36, z: 8 },
      ],
      'straight',
      NO_MODS,
    );
    expect(passPreview).not.toBeNull();
    expect(['PASS', 'THROUGH_BALL']).toContain(passPreview!.type);
    expect(passPreview!.kickKind).toBe('ground');
    expect(passPreview!.curveOffset).toBe(0);
    expect(passPreview!.targetPlayerId).toBe(mate.id);

    // 2. Curved shot crossing opponent goal line (+X) with Ctrl
    const shotPreview = resolveDrawnStroke(
      sim,
      [
        { x: 26.5, z: 0 },
        { x: 40, z: -6 },
        { x: 56, z: -2.2 },
      ],
      'straight',
      { ctrl: true, shift: false },
    );
    expect(shotPreview).not.toBeNull();
    expect(shotPreview!.type).toBe('SHOT');
    expect(shotPreview!.goalTarget).toBeDefined();
    expect(Math.abs(shotPreview!.curveOffset)).toBeGreaterThan(1.0);
    expect(shotPreview!.goalTarget!.y).toBeGreaterThan(0.3);

    // 3. Off-ball run drawn deliberately starting on winger away from the ball
    const runPreview = resolveDrawnStroke(
      sim,
      [
        { x: 32, z: 22 },
        { x: 38, z: 21 },
        { x: 44, z: 16 },
      ],
      'straight',
      NO_MODS,
    );
    expect(runPreview).not.toBeNull();
    expect(runPreview!.type).toBe('OFF_BALL_RUN');
    expect(runPreview!.targetPlayerId).toBe(winger.id);

    // 4. Defensive press when holding Ctrl
    const awayCarrier = sim.players.find((p) => p.id === 'away-8')!;
    awayCarrier.pos = { x: 0, z: 0 };
    sim.ball.ownerId = awayCarrier.id;
    sim.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
    const homeDef = sim.players.find((p) => p.id === 'home-5')!;
    homeDef.pos = { x: -4, z: 1 };

    const pressPreview = resolveDrawnStroke(
      sim,
      [{ x: 0, z: 0 }],
      'straight',
      { ctrl: true, shift: false },
    );
    expect(pressPreview).not.toBeNull();
    expect(pressPreview!.type).toBe('DEFEND_PRESS');
    expect(pressPreview!.targetPlayerId).toBe(awayCarrier.id);
  });

  it('defaults single clicks to straight floor passes (no auto-dribble or auto-loft)', () => {
    const sim = new MatchSimulation(BASE_CONFIG);
    sim.startMatch();
    sim.phase = 'PLAYING';
    sim.setPiece = null;

    const carrier = sim.players.find((p) => p.id === 'home-9')!;
    carrier.pos = { x: -10, z: 0 };
    sim.ball.ownerId = carrier.id;
    sim.ball.pos = { x: -9.5, y: BALL_RADIUS, z: 0 };

    // Push teammates away so click hits open space
    for (const p of sim.homePlayers) {
      if (p.id !== carrier.id) p.pos = { x: -35, z: 25 };
    }

    // Short open-space click -> ground pass, NOT dribble
    const shortPass = resolveDrawnStroke(sim, [{ x: 0, z: 0 }], 'straight', NO_MODS);
    expect(shortPass).not.toBeNull();
    expect(shortPass!.type).toBe('PASS');
    expect(shortPass!.kickKind).toBe('ground');
    expect(shortPass!.curveOffset).toBe(0);

    // Long > 28m click -> still straight ground pass by default
    const longPass = resolveDrawnStroke(sim, [{ x: 25, z: 4 }], 'straight', NO_MODS);
    expect(longPass).not.toBeNull();
    expect(longPass!.type).toBe('PASS');
    expect(longPass!.kickKind).toBe('ground');
    expect(longPass!.curveOffset).toBe(0);

    // Ctrl + click -> curved ground pass (auto-curl)
    const curvedClick = resolveDrawnStroke(sim, [{ x: 18, z: 6 }], 'straight', {
      ctrl: true,
      shift: false,
    });
    expect(curvedClick).not.toBeNull();
    expect(curvedClick!.kickKind).toBe('ground');
    expect(Math.abs(curvedClick!.curveOffset)).toBeGreaterThan(1.0);

    // Ctrl + curved drag -> preserves drawn bend direction
    const curvedDragPos = resolveDrawnStroke(
      sim,
      [
        { x: -9.5, z: 0 },
        { x: 5, z: 8 },
        { x: 20, z: 0 },
      ],
      'straight',
      { ctrl: true, shift: false },
    );
    const curvedDragNeg = resolveDrawnStroke(
      sim,
      [
        { x: -9.5, z: 0 },
        { x: 5, z: -8 },
        { x: 20, z: 0 },
      ],
      'straight',
      { ctrl: true, shift: false },
    );
    expect(curvedDragPos!.curveOffset * curvedDragNeg!.curveOffset).toBeLessThan(0);

    // Shift + click -> straight lobbed pass
    const lobPass = resolveDrawnStroke(sim, [{ x: 18, z: 4 }], 'straight', {
      ctrl: false,
      shift: true,
    });
    expect(lobPass).not.toBeNull();
    expect(lobPass!.type).toBe('LOFT');
    expect(lobPass!.kickKind).toBe('loft');
    expect(lobPass!.curveOffset).toBe(0);

    // Ctrl + Shift + click -> curved lobbed pass
    const curvedLob = resolveDrawnStroke(sim, [{ x: 18, z: 4 }], 'straight', {
      ctrl: true,
      shift: true,
    });
    expect(curvedLob).not.toBeNull();
    expect(curvedLob!.type).toBe('LOFT');
    expect(curvedLob!.kickKind).toBe('loft');
    expect(Math.abs(curvedLob!.curveOffset)).toBeGreaterThan(1.0);
  });

  it('handles low driven, curved, air, and curved air shots at both +X and -X goals', () => {
    const sim = new MatchSimulation(BASE_CONFIG);
    sim.startMatch();
    sim.phase = 'PLAYING';
    sim.setPiece = null;

    const homeCarrier = sim.players.find((p) => p.id === 'home-8')!;
    homeCarrier.pos = { x: 30, z: -4 };
    sim.ball.ownerId = homeCarrier.id;
    sim.ball.pos = { x: 30.5, y: BALL_RADIUS, z: -4 };
    // Clear teammates out of box so tap-in guard doesn't trigger
    for (const p of sim.homePlayers) {
      if (p.id !== homeCarrier.id) p.pos = { x: 0, z: 20 };
    }

    // Default click on +X goal -> straight low driven shot
    const lowShot = resolveDrawnStroke(sim, [{ x: HALF_LENGTH, z: 2.2 }], 'straight', NO_MODS);
    expect(lowShot).not.toBeNull();
    expect(lowShot!.type).toBe('SHOT');
    expect(lowShot!.curveOffset).toBe(0);
    expect(lowShot!.goalTarget!.y).toBeLessThan(0.5);

    // Ctrl + click on +X goal -> curved low shot
    const curvedShot = resolveDrawnStroke(
      sim,
      [{ x: HALF_LENGTH, z: 2.2 }],
      'straight',
      { ctrl: true, shift: false },
    );
    expect(curvedShot).not.toBeNull();
    expect(curvedShot!.type).toBe('SHOT');
    expect(Math.abs(curvedShot!.curveOffset)).toBeGreaterThan(1.0);
    expect(curvedShot!.goalTarget!.y).toBeLessThan(0.7);

    // Shift + click on +X goal -> straight air shot
    const airShot = resolveDrawnStroke(
      sim,
      [{ x: HALF_LENGTH, z: 2.2 }],
      'straight',
      { ctrl: false, shift: true },
    );
    expect(airShot).not.toBeNull();
    expect(airShot!.type).toBe('SHOT');
    expect(airShot!.curveOffset).toBe(0);
    expect(airShot!.goalTarget!.y).toBeGreaterThan(1.6);

    // Ctrl + Shift + click on +X goal -> curved air shot
    const curvedAirShot = resolveDrawnStroke(
      sim,
      [{ x: HALF_LENGTH, z: 2.2 }],
      'straight',
      { ctrl: true, shift: true },
    );
    expect(curvedAirShot).not.toBeNull();
    expect(curvedAirShot!.type).toBe('SHOT');
    expect(Math.abs(curvedAirShot!.curveOffset)).toBeGreaterThan(1.0);
    expect(curvedAirShot!.goalTarget!.y).toBeGreaterThan(1.6);

    // Second half (-X goal for home)
    sim.attackDirHome = -1;
    homeCarrier.pos = { x: -30, z: 4 };
    sim.ball.pos = { x: -30.5, y: BALL_RADIUS, z: 4 };
    const negLowShot = resolveDrawnStroke(sim, [{ x: -HALF_LENGTH, z: -2.0 }], 'straight', NO_MODS);
    expect(negLowShot).not.toBeNull();
    expect(negLowShot!.type).toBe('SHOT');
    expect(negLowShot!.goalTarget!.x).toBe(-HALF_LENGTH);
    expect(negLowShot!.goalTarget!.y).toBeLessThan(0.5);
    expect(negLowShot!.curveOffset).toBe(0);
  });

  it('supports WASD ball-carrier movement at live speed and holds position when idle', () => {
    const sim = new MatchSimulation(BASE_CONFIG);
    sim.startMatch();
    sim.phase = 'PLAYING';
    sim.setPiece = null;

    const carrier = sim.players.find((p) => p.id === 'home-8')!;
    carrier.pos = { x: 0, z: 0 };
    carrier.vel = { x: 0, z: 0 };
    sim.ball.ownerId = carrier.id;
    sim.ball.pos = { x: 0.6, y: BALL_RADIUS, z: 0 };
    for (const p of sim.awayPlayers) p.pos = { x: 35, z: 25 };

    // Idle WASD holds ball carrier in place across simulation ticks
    const startX = carrier.pos.x;
    sim.setMoveInput('home', { x: 0, z: 0 });
    for (let i = 0; i < 30; i++) sim.step(FIXED_DT);
    expect(Math.abs(carrier.pos.x - startX)).toBeLessThan(0.2);

    // Pressing D (+X) accelerates carrier + keeps ball glued and ramps slow-mo to ~1.0x
    sim.setMoveInput('home', { x: 1, z: 0 });
    for (let i = 0; i < 20; i++) {
      sim.getEffectiveTimeScale(FIXED_DT);
      sim.step(FIXED_DT);
    }
    expect(carrier.pos.x).toBeGreaterThan(startX + 1.0);
    expect(Math.hypot(sim.ball.pos.x - carrier.pos.x, sim.ball.pos.z - carrier.pos.z)).toBeLessThan(1.2);
    expect(sim.getEffectiveTimeScale(FIXED_DT)).toBeGreaterThan(0.85);
  });

  it('supports defence click-to-control + WASD, release, Press, and Cover', () => {
    const sim = new MatchSimulation(BASE_CONFIG);
    sim.startMatch();
    sim.phase = 'PLAYING';
    sim.setPiece = null;

    const awayCarrier = sim.players.find((p) => p.id === 'away-8')!;
    awayCarrier.pos = { x: 10, z: 0 };
    sim.ball.ownerId = awayCarrier.id;
    sim.ball.pos = { x: 10, y: BALL_RADIUS, z: 0 };

    const defA = sim.players.find((p) => p.id === 'home-4')!;
    const defB = sim.players.find((p) => p.id === 'home-5')!;
    defA.pos = { x: 4, z: 0 };
    defB.pos = { x: 1, z: 3 };
    for (const p of sim.homePlayers) {
      if (p.id !== defA.id && p.id !== defB.id && p.role !== 'GK') {
        p.pos = { x: -30, z: 20 };
      }
    }

    // Empty turf click in AI Auto returns null
    expect(resolveDrawnStroke(sim, [{ x: -10, z: -20 }], 'straight', NO_MODS)).toBeNull();

    // Clicking own defender selects them
    const selectPreview = resolveDrawnStroke(sim, [{ x: 4.5, z: 0.2 }], 'straight', NO_MODS);
    expect(selectPreview).not.toBeNull();
    expect(selectPreview!.type).toBe('DEFEND_SELECT');
    expect(selectPreview!.targetPlayerId).toBe(defA.id);
    sim.applyDrawAction(selectPreview!, 'home');
    expect(sim.selectedDefenderHomeId).toBe(defA.id);

    // WASD moves selected defender while AI leaves them under manual control
    const defAStartZ = defA.pos.z;
    sim.setMoveInput('home', { x: 0, z: -1 });
    for (let i = 0; i < 20; i++) sim.step(FIXED_DT);
    expect(defA.pos.z).toBeLessThan(defAStartZ - 0.8);

    // Shift Cover highlights/targets an AI teammate (not the manually controlled defender)
    const coverPreview = resolveDrawnStroke(
      sim,
      [{ x: -4, z: 2 }],
      'straight',
      { ctrl: false, shift: true },
    );
    expect(coverPreview).not.toBeNull();
    expect(coverPreview!.type).toBe('DEFEND_MARK');

    // Low-block AI holds goal-side contain distance while defB is the closest AI defender
    sim.setMentalityForSide('home', 'low-block');
    awayCarrier.pos = { x: 10, z: 0 };
    awayCarrier.kickCooldown = 2.0;
    sim.ball.ownerId = awayCarrier.id;
    sim.ball.pos = { x: 10, y: BALL_RADIUS, z: 0 };
    defA.pos = { x: 8, z: 0 };
    defB.pos = { x: 4, z: 0 };
    for (let i = 0; i < 8; i++) sim.step(FIXED_DT);
    expect(sim.ball.ownerId).toBe(awayCarrier.id);
    expect(defB.targetPos.x).toBeLessThan(awayCarrier.pos.x - 1.2);

    // High-press closes right onto the ball carrier
    sim.setMentalityForSide('home', 'high-press');
    awayCarrier.pos = { x: 10, z: 0 };
    awayCarrier.kickCooldown = 2.0;
    sim.ball.ownerId = awayCarrier.id;
    sim.ball.pos = { x: 10, y: BALL_RADIUS, z: 0 };
    defA.pos = { x: 8, z: 0 };
    defB.pos = { x: 4, z: 0 };
    for (let i = 0; i < 8; i++) sim.step(FIXED_DT);
    expect(Math.hypot(defB.targetPos.x - awayCarrier.pos.x, defB.targetPos.z - awayCarrier.pos.z)).toBeLessThan(1.0);

    // Clicking the same defender again releases back to AI Auto
    const releasePreview = resolveDrawnStroke(sim, [{ x: defA.pos.x, z: defA.pos.z }], 'straight', NO_MODS);
    expect(releasePreview).not.toBeNull();
    expect(releasePreview!.type).toBe('DEFEND_SELECT');
    expect(releasePreview!.targetPlayerId).toBeUndefined();
    sim.applyDrawAction(releasePreview!, 'home');
    expect(sim.selectedDefenderHomeId).toBeNull();

    // Winning possession auto-clears selected defender
    sim.setSelectedDefender('home', defA.id);
    expect(sim.selectedDefenderHomeId).toBe(defA.id);
    sim.ball.ownerId = null;
    sim.ball.pos = { x: defB.pos.x + 0.1, y: BALL_RADIUS, z: defB.pos.z };
    sim.ball.vel = { x: 0, y: 0, z: 0 };
    defB.kickCooldown = 0;
    defB.stunTimer = 0;
    sim.step(FIXED_DT);
    expect(sim.selectedDefenderHomeId).toBeNull();
  });
});

describe('Full 5-minute headless 11v11 simulation stress test', () => {
  it('completes 300s (1st half -> halftime -> 2nd half -> fulltime) with zero NaN or deadlocks', () => {
    const sim = new MatchSimulation({
      ...BASE_CONFIG,
      difficulty: 'pro',
    });
    sim.startMatch();

    let sawHalftime = false;
    let sawFulltime = false;
    let homeCommandTimer = 0;

    // Step up to 28,000 fixed frames (plenty for 300s + goal celebrations + set pieces)
    for (let tick = 0; tick < 28000; tick++) {
      sim.step(FIXED_DT);

      // Drive simple human home inputs whenever home owns the ball or has a set piece
      homeCommandTimer += FIXED_DT;
      const owner = sim.ball.ownerId ? sim.getPlayerById(sim.ball.ownerId) : null;
      const homeNeedsAction =
        (sim.phase === 'SET_PIECE' && sim.setPiece?.side === 'home' && sim.setPiece.ready) ||
        (sim.phase === 'PLAYING' && owner?.side === 'home');

      if (homeNeedsAction && homeCommandTimer > 0.45) {
        homeCommandTimer = 0;
        const atk = sim.attackDirHome;
        const oppGoalX = HALF_LENGTH * atk;
        const b = sim.ball.pos;
        const dGoal = Math.hypot(oppGoalX - b.x, b.z);
        if (dGoal < 25 && sim.phase === 'PLAYING') {
          const preview = resolveDrawnStroke(
            sim,
            [
              { x: b.x, z: b.z },
              { x: oppGoalX + 3.5 * atk, z: (tick % 2 === 0 ? 1.8 : -1.8) },
            ],
            'straight',
            { ctrl: false, shift: false },
          );
          if (preview) sim.applyDrawAction(preview);
        } else {
          // Pass forward to an advanced teammate
          const targetMate = sim.players
            .filter((p) => p.side === 'home' && p.id !== owner?.id && p.role !== 'GK')
            .sort((a, c) => c.pos.x * atk - a.pos.x * atk)[tick % 4];
          if (targetMate) {
            const preview = resolveDrawnStroke(
              sim,
              [
                { x: b.x, z: b.z },
                { x: targetMate.pos.x + 2 * atk, z: targetMate.pos.z },
              ],
              'straight',
              { ctrl: false, shift: false },
            );
            if (preview) sim.applyDrawAction(preview);
          }
        }
      }

      // Assert zero NaN/Infinity across all entities
      if (tick % 120 === 0) {
        expect(Number.isFinite(sim.ball.pos.x)).toBe(true);
        expect(Number.isFinite(sim.ball.pos.y)).toBe(true);
        expect(Number.isFinite(sim.ball.pos.z)).toBe(true);
        for (const p of sim.players) {
          expect(Number.isFinite(p.pos.x)).toBe(true);
          expect(Number.isFinite(p.pos.z)).toBe(true);
          expect(Number.isFinite(p.vel.x)).toBe(true);
          expect(Number.isFinite(p.vel.z)).toBe(true);
        }
      }

      if (sim.phase === 'HALFTIME') {
        expect(sawHalftime).toBe(false);
        sawHalftime = true;
        sim.startSecondHalf();
      } else if (sim.phase === 'FULLTIME') {
        sawFulltime = true;
        break;
      }
    }

    expect(sawHalftime).toBe(true);
    expect(sawFulltime).toBe(true);
    expect(sim.homeStats.passesAttempted + sim.awayStats.passesAttempted).toBeGreaterThan(15);
    expect(sim.homeStats.passesCompleted + sim.awayStats.passesCompleted).toBeGreaterThan(5);
    expect(
      sim.homeStats.tackles +
        sim.awayStats.tackles +
        sim.homeStats.interceptions +
        sim.awayStats.interceptions,
    ).toBeGreaterThan(0);
    expect(sim.homeStats.possessionTime + sim.awayStats.possessionTime).toBeGreaterThan(200);
  });
});

describe('Online 1v1 P2P multiplayer protocol & symmetric PvP engine', () => {
  it('generates and normalizes unambiguous 6-character room codes', () => {
    for (let i = 0; i < 20; i++) {
      const code = generateRoomCode(6);
      expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    }
    expect(normalizeRoomCode('k9-p4 mx!')).toBe('K9P4MX');
    expect(normalizeRoomCode('abcdefghij')).toBe('ABCDEF');
  });

  it('round-trips snapshots and interpolates smoothly (with teleport snap)', () => {
    const host = new MatchSimulation({ ...BASE_CONFIG, awayIsHuman: true, pvpTempo: 'tactical' });
    host.startMatch();
    host.phase = 'PLAYING';
    host.clock = 42.5;
    host.homeScore = 2;
    host.awayScore = 1;
    host.ball.ownerId = null;
    host.ball.pos = { x: 10, y: 1.5, z: 4 };
    host.players[8].pos = { x: 10, z: 3 };
    host.setSelectedDefender('away', 'away-4');

    const snap1 = encodeSnapshot(host, 1, 1, [{ type: 'KICK', side: 'home', power: 0.7 }]);

    host.ball.pos = { x: 14, y: 2.5, z: 6 };
    host.players[8].pos = { x: 12, z: 5 };
    const snap2 = encodeSnapshot(host, 2, 1, []);

    const guest = new MatchSimulation({ ...BASE_CONFIG, awayIsHuman: true });
    const interp = new SnapshotInterpolator();
    interp.push(guest, snap1, 1000);
    expect(guest.homeScore).toBe(2);
    expect(guest.awayScore).toBe(1);
    expect(guest.clock).toBeCloseTo(42.5, 1);
    expect(guest.selectedDefenderAwayId).toBe('away-4');
    expect(interp.drainEvents().length).toBe(1);

    interp.push(guest, snap2, 1040);
    // Halfway between snap1 and snap2
    interp.applyInterpolated(guest, 1020);
    expect(guest.ball.pos.x).toBeCloseTo(12, 1);
    expect(guest.ball.pos.y).toBeCloseTo(2.0, 1);
    expect(guest.players[8].pos.x).toBeCloseTo(11, 1);

    // Teleport > 6m snaps instantly instead of sliding across pitch
    host.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
    const snap3 = encodeSnapshot(host, 3, 1, []);
    interp.push(guest, snap3, 1080);
    interp.applyInterpolated(guest, 1050);
    expect(guest.ball.pos.x).toBeCloseTo(0, 1);
  });

  it('resolves symmetric away-team actions (pass, curved shot toward -X goal, press)', () => {
    const sim = new MatchSimulation({ ...BASE_CONFIG, awayIsHuman: true });
    sim.startMatch();
    sim.phase = 'PLAYING';
    sim.setPiece = null;

    const carrier = sim.players.find((p) => p.id === 'away-9')!;
    const mate = sim.players.find((p) => p.id === 'away-8')!;
    carrier.pos = { x: -24, z: 0 };
    mate.pos = { x: -34, z: -8 };
    sim.ball.ownerId = carrier.id;
    sim.ball.pos = { x: -24.5, y: BALL_RADIUS, z: 0 };

    const awayPass = resolveDrawnStroke(
      sim,
      [
        { x: -24.5, z: 0 },
        { x: -30, z: -5 },
        { x: -34, z: -8 },
      ],
      'straight',
      { ctrl: false, shift: false },
      'away',
    );
    expect(awayPass).not.toBeNull();
    expect(['PASS', 'THROUGH_BALL']).toContain(awayPass!.type);
    expect(awayPass!.targetPlayerId).toBe(mate.id);

    const awayShot = resolveDrawnStroke(
      sim,
      [
        { x: -24.5, z: 0 },
        { x: -38, z: 5 },
        { x: -56, z: 2.0 },
      ],
      'straight',
      { ctrl: false, shift: false },
      'away',
    );
    expect(awayShot).not.toBeNull();
    expect(awayShot!.type).toBe('SHOT');
    expect(awayShot!.goalTarget!.x).toBe(-HALF_LENGTH);
  });

  it('supports capped tactical slow-mo and simultaneous shootout lock-in in PvP', () => {
    const sim = new MatchSimulation({ ...BASE_CONFIG, awayIsHuman: true, pvpTempo: 'tactical' });
    sim.startMatch();
    sim.phase = 'PLAYING';
    sim.ball.ownerId = 'away-8';
    sim.isDrawingAway = true;

    expect(sim.getEffectiveTimeScale(0.05)).toBeCloseTo(0.28, 2);
    // Exhaust the 1.35s per-possession budget -> resumes full 1.0 speed!
    for (let i = 0; i < 40; i++) {
      sim.getEffectiveTimeScale(0.05);
    }
    expect(sim.getEffectiveTimeScale(0.05)).toBeGreaterThan(0.5);

    // Simultaneous PvP penalty shootout lock-in
    sim.startShootout();
    const shotPreview = resolveDrawnStroke(
      sim,
      [
        { x: sim.ball.pos.x, z: 0 },
        { x: HALF_LENGTH + 3, z: -2.4 },
      ],
      'straight',
      { ctrl: false, shift: false },
      'home',
    );
    expect(shotPreview?.type).toBe('SHOOTOUT_SHOT');
    sim.applyDrawAction(shotPreview!, 'home');
    expect(sim.shootout!.kickerLocked).toBe(true);
    expect(sim.shootout!.phase).toBe('AIM'); // waiting for keeper!

    const divePreview = resolveDrawnStroke(
      sim,
      [
        { x: HALF_LENGTH - 0.55, z: 0 },
        { x: HALF_LENGTH - 0.55, z: -2.0 },
      ],
      'straight',
      { ctrl: false, shift: false },
      'away',
    );
    expect(divePreview?.type).toBe('SHOOTOUT_DIVE');
    sim.applyDrawAction(divePreview!, 'away');
    expect(sim.shootout!.phase).toBe('BALL_IN_FLIGHT'); // launched simultaneously!
  });
});
