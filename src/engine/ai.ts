import { FORMATIONS, normToWorld } from '../data/formations';
import type {
  Difficulty,
  FormationId,
  Mentality,
  PlayerState,
  TeamSide,
  Vec2,
} from '../types/game';
import {
  DIFFICULTY_PARAMS,
  GOAL_HALF_WIDTH,
  HALF_LENGTH,
  HALF_WIDTH,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_HALF_W,
  PLAYER_BASE_SPEED,
} from './constants';
import {
  clamp,
  dist2,
  getOffsideLineX,
  isPlayerOffside,
  normalize2,
  pointToSegment,
} from './physics';
import type { MatchSimulation } from './simulation';

export interface AiActionDecision {
  kind: 'pass' | 'loft' | 'shot' | 'dribble';
  target: Vec2;
  targetY: number;
  curveOffset: number;
  targetPlayerId?: string;
}

/**
 * Compute tactical formation targets for all 11 players on one side.
 * Keeps spacing authentic, pushes wingers wide/in-behind, maintains defensive compactness,
 * and strictly limits pressing to 1 primary presser (+ 1 cover shadow).
 */
export function computeTeamTargets(
  sim: MatchSimulation,
  side: TeamSide,
  formationId: FormationId,
  mentality: Mentality,
): void {
  const attackDir: 1 | -1 = side === 'home' ? sim.attackDirHome : (sim.attackDirHome * -1) as 1 | -1;
  const shape = FORMATIONS[formationId];
  const ownPlayers = side === 'home' ? sim.homePlayers : sim.awayPlayers;
  const oppPlayers = side === 'home' ? sim.awayPlayers : sim.homePlayers;
  const ballPos: Vec2 = { x: sim.ball.pos.x, z: sim.ball.pos.z };
  const owner = sim.ball.ownerId ? sim.getPlayerById(sim.ball.ownerId) : null;
  const hasPossession =
    owner?.side === side ||
    (owner === null && sim.ball.lastTouchSide === side && sim.ball.passInProgress);

  const baseCoords = hasPossession ? shape.attacking : shape.defending;
  const ballFracX = clamp(ballPos.x / HALF_LENGTH, -1, 1);
  const ballFracZ = clamp(ballPos.z / HALF_WIDTH, -1, 1);

  const mentalityShift =
    mentality === 'high-press' ? 11.0 : mentality === 'low-block' ? -10.0 : 0;

  const isHumanSide = side === 'home' || sim.awayIsHuman;
  const selectedDefId =
    isHumanSide && !hasPossession && sim.phase === 'PLAYING'
      ? side === 'home'
        ? sim.selectedDefenderHomeId
        : sim.selectedDefenderAwayId
      : null;

  // Determine the primary presser and secondary cover/press defender when defending
  // (exclude the manually controlled defender so AI teammates execute Press/Cover!)
  let primaryPresserId: string | null = null;
  let secondaryCoverId: string | null = null;
  if (!hasPossession && sim.phase === 'PLAYING') {
    const candidates = ownPlayers
      .filter((p) => p.role !== 'GK' && p.stunTimer <= 0 && p.id !== selectedDefId)
      .sort((a, b) => dist2(a.pos, ballPos) - dist2(b.pos, ballPos));
    primaryPresserId = candidates[0]?.id ?? null;
    if (candidates[1]) {
      secondaryCoverId = candidates[1].id;
    }
  }

  const offsideLineX = getOffsideLineX(sim.players, side, attackDir, ballPos.x);

  for (const player of ownPlayers) {
    if (player.role === 'GK') {
      updateGoalkeeperTarget(sim, player, attackDir);
      continue;
    }

    // Do not overwrite targetPos for human WASD-controlled ball carrier or selected defender
    if (isHumanSide && owner && owner.id === player.id) {
      continue;
    }
    if (selectedDefId !== null && player.id === selectedDefId) {
      continue;
    }

    // Active manual order overrides formation AI (for player-controlled side)
    if (player.manualOrder && sim.clock < player.manualOrder.expiresAt) {
      const ord = player.manualOrder;
      if (ord.type === 'press') {
        const explicitTarget = ord.targetPlayerId ? sim.getPlayerById(ord.targetPlayerId) : null;
        const target = explicitTarget
          ? explicitTarget.pos
          : sim.ball.ownerId
            ? sim.getPlayerById(sim.ball.ownerId)?.pos ?? ballPos
            : ballPos;
        player.targetPos = { x: target.x, z: target.z };
        continue;
      }
      if (ord.type === 'mark' && ord.targetPlayerId) {
        const opp = sim.getPlayerById(ord.targetPlayerId);
        if (opp) {
          // Stay goal-side between opponent and own goal
          const ownGoalX = -HALF_LENGTH * attackDir;
          const dir = normalize2({ x: ownGoalX - opp.pos.x, z: -opp.pos.z });
          player.targetPos = {
            x: clamp(opp.pos.x + dir.x * 2.2, -HALF_LENGTH + 2, HALF_LENGTH - 2),
            z: clamp(opp.pos.z + dir.z * 2.2, -HALF_WIDTH + 2, HALF_WIDTH - 2),
          };
          continue;
        }
      }
      if (ord.path.length > 0) {
        const wp = ord.path[Math.min(ord.cursor, ord.path.length - 1)];
        if (dist2(player.pos, wp) < 1.35 && ord.cursor < ord.path.length - 1) {
          ord.cursor++;
        }
        const nextWp = ord.path[Math.min(ord.cursor, ord.path.length - 1)];
        player.targetPos = { x: nextWp.x, z: nextWp.z };
        if (ord.cursor >= ord.path.length - 1 && dist2(player.pos, nextWp) < 1.2) {
          player.manualOrder = null;
        }
        continue;
      }
    }

    // If this player is the intended receiver of an active pass, sprint straight to the landing spot!
    if (
      owner === null &&
      sim.ball.passInProgress &&
      sim.ball.intendedReceiverId === player.id &&
      sim.ball.lastKickerSide === side
    ) {
      // Predict where ball will be soon
      const tPred = clamp(dist2(player.pos, ballPos) / (PLAYER_BASE_SPEED * 2.2), 0.12, 0.65);
      const bx = ballPos.x + sim.ball.vel.x * tPred;
      const bz = ballPos.z + sim.ball.vel.z * tPred;
      player.targetPos = {
        x: clamp(bx, -HALF_LENGTH + 1.5, HALF_LENGTH - 1.5),
        z: clamp(bz, -HALF_WIDTH + 1.5, HALF_WIDTH - 1.5),
      };
      continue;
    }

    // Formation base anchor shifted dynamically toward the ball
    const anchor = normToWorld(
      baseCoords[player.slotIndex].fx,
      baseCoords[player.slotIndex].fz,
      attackDir,
      HALF_LENGTH,
      HALF_WIDTH,
    );

    const isBackLine = player.role === 'CB' || player.role === 'LB' || player.role === 'RB' || player.role === 'LWB' || player.role === 'RWB';
    const isForward = player.role === 'ST' || player.role === 'LW' || player.role === 'RW';

    const shiftWeightX = isBackLine ? 0.42 : isForward ? 0.48 : 0.56;
    const shiftWeightZ = isBackLine ? 0.36 : 0.46;

    let tx = anchor.x + ballFracX * HALF_LENGTH * shiftWeightX * 0.52;
    let tz = anchor.z + ballFracZ * HALF_WIDTH * shiftWeightZ * 0.48;

    // Mentality push/drop for defending shape
    if (!hasPossession) {
      tx += mentalityShift * attackDir * (isForward ? 0.6 : 1.0);
    }

    // Keep attacking players lively and avoiding offside traps
    if (hasPossession) {
      // Wingers and striker make forward runs near box when ball crosses midfield
      if (isForward && ballPos.x * attackDir > 0) {
        tx += 7.5 * attackDir;
        if (player.role === 'LW' || player.role === 'RW') {
          // Tuck slightly toward back post if ball is on opposite flank
          if (Math.sign(ballPos.z) !== Math.sign(anchor.z) && Math.abs(ballPos.z) > 10) {
            tz *= 0.55;
          }
        }
      }
      // Keep forwards strictly onside unless ball is already past them
      if (isForward && tx * attackDir > offsideLineX * attackDir - 0.8) {
        tx = offsideLineX - 0.9 * attackDir;
      }
      // Support nearby teammate holding the ball to offer triangle pass options
      if (owner && owner.id !== player.id) {
        const dOwner = dist2(owner.pos, { x: tx, z: tz });
        if (dOwner < 6.5) {
          const push = normalize2({ x: tx - owner.pos.x, z: tz - owner.pos.z });
          tx += push.x * (7.0 - dOwner);
          tz += push.z * (7.0 - dOwner);
        }
      }
    } else {
      // Defending: behavior adapts clearly to AI Auto (balanced), Press (high-press), or Cover (low-block)
      if (player.id === primaryPresserId) {
        if (mentality === 'high-press') {
          tx = ballPos.x - 0.15 * attackDir;
          tz = ballPos.z;
        } else if (mentality === 'low-block') {
          // Contain / jockey goal-side instead of diving in recklessly
          const ownGoalX = -HALF_LENGTH * attackDir;
          const toGoal = normalize2({ x: ownGoalX - ballPos.x, z: -ballPos.z });
          const inOwnBox =
            (ballPos.x - ownGoalX) * attackDir < PENALTY_BOX_DEPTH &&
            Math.abs(ballPos.z) < PENALTY_BOX_HALF_W;
          const holdDist = inOwnBox ? 1.5 : 2.8;
          tx = ballPos.x + toGoal.x * holdDist;
          tz = ballPos.z + toGoal.z * holdDist;
        } else {
          const ballDistFromOwnGoal = (ballPos.x + HALF_LENGTH * attackDir) * attackDir;
          const pressRadius = 78;
          if (ballDistFromOwnGoal < pressRadius || dist2(player.pos, ballPos) < 16) {
            tx = ballPos.x - 0.35 * attackDir;
            tz = ballPos.z;
          }
        }
      } else if (player.id === secondaryCoverId) {
        if (mentality === 'high-press') {
          // Press the nearest opponent passing option within 16m, or double-team close ball carrier
          const passOption = oppPlayers
            .filter((o) => o.role !== 'GK' && o.id !== owner?.id && dist2(o.pos, ballPos) < 16)
            .sort((a, b) => dist2(a.pos, player.pos) - dist2(b.pos, player.pos))[0];
          if (passOption) {
            tx = passOption.pos.x - 0.6 * attackDir;
            tz = passOption.pos.z;
          } else if (dist2(player.pos, ballPos) < 9) {
            tx = ballPos.x - 0.35 * attackDir;
            tz = ballPos.z;
          } else {
            const ownGoalX = -HALF_LENGTH * attackDir;
            const toGoal = normalize2({ x: ownGoalX - ballPos.x, z: -ballPos.z });
            tx = ballPos.x + toGoal.x * 6.5;
            tz = ballPos.z + toGoal.z * 4.0;
          }
        } else if (mentality === 'low-block') {
          // Screen the passing lane between the ball and the most dangerous nearby attacker
          const ownGoalX = -HALF_LENGTH * attackDir;
          const dangerousOpp = oppPlayers
            .filter((o) => o.role !== 'GK' && o.id !== owner?.id)
            .sort((a, b) => {
              const aDanger = dist2(a.pos, { x: ownGoalX, z: 0 }) + dist2(a.pos, ballPos) * 0.45;
              const bDanger = dist2(b.pos, { x: ownGoalX, z: 0 }) + dist2(b.pos, ballPos) * 0.45;
              return aDanger - bDanger;
            })[0];
          if (dangerousOpp) {
            tx = dangerousOpp.pos.x * 0.65 + ballPos.x * 0.35;
            tz = dangerousOpp.pos.z * 0.65 + ballPos.z * 0.35;
          } else {
            const toGoal = normalize2({ x: ownGoalX - ballPos.x, z: -ballPos.z });
            tx = ballPos.x + toGoal.x * 7.5;
            tz = ballPos.z + toGoal.z * 4.5;
          }
        } else {
          // Cover shadow slightly behind the presser toward own goal
          const ownGoalX = -HALF_LENGTH * attackDir;
          const toGoal = normalize2({ x: ownGoalX - ballPos.x, z: -ballPos.z });
          tx = ballPos.x + toGoal.x * 8.0;
          tz = ballPos.z + toGoal.z * 5.0;
        }
      } else if (isBackLine) {
        if (mentality === 'low-block') {
          tz *= 0.85;
        }
        // Back line tracks dangerous nearby runners goal-side
        let nearestRunner: PlayerState | null = null;
        let bestRD = 10.5;
        for (const opp of oppPlayers) {
          if (opp.role === 'GK') continue;
          const d = dist2(opp.pos, { x: tx, z: tz });
          if (d < bestRD && opp.pos.x * attackDir < 18) {
            bestRD = d;
            nearestRunner = opp;
          }
        }
        if (nearestRunner) {
          tx = tx * 0.55 + (nearestRunner.pos.x - 2.2 * attackDir) * 0.45;
          tz = tz * 0.55 + nearestRunner.pos.z * 0.45;
        }
      }
    }

    // Clamp comfortably inside pitch
    player.targetPos = {
      x: clamp(tx, -HALF_LENGTH + 2.2, HALF_LENGTH - 2.2),
      z: clamp(tz, -HALF_WIDTH + 2.2, HALF_WIDTH - 2.2),
    };
  }
}

