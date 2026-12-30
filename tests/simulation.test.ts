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

describe('Input resolver (Score!-style freehand drawing)', () => {
  it('classifies pass to teammate, curved shot past goal, off-ball run, and defensive press', () => {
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

    // 1. Pass to teammate
    const passPreview = resolveDrawnStroke(
      sim,
      [
        { x: 26.5, z: 0 },
        { x: 31, z: 6 },
        { x: 36, z: 8 },
      ],
      'auto',
      false,
    );
    expect(passPreview).not.toBeNull();
    expect(['PASS', 'THROUGH_BALL']).toContain(passPreview!.type);
    expect(passPreview!.targetPlayerId).toBe(mate.id);

    // 2. Curved shot crossing opponent goal line (+X)
    const shotPreview = resolveDrawnStroke(
      sim,
      [
        { x: 26.5, z: 0 },
        { x: 40, z: -6 },
        { x: 56, z: -2.2 },
      ],
      'auto',
      false,
    );
    expect(shotPreview).not.toBeNull();
    expect(shotPreview!.type).toBe('SHOT');
    expect(shotPreview!.goalTarget).toBeDefined();
    expect(shotPreview!.goalTarget!.y).toBeGreaterThan(0.3);

    // 3. Off-ball run drawn from winger away from the ball
    const runPreview = resolveDrawnStroke(
      sim,
      [
        { x: 32, z: 22 },
        { x: 38, z: 21 },
        { x: 44, z: 16 },
      ],
      'auto',
      false,
    );
    expect(runPreview).not.toBeNull();
    expect(runPreview!.type).toBe('OFF_BALL_RUN');
    expect(runPreview!.targetPlayerId).toBe(winger.id);

    // 4. Defensive press when away owns the ball
    const awayCarrier = sim.players.find((p) => p.id === 'away-8')!;
    awayCarrier.pos = { x: 0, z: 0 };
    sim.ball.ownerId = awayCarrier.id;
    sim.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
    const homeDef = sim.players.find((p) => p.id === 'home-5')!;
    homeDef.pos = { x: -4, z: 1 };

    const pressPreview = resolveDrawnStroke(
      sim,
      [
        { x: -4, z: 1 },
        { x: -2, z: 0.5 },
        { x: 0, z: 0 },
      ],
      'auto',
      false,
    );
    expect(pressPreview).not.toBeNull();
    expect(['DEFEND_PRESS', 'DEFEND_SLIDE']).toContain(pressPreview!.type);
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
            'auto',
            false,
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
              'auto',
              false,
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
      'auto',
      false,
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
      'auto',
      false,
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
      'auto',
      false,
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
      'auto',
      false,
      'away',
    );
    expect(divePreview?.type).toBe('SHOOTOUT_DIVE');
    sim.applyDrawAction(divePreview!, 'away');
    expect(sim.shootout!.phase).toBe('BALL_IN_FLIGHT'); // launched simultaneously!
  });
});
