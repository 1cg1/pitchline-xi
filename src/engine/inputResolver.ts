import type {
  DrawPreview,
  DrawToolMode,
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
 * Check if a curved trajectory from start -> end with curveOffset crosses the opponent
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

  if (L < 3.2 || (end.x - start.x) * attackDir <= 0.5) {
    return { crosses: false, zAtGoal: 0, overshoot: 0, shotDist };
  }

  // Only detect shots within realistic shooting range (<= 40m)
  if (shotDist > 40) {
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

  // Second check: user ended just short of the goal line (within 4m) pointing right into goal
  const distToLine = (goalX - end.x) * attackDir;
  if (distToLine > 0 && distToLine < 4.5) {
    // Extend tangent at t=1 straight to goal line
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

/** Find the best teammate to receive a drawn pass/through-ball. */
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

    // Prefer teammates near the endpoint; allow generous radius for through-balls!
    const maxAcceptDist = isLoft ? 19.0 : 14.5;
    if (dEnd > maxAcceptDist && segDist > 7.0) continue;

    // Score favors endpoint closeness while rewarding teammates who can run onto a through-ball
    const score = dEnd * 0.78 + segDist * 0.45;
    if (score < bestScore) {
      bestScore = score;
      bestPlayer = mate;
      // Blend intercept slightly toward teammate if they are right beside the line,
      // otherwise let them sprint onto the drawn endpoint (through-ball feel!).
      if (dEnd < 3.4) {
        bestIntercept = {
          x: mate.pos.x * 0.55 + end.x * 0.45,
          z: mate.pos.z * 0.55 + end.z * 0.45,
        };
      } else {
        bestIntercept = { x: end.x, z: end.z };
      }
    }
  }

  return { player: bestPlayer, interceptPoint: bestIntercept, distScore: bestScore };
}

/** Main entry: convert a freehand pitch-space stroke into a typed tactical preview. */
export function resolveDrawnStroke(
  sim: MatchSimulation,
  rawPointsInput: Vec2[],
  toolMode: DrawToolMode,
  forceLoftKey: boolean,
  localSide: TeamSide = 'home',
): DrawPreview | null {
  if (rawPointsInput.length === 0) return null;
  const rawPoints = simplifyStroke(rawPointsInput, 0.55);
  const firstPt = rawPoints[0];
  const lastPt = rawPoints[rawPoints.length - 1];
  const stroke = measureStrokeCurve(rawPoints);

  const ownPlayers = localSide === 'home' ? sim.homePlayers : sim.awayPlayers;
  const oppPlayers = localSide === 'home' ? sim.awayPlayers : sim.homePlayers;
  const attackDir = sim.getAttackDir(localSide);
  const oppGoalX = HALF_LENGTH * attackDir;

  // --- Penalty Shootout Resolution (always staged at +HALF_LENGTH goal) ---
  if (sim.phase === 'SHOOTOUT' && sim.shootout && sim.shootout.phase === 'AIM') {
    const soGoalX = HALF_LENGTH;
    if (sim.shootout.turnSide === localSide) {
      if (stroke.length < 2.2) return null;
      const startPos = { x: sim.ball.pos.x, z: sim.ball.pos.z };
      const goalHit = intersectCurveWithGoalLine(
        startPos,
        lastPt,
        stroke.curveOffset,
        soGoalX,
        1,
      );
      const zTarget = clamp(goalHit.crosses ? goalHit.zAtGoal : (lastPt.z - startPos.z) * 0.85, -GOAL_HALF_WIDTH - 1.2, GOAL_HALF_WIDTH + 1.2);
      const overshoot = Math.max(0, lastPt.x - soGoalX);
      const targetY = clamp(0.32 + overshoot * 0.22 + Math.max(0, stroke.length - 13) * 0.08, 0.3, 3.05);
      const isOverBar = targetY > GOAL_HEIGHT + 0.05;
      const goalTarget: Vec3 = { x: soGoalX, y: targetY, z: zTarget };
      const solved = solveCurvedKick(
        { x: startPos.x, y: BALL_RADIUS, z: startPos.z },
        { x: soGoalX, z: zTarget },
        stroke.curveOffset,
        'shot',
        targetY,
      );
      const sampledArc = sampleBallTrajectory(
        { x: startPos.x, y: BALL_RADIUS, z: startPos.z },
        solved,
        28,
      );
      return {
        type: 'SHOOTOUT_SHOT',
        start: startPos,
        end: { x: soGoalX, z: zTarget },
        curveOffset: stroke.curveOffset,
        rawPath: rawPoints,
        sampledArc,
        flightTime: solved.flightTime,
        goalTarget,
        isOverBar,
        actorId: sim.shootout.takerId,
        label: isOverBar ? 'PENALTY · HIGH' : Math.abs(stroke.curveOffset) > 1.8 ? 'CURVED PENALTY' : 'PENALTY SHOT',
        subLabel: targetY > 1.9 ? 'TOP CORNER' : 'LOW DRIVE',
        kickKind: 'shot',
        targetY,
      };
    } else {
      // Defending as GK in shootout: map swipe direction to dive point
      const gk = sim.getPlayerById(sim.shootout.keeperId);
      if (!gk || stroke.length < 0.8) return null;
      const dz = clamp(lastPt.z - gk.pos.z, -GOAL_HALF_WIDTH, GOAL_HALF_WIDTH);
      const dy = clamp(0.45 + Math.abs(lastPt.x - gk.pos.x) * 0.35, 0.45, 2.2);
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

    // 1. Check if player drew starting from an OFF-THE-BALL teammate to order a run!
    const distFromBall = dist2(firstPt, anchorPos);
    const distFromCarrier = dist2(firstPt, carrier.pos);
    if (sim.phase === 'PLAYING' && distFromBall > 3.2 && distFromCarrier > 3.2) {
      let runMate: PlayerState | null = null;
      let bestMateD = 3.2;
      for (const mate of ownPlayers) {
        if (mate.id === carrier.id || mate.role === 'GK') continue;
        const d = dist2(firstPt, mate.pos);
        if (d < bestMateD) {
          bestMateD = d;
          runMate = mate;
        }
      }
      if (runMate && stroke.length >= 2.0) {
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

    // Minimal stroke threshold for kicks/dribbles
    if (stroke.length < 1.8) return null;

    // Anchor stroke start to the ball / carrier (Score! feel: drag from near ball OR anywhere toward target)
    const endClamped: Vec2 = {
      x: clamp(lastPt.x, -HALF_LENGTH + 0.8, HALF_LENGTH + 12),
      z: clamp(lastPt.z, -HALF_WIDTH - 2, HALF_WIDTH + 2),
    };
    const measuredEndX = endClamped.x;
    const measuredEndZ = endClamped.z;
    const totalLen = Math.hypot(measuredEndX - anchorPos.x, measuredEndZ - anchorPos.z);
    if (totalLen < 1.8) return null;

    // Allow curve relative to anchor -> end
    const curveOffset = stroke.curveOffset;
    const isCornerOrGK =
      sim.phase === 'SET_PIECE' &&
      (sim.setPiece?.type === 'CORNER' || sim.setPiece?.type === 'GOAL_KICK');
    const isLoftForced = toolMode === 'loft' || forceLoftKey || isCornerOrGK;

    // 2. Check SHOT detection (unless explicitly in dribble mode)
    if (toolMode !== 'dribble' && !isCornerOrGK) {
      const goalHit = intersectCurveWithGoalLine(
        anchorPos,
        endClamped,
        curveOffset,
        oppGoalX,
        attackDir,
      );
      if (goalHit.crosses) {
        const zGoal = clamp(goalHit.zAtGoal, -GOAL_HALF_WIDTH - 2.2, GOAL_HALF_WIDTH + 2.2);
        // Overshoot past goal line controls shot height!
        const targetY = clamp(
          0.35 + goalHit.overshoot * 0.24 + (isLoftForced ? 0.95 : 0),
          0.28,
          3.25,
        );
        const isOverBar = targetY > GOAL_HEIGHT + 0.04;
        const solved = solveCurvedKick(
          { x: anchorPos.x, y: isOneTouchWindow ? Math.max(sim.ball.pos.y, 0.35) : BALL_RADIUS, z: anchorPos.z },
          { x: oppGoalX, z: zGoal },
          curveOffset,
          'shot',
          targetY,
        );
        const sampledArc = sampleBallTrajectory(
          { x: anchorPos.x, y: BALL_RADIUS, z: anchorPos.z },
          solved,
          28,
        );
        const isTopBins = !isOverBar && targetY > 1.78 && Math.abs(zGoal) > 2.35;
        const subLabel = isOverBar
          ? 'OVER THE BAR'
          : isTopBins
            ? 'TOP BINS!'
            : isOneTouchWindow
              ? 'ONE-TOUCH VOLLEY'
              : Math.abs(curveOffset) > 2.0
                ? `${Math.round(goalHit.shotDist)}m CURLER`
                : `${Math.round(goalHit.shotDist)}m STRIKE`;
        return {
          type: 'SHOT',
          start: anchorPos,
          end: { x: oppGoalX, z: zGoal },
          curveOffset,
          rawPath: rawPoints,
          sampledArc,
          flightTime: solved.flightTime,
          goalTarget: { x: oppGoalX, y: targetY, z: zGoal },
          isOverBar,
          isOneTouch: isOneTouchWindow,
          actorId: carrier.id,
          label: isOverBar ? 'HIGH!' : Math.abs(curveOffset) > 1.8 ? 'CURVED SHOT' : 'SHOT',
          subLabel,
          kickKind: 'shot',
          targetY,
        };
      }
    }

    // Clamp pitch end point for passes & dribbles
    const passEnd: Vec2 = {
      x: clamp(endClamped.x, -HALF_LENGTH + 1.0, HALF_LENGTH - 1.0),
      z: clamp(endClamped.z, -HALF_WIDTH + 1.0, HALF_WIDTH - 1.0),
    };
    const passLen = dist2(anchorPos, passEnd);

    // 3. Check best teammate receiver
    const rec = findBestReceiver(
      ownPlayers,
      carrier.id,
      anchorPos,
      passEnd,
      curveOffset,
      isLoftForced || passLen > 28,
    );

    // 4. Dribble detection
    const canDribble = sim.phase === 'PLAYING' && !isOneTouchWindow;
    const isShortOpenCarry =
      canDribble &&
      !isLoftForced &&
      passLen >= 2.0 &&
      passLen <= 15.5 &&
      (!rec.player || dist2(rec.player.pos, passEnd) > 4.2);

    if (canDribble && (toolMode === 'dribble' || isShortOpenCarry)) {
      const dribblePath: Vec2[] = rawPoints.map((pt) => ({
        x: clamp(pt.x, -HALF_LENGTH + 1.2, HALF_LENGTH - 1.2),
        z: clamp(pt.z, -HALF_WIDTH + 1.2, HALF_WIDTH - 1.2),
      }));
      // Ensure path begins cleanly near the carrier
      if (dist2(dribblePath[0], carrier.pos) > 1.8) {
        dribblePath.unshift({ ...carrier.pos });
      }
      const arc = dribblePath.map((p) => ({ x: p.x, y: 0.14, z: p.z }));
      return {
        type: 'DRIBBLE',
        start: anchorPos,
        end: dribblePath[dribblePath.length - 1],
        curveOffset,
        rawPath: dribblePath,
        sampledArc: arc,
        flightTime: passLen / (PLAYER_BASE_SPEED * 0.9),
        actorId: carrier.id,
        label: 'DRIBBLE',
        subLabel: `#${carrier.number} CARRY`,
      };
    }

    // 5. Pass / Through-Ball / Lofted Pass / Cross
    const isLoft = isLoftForced || passLen > 28;
    const targetPt = rec.player ? rec.interceptPoint : passEnd;
    const isThrough =
      !!rec.player &&
      dist2(rec.player.pos, targetPt) > 3.6 &&
      (targetPt.x - rec.player.pos.x) * attackDir > 1.2;

    const kickKind = isLoft ? 'loft' : 'ground';
    const solved = solveCurvedKick(
      { x: anchorPos.x, y: BALL_RADIUS, z: anchorPos.z },
      targetPt,
      curveOffset,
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

    const label = isCornerOrGK && sim.setPiece?.type === 'CORNER'
      ? 'CORNER CROSS'
      : isCross
        ? 'LOFTED CROSS'
        : isLoft
          ? 'LOFTED PASS'
          : isThrough
            ? 'THROUGH BALL'
            : 'PASS';

    const subLabel = isOffsideWarning
      ? 'OFFSIDE!'
      : rec.player
        ? `${isOneTouchWindow ? '1-TOUCH ' : ''}→ #${rec.player.number}`
        : 'SPACE PASS';

    return {
      type: actionType,
      start: anchorPos,
      end: targetPt,
      curveOffset,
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

  // --- Defending (Opponent has possession or loose ball near opponent) ---
  const carrier = owner ?? oppPlayers.reduce((best, p) =>
    dist2(p.pos, sim.ball.pos) < dist2(best.pos, sim.ball.pos) ? p : best,
  );
  const ballPos2: Vec2 = { x: sim.ball.pos.x, z: sim.ball.pos.z };

  // Quick tap near opponent ball carrier => nearest non-GK defender presses!
  if (stroke.length < 1.8 && dist2(firstPt, ballPos2) < 5.5) {
    const defender = ownPlayers
      .filter((p) => p.role !== 'GK')
      .reduce((best, p) =>
        dist2(p.pos, ballPos2) < dist2(best.pos, ballPos2) ? p : best,
      );
    if (!defender) return null;
    return {
      type: 'DEFEND_PRESS',
      start: { ...defender.pos },
      end: { ...ballPos2 },
      curveOffset: 0,
      rawPath: [{ ...defender.pos }, { ...ballPos2 }],
      sampledArc: [
        { x: defender.pos.x, y: 0.14, z: defender.pos.z },
        { x: ballPos2.x, y: 0.14, z: ballPos2.z },
      ],
      flightTime: 0.5,
      targetPlayerId: carrier.id,
      actorId: defender.id,
      label: `PRESS → #${defender.number}`,
    };
  }

  // Drag starting near one of our defenders
  let defender: PlayerState | null = null;
  let bestDefD = 4.2;
  for (const p of ownPlayers) {
    if (p.role === 'GK') continue;
    const d = dist2(firstPt, p.pos);
    if (d < bestDefD) {
      bestDefD = d;
      defender = p;
    }
  }
  if (!defender || stroke.length < 1.5) return null;

  const endClamped: Vec2 = {
    x: clamp(lastPt.x, -HALF_LENGTH + 1.0, HALF_LENGTH - 1.0),
    z: clamp(lastPt.z, -HALF_WIDTH + 1.0, HALF_WIDTH - 1.0),
  };

  // Dragging onto/through AI ball carrier -> Press or Slide Tackle!
  const endDistToBall = dist2(endClamped, ballPos2);
  const segDistToBall = pointToSegment(ballPos2, defender.pos, endClamped).dist;
  if (endDistToBall < 4.5 || segDistToBall < 1.8) {
    const isSlide =
      segDistToBall < 1.8 &&
      dist2(defender.pos, ballPos2) < 6.2 &&
      stroke.length > 2.2 &&
      endDistToBall > 0.7;
    return {
      type: isSlide ? 'DEFEND_SLIDE' : 'DEFEND_PRESS',
      start: { ...defender.pos },
      end: endClamped,
      curveOffset: 0,
      rawPath: rawPoints,
      sampledArc: [
        { x: defender.pos.x, y: 0.14, z: defender.pos.z },
        { x: endClamped.x, y: 0.14, z: endClamped.z },
      ],
      flightTime: 0.45,
      targetPlayerId: carrier.id,
      actorId: defender.id,
      label: isSlide ? `SLIDE TACKLE #${defender.number}` : `PRESS #${defender.number}`,
    };
  }

  // Otherwise: mark / cover passing lane
  let markTarget: PlayerState | null = null;
  let bestOppD = 4.0;
  for (const opp of oppPlayers) {
    const d = dist2(endClamped, opp.pos);
    if (d < bestOppD) {
      bestOppD = d;
      markTarget = opp;
    }
  }
  return {
    type: 'DEFEND_MARK',
    start: { ...defender.pos },
    end: endClamped,
    curveOffset: stroke.curveOffset,
    rawPath: rawPoints,
    sampledArc: rawPoints.map((p) => ({ x: p.x, y: 0.14, z: p.z })),
    flightTime: stroke.length / PLAYER_BASE_SPEED,
    targetPlayerId: markTarget?.id,
    actorId: defender.id,
    label: markTarget ? `MARK #${markTarget.number}` : `COVER LANE #${defender.number}`,
  };
}