/**
 * Goalkeeper positioning & shot-saving dive reaction.
 */
function updateGoalkeeperTarget(
  sim: MatchSimulation,
  gk: PlayerState,
  attackDir: 1 | -1,
): void {
  const ownGoalX = -HALF_LENGTH * attackDir;
  const ballPos = sim.ball.pos;
  const diffParams = DIFFICULTY_PARAMS[sim.config.difficulty];
  const isHomeGK = gk.side === 'home' || sim.awayIsHuman;
  const reflexFactor = (gk.stats.reflexes / 86) * (isHomeGK ? 0.96 : diffParams.gkReflexScale);

  // If ball is a fast incoming shot toward our goal, compute goal-line intercept and dive!
  const ballTowardGoal = sim.ball.vel.x * (-attackDir) > 7.5;
  if (
    sim.ball.ownerId === null &&
    ballTowardGoal &&
    gk.diveTimer <= 0 &&
    gk.diveCooldown <= 0
  ) {
    const dxToLine = ownGoalX - ballPos.x;
    const tToLine = dxToLine / sim.ball.vel.x;
    if (tToLine > 0.04 && tToLine < 0.72) {
      // Account roughly for lateral curve acceleration!
      const predZ =
        ballPos.z +
        sim.ball.vel.z * tToLine +
        0.5 * sim.ball.magnusAcc.z * tToLine * tToLine * 0.78;
      const predY = Math.max(0.25, ballPos.y + sim.ball.vel.y * tToLine - 0.5 * 18 * tToLine * tToLine);
      if (Math.abs(predZ) <= GOAL_HALF_WIDTH + 1.8 && predY <= 3.1) {
        const dz = predZ - gk.pos.z;
        const maxReach = (isHomeGK ? 2.65 : diffParams.gkReach) * Math.min(1.15, reflexFactor);
        if (Math.abs(dz) > 0.95 && tToLine < 0.52) {
          gk.diveTimer = 0.44;
          gk.diveCooldown = 1.05;
          const diveLen = Math.min(Math.abs(dz), maxReach);
          gk.diveDir = {
            x: 0,
            y: clamp(predY, 0.35, 2.2),
            z: Math.sign(dz) * diveLen,
          };
          gk.animState = 'dive';
          gk.animTime = 0;
          gk.vel.z = (gk.diveDir.z / 0.38) * 0.95;
          gk.vel.x = 0;
        }
        gk.targetPos = { x: ownGoalX + 1.3 * attackDir, z: clamp(predZ, -GOAL_HALF_WIDTH, GOAL_HALF_WIDTH) };
        return;
      }
    }
  }

  // Sweep loose balls slowly rolling inside our penalty box
  const ballInOwnBox =
    (ballPos.x - ownGoalX) * attackDir < PENALTY_BOX_DEPTH - 2.5 &&
    Math.abs(ballPos.z) < PENALTY_BOX_HALF_W - 2.5;
  if (
    sim.ball.ownerId === null &&
    ballInOwnBox &&
    !sim.ball.isShot &&
    Math.hypot(sim.ball.vel.x, sim.ball.vel.z) < 9.0
  ) {
    gk.targetPos = { x: ballPos.x, z: ballPos.z };
    return;
  }

  // Standard arc bisecting ball-to-goal-center angle
  const distFromGoal = Math.hypot(ballPos.x - ownGoalX, ballPos.z);
  const standOff = clamp(1.4 + distFromGoal * 0.065, 1.4, 5.2);
  const angle = Math.atan2(ballPos.z, (ballPos.x - ownGoalX) * attackDir);
  const gx = ownGoalX + Math.cos(angle) * standOff * attackDir;
  const gz = clamp(Math.sin(angle) * standOff * 0.95, -GOAL_HALF_WIDTH + 0.6, GOAL_HALF_WIDTH - 0.6);
  gk.targetPos = { x: gx, z: gz };
}

