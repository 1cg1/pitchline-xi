import type {
  DrawPreview,
  DrawToolMode,
  InputModifiers,
  Mentality,
  PlayerState,
  TeamSide,
  Vec2,
  Vec3,
} from '../types/game';
import {
  BALL_RADIUS,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  HALF_LENGTH,
  HALF_WIDTH,
  PLAYER_BASE_SPEED,
} from './constants';
import {
  clamp,
  dist2,
  getOffsideLineX,
  isPlayerOffside,
  measureStrokeCurve,
  pointToSegment,
  sampleBallTrajectory,
  solveCurvedKick,
} from './physics';
import type { MatchSimulation } from './simulation';

/** Thin out raw pointer samples so paths stay crisp and cheap. */
export function simplifyStroke(points: Vec2[], minStep: number = 0.65): Vec2[] {
  if (points.length <= 2) return points.slice();
  const out: Vec2[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    if (dist2(points[i], out[out.length - 1]) >= minStep) {
      out.push(points[i]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

/**
 * Compute a smart automatic Magnus curve offset when Ctrl / Curve mode is active
 * without a hand-bent drag stroke.
 */
function computeAutoCurve(
  start: Vec2,
  end: Vec2,
  opponents: PlayerState[],
  isShot: boolean,
  attackDir: 1 | -1,
): number {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const L = Math.max(0.5, Math.hypot(dx, dz));
  const rx = -dz / L;
  const rz = dx / L;

  // 1. Bend away from the closest opponent/GK obstructing the chord
  let nearestBlockerDist = isShot ? 4.2 : 3.6;
  let blockerSigned = 0;
  let foundBlocker = false;
  for (const opp of opponents) {
    const seg = pointToSegment(opp.pos, start, end);
    if (seg.t > 0.12 && seg.t < 0.9 && seg.dist < nearestBlockerDist) {
      nearestBlockerDist = seg.dist;
      blockerSigned = seg.signed;
      foundBlocker = true;
    }
  }
  if (foundBlocker) {
    const mag = clamp(L * 0.17, 2.0, 4.8);
    return blockerSigned >= 0 ? -mag : mag;
  }

  // 2. Otherwise apply natural finesse curl
  if (isShot) {
    const desiredZ = Math.abs(end.z) > 0.4 ? Math.sign(end.z) : -Math.sign(start.z || -attackDir);
    const sign = rz * desiredZ >= 0 ? 1 : -1;
    return sign * clamp(L * 0.16, 2.2, 4.4);
  }

  const desiredZ = -Math.sign(start.z || -attackDir);
  const sign = rz * desiredZ >= 0 ? 1 : -1;
  // Avoid unused var warning if rx changes later
  void rx;
  return sign * clamp(L * 0.15, 2.0, 4.2);
}

/**
 * Determine kick curve offset:
 * - Strictly 0 (straight) unless Ctrl / Curve mode is active.
 * - When curved is requested, preserve a deliberate drawn bend or fall back to smart auto-curl.
 */
function resolveCurveOffset(
  wantCurve: boolean,
  rawPoints: Vec2[],
  anchorPos: Vec2,
  endPt: Vec2,
  opponents: PlayerState[],
  isShot: boolean,
  attackDir: 1 | -1,
): number {
  if (!wantCurve) return 0;

  if (
    rawPoints.length >= 2 &&
    dist2(rawPoints[0], rawPoints[rawPoints.length - 1]) >= 1.8
  ) {
    const curvePts = dist2(rawPoints[0], anchorPos) > 4.5 ? [anchorPos, ...rawPoints] : rawPoints;
    const measured = measureStrokeCurve(curvePts);
    if (Math.abs(measured.curveOffset) >= 0.75) {
      return measured.curveOffset;
    }
  }

  return computeAutoCurve(anchorPos, endPt, opponents, isShot, attackDir);
}

/**
 * Check if a trajectory from start -> end with curveOffset crosses the opponent
 * goal line (x = goalX). Returns intersection z, approximate overshoot distance beyond goal line,
 * and whether the stroke aims clearly toward goal.
 */
function intersectCurveWithGoalLine(
  start: Vec2,
  end: Vec2,
  curveOffset: number,
  goalX: number,
  attackDir: 1 | -1,
): { crosses: boolean; zAtGoal: number; overshoot: number; shotDist: number } {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const L = Math.hypot(dx, dz);
  const shotDist = Math.hypot(goalX - start.x, -start.z);

  if (L < 2.2 || (end.x - start.x) * attackDir <= 0.5) {
    return { crosses: false, zAtGoal: 0, overshoot: 0, shotDist };
  }

  // Only detect shots within realistic shooting range (<= 42m)
  if (shotDist > 42) {
    return { crosses: false, zAtGoal: 0, overshoot: 0, shotDist };
  }

  const ux = dx / L;
  const uz = dz / L;
  const rx = -uz;
  const rz = ux;

  // Parametric curve: C(t) = S + t*(E-S) + 4*t*(1-t)*curveOffset*R
  const sampleAt = (t: number): Vec2 => {
    const bow = 4 * t * (1 - t) * curveOffset;
    return {
      x: start.x + t * dx + bow * rx,
      z: start.z + t * dz + bow * rz,
    };
  };

  // First check direct crossing of goalX for t in [0.1, 1.0]
  let prev = sampleAt(0);
  for (let i = 1; i <= 24; i++) {
    const t = i / 24;
    const cur = sampleAt(t);
    const pastPrev = (prev.x - goalX) * attackDir;
    const pastCur = (cur.x - goalX) * attackDir;
    if (pastPrev <= 0 && pastCur >= 0) {
      const f = Math.abs(pastCur - pastPrev) > 1e-5 ? -pastPrev / (pastCur - pastPrev) : 0;
      const zAtGoal = prev.z + f * (cur.z - prev.z);
      if (Math.abs(zAtGoal) <= GOAL_HALF_WIDTH + 3.6) {
        const overshoot = Math.max(0, (end.x - goalX) * attackDir);
        return { crosses: true, zAtGoal, overshoot, shotDist };
      }
    }
    prev = cur;
  }

  // Second check: user ended just short of the goal line (within 4.5m) pointing right into goal
  const distToLine = (goalX - end.x) * attackDir;
  if (distToLine > 0 && distToLine < 4.5) {
    const tanX = dx - 4 * curveOffset * rx;
    const tanZ = dz - 4 * curveOffset * rz;
    if (tanX * attackDir > 0.2) {
      const extT = (goalX - end.x) / tanX;
      const zProj = end.z + extT * tanZ;
      if (Math.abs(zProj) <= GOAL_HALF_WIDTH + 2.4 && extT < 0.85) {
        return { crosses: true, zAtGoal: zProj, overshoot: 1.5, shotDist };
      }
    }
  }

  return { crosses: false, zAtGoal: 0, overshoot: 0, shotDist };
}

/** Find the best teammate to receive a pass/through-ball near the clicked endpoint. */
function findBestReceiver(
  teammates: PlayerState[],
  carrierId: string,
  start: Vec2,
  end: Vec2,
  curveOffset: number,
  isLoft: boolean,
): { player: PlayerState | null; interceptPoint: Vec2; distScore: number } {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const L = Math.max(0.5, Math.hypot(dx, dz));
  const rx = -dz / L;
  const rz = dx / L;
  const midCurve: Vec2 = {
    x: start.x + dx * 0.55 + curveOffset * 0.9 * rx,
    z: start.z + dz * 0.55 + curveOffset * 0.9 * rz,
  };

  let bestPlayer: PlayerState | null = null;
  let bestScore = Infinity;
  let bestIntercept: Vec2 = { x: end.x, z: end.z };

  for (const mate of teammates) {
    if (mate.id === carrierId) continue;

    const dEnd = dist2(mate.pos, end);
    const segDist = Math.min(
      pointToSegment(mate.pos, start, midCurve).dist,
      pointToSegment(mate.pos, midCurve, end).dist,
    );

    const maxAcceptDist = isLoft ? 19.0 : 14.5;
    if (dEnd > maxAcceptDist && segDist > 7.0) continue;

    const score = dEnd * 0.78 + segDist * 0.45;
    if (score < bestScore) {
      bestScore = score;
      bestPlayer = mate;
      // Only blend magnetically if clicking right on top of the teammate;
      // otherwise send the ball strictly to the exact click point for them to run onto.
      if (dEnd < 2.2) {
        bestIntercept = {
          x: mate.pos.x * 0.45 + end.x * 0.55,
          z: mate.pos.z * 0.45 + end.z * 0.55,
        };
      } else {
        bestIntercept = { x: end.x, z: end.z };
      }
    }
  }

  return { player: bestPlayer, interceptPoint: bestIntercept, distScore: bestScore };
}

/** Main entry: convert a pitch-space click or stroke into a typed tactical preview. */
export function resolveDrawnStroke(
  sim: MatchSimulation,
  rawPointsInput: Vec2[],
  toolMode: DrawToolMode,
  modifiers: InputModifiers,
  localSide: TeamSide = 'home',
  defensiveMode: Mentality = 'balanced',
): DrawPreview | null {
  if (rawPointsInput.length === 0) return null;
  const rawPoints = simplifyStroke(rawPointsInput, 0.55);
  const firstPt = rawPoints[0];
  const lastPt = rawPoints[rawPoints.length - 1];
  const stroke = measureStrokeCurve(rawPoints);

  const wantCurve = modifiers.ctrl || toolMode === 'curve';
  const wantLoft = modifiers.shift || toolMode === 'loft';

  const ownPlayers = localSide === 'home' ? sim.homePlayers : sim.awayPlayers;
  const oppPlayers = localSide === 'home' ? sim.awayPlayers : sim.homePlayers;
  const attackDir = sim.getAttackDir(localSide);
  const oppGoalX = HALF_LENGTH * attackDir;

  // --- Penalty Shootout Resolution (always staged at +HALF_LENGTH goal) ---
  if (sim.phase === 'SHOOTOUT' && sim.shootout && sim.shootout.phase === 'AIM') {
    const soGoalX = HALF_LENGTH;
    if (sim.shootout.turnSide === localSide) {
      const startPos = { x: sim.ball.pos.x, z: sim.ball.pos.z };
      if (dist2(startPos, lastPt) < 2.0 || lastPt.x - startPos.x <= 1.5) return null;

      const curveOffset = resolveCurveOffset(
        wantCurve,
        rawPoints,
        startPos,
        lastPt,
        oppPlayers,
        true,
        1,
      );
      const goalHit = intersectCurveWithGoalLine(
        startPos,
        lastPt,
        curveOffset,
        soGoalX,
        1,
      );
      const zTarget = clamp(
        goalHit.crosses ? goalHit.zAtGoal : (lastPt.z - startPos.z) * 0.85,
        -GOAL_HALF_WIDTH - 1.2,
        GOAL_HALF_WIDTH + 1.2,
      );
      const targetY = wantLoft
        ? clamp(1.92 + Math.max(0, lastPt.x - soGoalX - 2) * 0.08, 1.72, 2.52)
        : wantCurve
          ? 0.50
          : 0.36;
      const isOverBar = targetY > GOAL_HEIGHT + 0.05;
      const goalTarget: Vec3 = { x: soGoalX, y: targetY, z: zTarget };
      const solved = solveCurvedKick(
        { x: startPos.x, y: BALL_RADIUS, z: startPos.z },
        { x: soGoalX, z: zTarget },
        curveOffset,
        'shot',
        targetY,
      );
      const sampledArc = sampleBallTrajectory(
        { x: startPos.x, y: BALL_RADIUS, z: startPos.z },
        solved,
        28,
      );
      const label = isOverBar
        ? 'PENALTY · HIGH'
        : wantCurve && wantLoft
          ? 'CURVED AIR PENALTY'
          : wantLoft
            ? 'AIR PENALTY'
            : wantCurve
              ? 'CURVED PENALTY'
              : 'LOW DRIVEN PENALTY';
      const subLabel = wantLoft
        ? 'TOP CORNER'
        : wantCurve
          ? 'FINESSE DRIVE'
          : 'STRAIGHT LOW';
      return {
        type: 'SHOOTOUT_SHOT',
        start: startPos,
        end: { x: soGoalX, z: zTarget },
        curveOffset,
        rawPath: rawPoints,
        sampledArc,
        flightTime: solved.flightTime,
        goalTarget,
        isOverBar,
        actorId: sim.shootout.takerId,
        label,
        subLabel,
        kickKind: 'shot',
        targetY,
      };
    } else {
      // Defending as GK in shootout: single click or swipe dives left, center, or right
      const gk = sim.getPlayerById(sim.shootout.keeperId);
      if (!gk) return null;
      const dz = clamp(lastPt.z - gk.pos.z, -GOAL_HALF_WIDTH, GOAL_HALF_WIDTH);
      const dy = wantLoft ? 1.85 : 0.85;
      const target: Vec2 = { x: gk.pos.x, z: dz };
      return {
        type: 'SHOOTOUT_DIVE',
        start: { ...gk.pos },
        end: target,
        curveOffset: 0,
        rawPath: rawPoints,
        sampledArc: [
          { x: gk.pos.x, y: 0.9, z: gk.pos.z },
          { x: gk.pos.x, y: dy, z: dz },
        ],
        flightTime: 0.38,
        actorId: gk.id,
        label: Math.abs(dz) < 1.1 ? 'HOLD CENTER' : dz > 0 ? 'DIVE LEFT' : 'DIVE RIGHT',
        subLabel: wantLoft ? 'HIGH SAVE' : 'LOW SAVE',
        targetY: dy,
      };
    }
  }

  // Determine who controls or is receiving the ball for localSide
  const owner = sim.ball.ownerId ? sim.getPlayerById(sim.ball.ownerId) : null;
  const intended =
    sim.ball.ownerId === null &&
    sim.ball.intendedReceiverId &&
    sim.ball.passInProgress
      ? sim.getPlayerById(sim.ball.intendedReceiverId)
      : null;

  const isPlayerInControl =
    (owner !== null && owner.side === localSide) ||
    (sim.phase === 'SET_PIECE' && sim.setPiece?.side === localSide);

  const isOneTouchWindow =
    !isPlayerInControl && intended !== null && intended.side === localSide && sim.ball.pos.y < 3.6;

  const isFreeBallOwnClosest = (() => {
    if (owner !== null || sim.phase === 'SET_PIECE') return false;
    let bestOwn = Infinity;
    let bestOpp = Infinity;
    for (const p of ownPlayers) bestOwn = Math.min(bestOwn, dist2(p.pos, sim.ball.pos));
    for (const p of oppPlayers) bestOpp = Math.min(bestOpp, dist2(p.pos, sim.ball.pos));
    return bestOwn < bestOpp - 0.5 && bestOwn < 9.0;
  })();

  // --- Attacking / In-Possession (or One-Touch Queuing) ---
  if (isPlayerInControl || isOneTouchWindow || isFreeBallOwnClosest) {
    const carrier =
      owner && owner.side === localSide
        ? owner
        : isOneTouchWindow && intended
          ? intended
          : sim.phase === 'SET_PIECE' && sim.setPiece?.takerId
            ? sim.getPlayerById(sim.setPiece.takerId)
            : ownPlayers.reduce((best, p) =>
                dist2(p.pos, sim.ball.pos) < dist2(best.pos, sim.ball.pos) ? p : best,
              );

    if (!carrier) return null;

    const anchorPos: Vec2 = isOneTouchWindow
      ? {
          x: carrier.pos.x + carrier.vel.x * 0.25,
          z: carrier.pos.z + carrier.vel.z * 0.25,
        }
      : { x: sim.ball.pos.x, z: sim.ball.pos.z };

    // 1. Deliberate drag starting directly on an OFF-THE-BALL teammate commands a run
    const distFromBall = dist2(firstPt, anchorPos);
    const distFromCarrier = dist2(firstPt, carrier.pos);
    if (
      sim.phase === 'PLAYING' &&
      !wantCurve &&
      !wantLoft &&
      toolMode === 'straight' &&
      rawPoints.length >= 2 &&
      stroke.length >= 3.0 &&
      distFromBall > 3.5 &&
      distFromCarrier > 3.5
    ) {
      let runMate: PlayerState | null = null;
      let bestMateD = 2.4;
      for (const mate of ownPlayers) {
        if (mate.id === carrier.id || mate.role === 'GK') continue;
        const d = dist2(firstPt, mate.pos);
        if (d < bestMateD) {
          bestMateD = d;
          runMate = mate;
        }
      }
      if (runMate) {
        const clampedPath = rawPoints.map((pt) => ({
          x: clamp(pt.x, -HALF_LENGTH + 1.5, HALF_LENGTH - 1.5),
          z: clamp(pt.z, -HALF_WIDTH + 1.5, HALF_WIDTH - 1.5),
        }));
        const arc = clampedPath.map((pt) => ({ x: pt.x, y: 0.14, z: pt.z }));
        return {
          type: 'OFF_BALL_RUN',
          start: { ...runMate.pos },
          end: clampedPath[clampedPath.length - 1],
          curveOffset: stroke.curveOffset,
          rawPath: clampedPath,
          sampledArc: arc,
          flightTime: stroke.length / PLAYER_BASE_SPEED,
          targetPlayerId: runMate.id,
          targetPlayerNumber: runMate.number,
          actorId: runMate.id,
          label: `RUN → #${runMate.number} ${runMate.name.split(' ').pop() ?? ''}`.trim(),
        };
      }
    }

    // Symmetric clamping so shooting into -X goal works identically to +X goal
    const endClamped: Vec2 = {
      x: clamp(lastPt.x, -HALF_LENGTH - 12, HALF_LENGTH + 12),
      z: clamp(lastPt.z, -HALF_WIDTH - 2, HALF_WIDTH + 2),
    };
    const totalLen = dist2(anchorPos, endClamped);
    if (totalLen < 1.2) return null;

    const isCornerOrGK =
      sim.phase === 'SET_PIECE' &&
      (sim.setPiece?.type === 'CORNER' || sim.setPiece?.type === 'GOAL_KICK');

    // 2. Shot detection (straight low driven by default; Shift = air; Ctrl = curved)
    if (!isCornerOrGK) {
      const shotCurve = resolveCurveOffset(
        wantCurve,
        rawPoints,
        anchorPos,
        endClamped,
        oppPlayers,
        true,
        attackDir,
      );
      const goalHit = intersectCurveWithGoalLine(
        anchorPos,
        endClamped,
        shotCurve,
        oppGoalX,
        attackDir,
      );
      const shotDist = goalHit.shotDist;
      const clickedGoalMouth =
        shotDist <= 42 &&
        (endClamped.x - anchorPos.x) * attackDir > 1.0 &&
        (endClamped.x - oppGoalX) * attackDir >= -4.2 &&
        Math.abs(endClamped.z) <= GOAL_HALF_WIDTH + 2.8;

      const isTapInPassToMate =
        (oppGoalX - endClamped.x) * attackDir > 1.2 &&
        ownPlayers.some((mate) => mate.id !== carrier.id && dist2(mate.pos, endClamped) < 2.4);

      if ((goalHit.crosses || clickedGoalMouth) && !isTapInPassToMate) {
        const rawZ = goalHit.crosses ? goalHit.zAtGoal : endClamped.z;
        const zGoal = clamp(rawZ, -GOAL_HALF_WIDTH - 2.2, GOAL_HALF_WIDTH + 2.2);
        const overshoot = goalHit.crosses
          ? goalHit.overshoot
          : Math.max(0, (endClamped.x - oppGoalX) * attackDir);

        let targetY: number;
        if (wantLoft) {
          targetY =
            overshoot > 10
              ? clamp(2.52 + (overshoot - 10) * 0.2, 2.52, 3.15)
              : clamp(1.92 + Math.max(0, overshoot - 3.5) * 0.09, 1.82, 2.52);
        } else {
          targetY = wantCurve ? 0.52 : 0.36;
        }

        const isOverBar = targetY > GOAL_HEIGHT + 0.04;
        const solved = solveCurvedKick(
          {
            x: anchorPos.x,
            y: isOneTouchWindow ? Math.max(sim.ball.pos.y, 0.35) : BALL_RADIUS,
            z: anchorPos.z,
          },
          { x: oppGoalX, z: zGoal },
          shotCurve,
          'shot',
          targetY,
        );
        const sampledArc = sampleBallTrajectory(
          { x: anchorPos.x, y: BALL_RADIUS, z: anchorPos.z },
          solved,
          28,
        );
        const isTopBins = !isOverBar && targetY > 1.78 && Math.abs(zGoal) > 2.35;
        const label = isOverBar
          ? 'HIGH!'
          : wantCurve && wantLoft
            ? 'CURVED AIR SHOT'
            : wantLoft
              ? 'AIR SHOT'
              : wantCurve
                ? 'CURVED SHOT'
                : 'LOW DRIVEN SHOT';
        const subLabel = isOverBar
          ? 'OVER THE BAR'
          : isTopBins
            ? 'TOP BINS!'
            : isOneTouchWindow
              ? 'ONE-TOUCH VOLLEY'
              : wantCurve && wantLoft
                ? `${Math.round(shotDist)}m CURLED AIR`
                : wantLoft
                  ? `${Math.round(shotDist)}m IN THE AIR`
                  : wantCurve
                    ? `${Math.round(shotDist)}m CURLER`
                    : `${Math.round(shotDist)}m LOW DRIVE`;
        return {
          type: 'SHOT',
          start: anchorPos,
          end: { x: oppGoalX, z: zGoal },
          curveOffset: shotCurve,
          rawPath: rawPoints,
          sampledArc,
          flightTime: solved.flightTime,
          goalTarget: { x: oppGoalX, y: targetY, z: zGoal },
          isOverBar,
          isOneTouch: isOneTouchWindow,
          actorId: carrier.id,
          label,
          subLabel,
          kickKind: 'shot',
          targetY,
        };
      }
    }

    // 4. Pass / Through-Ball / Curved Pass / Lobbed Pass (strictly modifier-controlled)
    const passEnd: Vec2 = {
      x: clamp(endClamped.x, -HALF_LENGTH + 1.0, HALF_LENGTH - 1.0),
      z: clamp(endClamped.z, -HALF_WIDTH + 1.0, HALF_WIDTH - 1.0),
    };
    const isLoft = wantLoft;
    const passCurve = resolveCurveOffset(
      wantCurve,
      rawPoints,
      anchorPos,
      passEnd,
      oppPlayers,
      false,
      attackDir,
    );

    const rec = findBestReceiver(
      ownPlayers,
      carrier.id,
      anchorPos,
      passEnd,
      passCurve,
      isLoft,
    );

    const targetPt = rec.player ? rec.interceptPoint : passEnd;
    const isThrough =
      !!rec.player &&
      dist2(rec.player.pos, targetPt) > 3.6 &&
      (targetPt.x - rec.player.pos.x) * attackDir > 1.2;

    const kickKind = isLoft ? 'loft' : 'ground';
    const solved = solveCurvedKick(
      { x: anchorPos.x, y: BALL_RADIUS, z: anchorPos.z },
      targetPt,
      passCurve,
      kickKind,
      isLoft ? 0.5 : BALL_RADIUS,
    );
    const sampledArc = sampleBallTrajectory(
      { x: anchorPos.x, y: BALL_RADIUS, z: anchorPos.z },
      solved,
      28,
    );

    const offsideLineX = getOffsideLineX(sim.players, localSide, attackDir, anchorPos.x);
    const isOffsideWarning =
      sim.config.offsideEnabled &&
      sim.phase === 'PLAYING' &&
      !isCornerOrGK &&
      rec.player !== null &&
      isPlayerOffside(rec.player, offsideLineX, attackDir);

    const actionType = isLoft ? 'LOFT' : isThrough ? 'THROUGH_BALL' : 'PASS';
    const isCross =
      isLoft &&
      Math.abs(anchorPos.z) > 16 &&
      anchorPos.x * attackDir > HALF_LENGTH - 24 &&
      targetPt.x * attackDir > HALF_LENGTH - 20 &&
      Math.abs(targetPt.z) < 14;

    const label =
      isCornerOrGK && sim.setPiece?.type === 'CORNER' && isLoft
        ? wantCurve
          ? 'WHIPPED CORNER'
          : 'CORNER CROSS'
        : isCross
          ? wantCurve
            ? 'WHIPPED CROSS'
            : 'LOBBED CROSS'
          : isLoft && wantCurve
            ? 'CURVED LOB'
            : isLoft
              ? 'LOBBED PASS'
              : wantCurve
                ? 'CURVED PASS'
                : isThrough
                  ? 'THROUGH BALL'
                  : 'GROUND PASS';

    const subLabel = isOffsideWarning
      ? 'OFFSIDE!'
      : rec.player
        ? `${isOneTouchWindow ? '1-TOUCH ' : ''}→ #${rec.player.number}`
        : 'SPACE PASS';

    return {
      type: actionType,
      start: anchorPos,
      end: targetPt,
      curveOffset: passCurve,
      rawPath: rawPoints,
      sampledArc,
      flightTime: solved.flightTime,
      targetPlayerId: rec.player?.id,
      targetPlayerNumber: rec.player?.number,
      interceptPoint: rec.player ? targetPt : undefined,
      isOffsideWarning,
      isOneTouch: isOneTouchWindow,
      actorId: carrier.id,
      label,
      subLabel,
      kickKind,
      targetY: isLoft ? 0.5 : BALL_RADIUS,
    };
  }

  // --- Revamped Defending (AI Auto + Click Player to Control w/ WASD + Ctrl Press / Shift Cover) ---
  const wantPress = modifiers.ctrl || defensiveMode === 'high-press';
  const wantCover = !wantPress && (modifiers.shift || defensiveMode === 'low-block');
  const nonGkOwn = ownPlayers.filter((p) => p.role !== 'GK');
  if (nonGkOwn.length === 0) return null;

  if (!wantPress && !wantCover) {
    let clickedDef: PlayerState | null = null;
    let bestDefD = 3.8;
    for (const p of nonGkOwn) {
      const d = dist2(lastPt, p.pos);
      if (d < bestDefD) {
        bestDefD = d;
        clickedDef = p;
      }
    }
    if (!clickedDef) return null;
    const currentlySelected =
      localSide === 'home' ? sim.selectedDefenderHomeId : sim.selectedDefenderAwayId;
    const isRelease = clickedDef.id === currentlySelected;
    return {
      type: 'DEFEND_SELECT',
      start: { ...clickedDef.pos },
      end: { ...clickedDef.pos },
      curveOffset: 0,
      rawPath: [],
      sampledArc: [],
      flightTime: 0,
      actorId: clickedDef.id,
      targetPlayerId: isRelease ? undefined : clickedDef.id,
      label: isRelease ? `RELEASE #${clickedDef.number}` : `CONTROL #${clickedDef.number}`,
      subLabel: isRelease ? 'RETURN TO AI AUTO' : 'CLICK + WASD TO MOVE',
    };
  }

  const carrier =
    owner ??
    oppPlayers.reduce((best, p) =>
      dist2(p.pos, sim.ball.pos) < dist2(best.pos, sim.ball.pos) ? p : best,
    );

  if (wantPress) {
    let targetOpp: PlayerState = carrier;
    let bestOppD = 4.5;
    for (const opp of oppPlayers) {
      if (opp.role === 'GK') continue;
      const d = dist2(lastPt, opp.pos);
      if (d < bestOppD) {
        bestOppD = d;
        targetOpp = opp;
      }
    }
    const defender = nonGkOwn.reduce((best, p) =>
      dist2(p.pos, targetOpp.pos) < dist2(best.pos, targetOpp.pos) ? p : best,
    );
    return {
      type: 'DEFEND_PRESS',
      start: { ...defender.pos },
      end: { ...targetOpp.pos },
      curveOffset: 0,
      rawPath: [{ ...defender.pos }, { ...targetOpp.pos }],
      sampledArc: [
        { x: defender.pos.x, y: 0.14, z: defender.pos.z },
        { x: targetOpp.pos.x, y: 0.14, z: targetOpp.pos.z },
      ],
      flightTime: 0.45,
      targetPlayerId: targetOpp.id,
      actorId: defender.id,
      label: `PRESS #${defender.number}`,
      subLabel: targetOpp.id === carrier.id ? 'CLOSE DOWN BALL' : `PRESS #${targetOpp.number}`,
    };
  }

  // Cover / Mark (Shift)
  const endClamped: Vec2 = {
    x: clamp(lastPt.x, -HALF_LENGTH + 1.0, HALF_LENGTH - 1.0),
    z: clamp(lastPt.z, -HALF_WIDTH + 1.0, HALF_WIDTH - 1.0),
  };
  let markTarget: PlayerState | null = null;
  let bestOppD = 4.0;
  for (const opp of oppPlayers) {
    if (opp.role === 'GK') continue;
    const d = dist2(endClamped, opp.pos);
    if (d < bestOppD) {
      bestOppD = d;
      markTarget = opp;
    }
  }
  const defender = nonGkOwn.reduce((best, p) =>
    dist2(p.pos, endClamped) < dist2(best.pos, endClamped) ? p : best,
  );
  return {
    type: 'DEFEND_MARK',
    start: { ...defender.pos },
    end: endClamped,
    curveOffset: 0,
    rawPath: [{ ...defender.pos }, endClamped],
    sampledArc: [
      { x: defender.pos.x, y: 0.14, z: defender.pos.z },
      { x: endClamped.x, y: 0.14, z: endClamped.z },
    ],
    flightTime: Math.max(0.25, dist2(defender.pos, endClamped) / PLAYER_BASE_SPEED),
    targetPlayerId: markTarget?.id,
    actorId: defender.id,
    label: markTarget ? `COVER #${markTarget.number}` : 'COVER ZONE',
    subLabel: `#${defender.number} HOLDS SHAPE`,
  };
}