/**
 * Utility AI deciding the best action for the computer ball carrier (pass, loft, cross, shot, dribble).
 */
export function decideAiBallAction(
  sim: MatchSimulation,
  carrier: PlayerState,
  difficulty: Difficulty,
): AiActionDecision {
  const diff = DIFFICULTY_PARAMS[difficulty];
  const side = carrier.side;
  const attackDir: 1 | -1 = side === 'home' ? sim.attackDirHome : (sim.attackDirHome * -1) as 1 | -1;
  const oppGoalX = HALF_LENGTH * attackDir;
  const ownAll = side === 'home' ? sim.homePlayers : sim.awayPlayers;
  const teammates = ownAll.filter((p) => p.id !== carrier.id);
  const opponents = side === 'home' ? sim.awayPlayers : sim.homePlayers;
  const offsideLineX = getOffsideLineX(sim.players, side, attackDir, carrier.pos.x);

  const distToGoal = Math.hypot(oppGoalX - carrier.pos.x, -carrier.pos.z);

  // If GK has the ball, quickly distribute forward to an open fullback/midfielder
  if (carrier.role === 'GK') {
    const targetMate = teammates
      .filter((m) => m.pos.x * attackDir > carrier.pos.x * attackDir + 12)
      .sort((a, b) => {
        const aDef = Math.min(...opponents.map((o) => dist2(o.pos, a.pos)));
        const bDef = Math.min(...opponents.map((o) => dist2(o.pos, b.pos)));
        return bDef - aDef;
      })[0];
    if (targetMate) {
      const longKick = dist2(carrier.pos, targetMate.pos) > 25;
      return {
        kind: longKick ? 'loft' : 'pass',
        target: { x: targetMate.pos.x + 2 * attackDir, z: targetMate.pos.z },
        targetY: longKick ? 0.6 : 0.24,
        curveOffset: 0,
        targetPlayerId: targetMate.id,
      };
    }
  }

  // 1. Evaluate shooting when within 28m with a reasonable angle
  if (distToGoal < 28 && Math.abs(carrier.pos.z) < 18) {
    const oppGk = opponents.find((o) => o.role === 'GK');
    const aimZ = oppGk
      ? oppGk.pos.z > 0
        ? -2.85 + (Math.random() - 0.5) * diff.shootAccuracyErr
        : 2.85 + (Math.random() - 0.5) * diff.shootAccuracyErr
      : (Math.random() > 0.5 ? 2.6 : -2.6);
    const shootChance =
      distToGoal < 14 ? 0.92 : distToGoal < 20 ? 0.62 : 0.30;

    // Ensure no defender is directly blocking the nose of the ball within 2.5m
    const blocker = opponents.some(
      (o) =>
        o.role !== 'GK' &&
        dist2(o.pos, carrier.pos) < 2.8 &&
        (o.pos.x - carrier.pos.x) * attackDir > 0.2,
    );
    if (!blocker && Math.random() < shootChance) {
      const curve = clamp((carrier.pos.z - aimZ) * 0.22, -3.6, 3.6);
      const targetY = clamp(0.75 + Math.random() * 1.45, 0.45, 2.35);
      return {
        kind: 'shot',
        target: { x: oppGoalX, z: clamp(aimZ, -GOAL_HALF_WIDTH - 0.6, GOAL_HALF_WIDTH + 0.6) },
        targetY,
        curveOffset: curve,
      };
    }
  }

  // 2. Evaluate cross / cutback when wide in the attacking third
  if (
    Math.abs(carrier.pos.z) > 17 &&
    carrier.pos.x * attackDir > HALF_LENGTH - 22
  ) {
    const boxRunners = teammates.filter(
      (m) =>
        m.pos.x * attackDir > HALF_LENGTH - 18 &&
        Math.abs(m.pos.z) < 12 &&
        !(sim.config.offsideEnabled && isPlayerOffside(m, offsideLineX, attackDir)),
    );
    if (boxRunners.length > 0 && Math.random() < 0.72) {
      const target = boxRunners[0];
      return {
        kind: 'loft',
        target: { x: target.pos.x + 2.2 * attackDir, z: target.pos.z * 0.6 },
        targetY: 0.7,
        curveOffset: carrier.pos.z > 0 ? -3.0 : 3.0,
        targetPlayerId: target.id,
      };
    }
  }

  // 3. Evaluate progressive / safe passes across all teammates
  let bestPass: AiActionDecision | null = null;
  let bestPassScore = 2.0;

  for (const mate of teammates) {
    if (mate.role === 'GK' && carrier.pos.x * attackDir > -20) continue;
    const d = dist2(carrier.pos, mate.pos);
    if (d < 4.8 || d > 44) continue;
    if (sim.config.offsideEnabled && isPlayerOffside(mate, offsideLineX, attackDir)) {
      continue;
    }

    // Lead slightly into open space forward for attackers
    const leadX = mate.pos.x * attackDir > 0 ? 3.2 * attackDir : 0.8 * attackDir;
    const targetPt: Vec2 = {
      x: clamp(mate.pos.x + leadX, -HALF_LENGTH + 2.5, HALF_LENGTH - 2.5),
      z: clamp(mate.pos.z, -HALF_WIDTH + 2.5, HALF_WIDTH - 2.5),
    };

    // Check passing lane clearance against opposing defenders
    let minLaneClear = 99;
    for (const opp of opponents) {
      const seg = pointToSegment(opp.pos, carrier.pos, targetPt);
      if (seg.t > 0.08 && seg.t < 0.94 && seg.dist < minLaneClear) {
        minLaneClear = seg.dist;
      }
    }
    const receiverSpace = Math.min(...opponents.map((o) => dist2(o.pos, targetPt)));
    const forwardGain = (targetPt.x - carrier.pos.x) * attackDir;
    const isLoft = d > 27 || (minLaneClear < 2.1 && d > 14);

    if (!isLoft && minLaneClear < 1.35) continue;

    const score =
      forwardGain * 0.42 +
      Math.min(receiverSpace, 12) * 0.65 +
      (isLoft ? -1.5 : Math.min(minLaneClear, 6) * 0.7) -
      Math.abs(d - 16) * 0.08 +
      (Math.random() - 0.5) * 3.0;

    if (score > bestPassScore) {
      bestPassScore = score;
      const errZ = (Math.random() - 0.5) * diff.passError;
      const errX = (Math.random() - 0.5) * diff.passError;
      const curve = isLoft ? (Math.random() - 0.5) * 3.2 : (Math.random() - 0.5) * 1.4;
      bestPass = {
        kind: isLoft ? 'loft' : 'pass',
        target: {
          x: clamp(targetPt.x + errX, -HALF_LENGTH + 2, HALF_LENGTH - 2),
          z: clamp(targetPt.z + errZ, -HALF_WIDTH + 2, HALF_WIDTH - 2),
        },
        targetY: isLoft ? 0.55 : 0.24,
        curveOffset: curve,
        targetPlayerId: mate.id,
      };
    }
  }

  // Decide whether carrier feels pressure and should pass vs dribble
  const nearestOpp = Math.min(...opponents.map((o) => dist2(o.pos, carrier.pos)));
  const shouldPass = bestPass && (nearestOpp < 6.2 || Math.random() < 0.58);
  if (shouldPass && bestPass) {
    return bestPass;
  }

  // 4. Dribble into open lane angled toward opponent goal
  const goalDir = normalize2({ x: oppGoalX - carrier.pos.x, z: -carrier.pos.z * 0.65 });
  // Repel away from nearest defender
  let repelX = 0;
  let repelZ = 0;
  for (const opp of opponents) {
    const d = dist2(opp.pos, carrier.pos);
    if (d < 8.5 && d > 0.1) {
      const w = (8.5 - d) / 8.5;
      repelX += ((carrier.pos.x - opp.pos.x) / d) * w * 1.3;
      repelZ += ((carrier.pos.z - opp.pos.z) / d) * w * 1.3;
    }
  }
  const dribbleDir = normalize2({ x: goalDir.x + repelX, z: goalDir.z + repelZ });
  const target: Vec2 = {
    x: clamp(carrier.pos.x + dribbleDir.x * 9.0, -HALF_LENGTH + 3, HALF_LENGTH - 3),
    z: clamp(carrier.pos.z + dribbleDir.z * 9.0, -HALF_WIDTH + 3, HALF_WIDTH - 3),
  };

  return {
    kind: 'dribble',
    target,
    targetY: 0.24,
    curveOffset: 0,
  };
}
