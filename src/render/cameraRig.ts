import * as THREE from 'three';
import { HALF_LENGTH } from '../engine/constants';
import { clamp } from '../engine/physics';
import type { MatchSimulation } from '../engine/simulation';
import type { CameraMode, TeamSide } from '../types/game';

/**
 * Smooth 3-mode broadcast camera rig keeping elevation >= 28 deg for rock-solid
 * ground raycasting while drawing passes, curlers, and shots.
 */
export class CameraRig {
  private currentPos = new THREE.Vector3(0, 38, 56);
  private currentLook = new THREE.Vector3(0, 0, 0);
  private targetPos = new THREE.Vector3();
  private targetLook = new THREE.Vector3();
  private initialized = false;

  update(
    camera: THREE.PerspectiveCamera,
    sim: MatchSimulation,
    mode: CameraMode,
    realDt: number,
    elapsed: number,
    localSide: TeamSide = 'home',
  ): void {
    const targetPos = this.targetPos;
    const targetLook = this.targetLook;

    const bx = sim.ball.pos.x;
    const bz = sim.ball.pos.z;
    const atkDir = sim.getAttackDir(localSide);

    if (sim.phase === 'PRE_MATCH') {
      // Majestic golden-hour stadium orbit behind the live pitch
      const ang = elapsed * 0.14;
      targetPos.set(Math.sin(ang) * 46, 26 + Math.sin(ang * 2) * 3, 46 + Math.cos(ang) * 14);
      targetLook.set(0, 1.0, 0);
    } else if (sim.phase === 'SHOOTOUT' && sim.shootout) {
      if (sim.shootout.turnSide === localSide) {
        // Dramatic behind-the-taker angled camera looking right into the +X goal
        targetPos.set(HALF_LENGTH - 24, 9.5, 4.5);
        targetLook.set(HALF_LENGTH, 1.4, 0);
      } else {
        // Looking back from slightly behind keeper for penalty saves
        targetPos.set(HALF_LENGTH + 9.5, 8.2, 11.5);
        targetLook.set(HALF_LENGTH - 11, 1.0, 0);
      }
    } else if (sim.phase === 'GOAL_CELEBRATION') {
      const scorer = sim.getPlayerById(sim.scorerId);
      const sx = scorer?.pos.x ?? bx;
      const sz = scorer?.pos.z ?? bz;
      targetPos.set(sx * 0.85, 13.5, clamp(sz + 20, -10, 42));
      targetLook.set(sx, 1.2, sz);
    } else if (mode === 'tactical') {
      targetPos.set(clamp(bx * 0.35, -18, 18), 66, 44);
      targetLook.set(clamp(bx * 0.35, -18, 18), 0, clamp(bz * 0.15, -4, 4));
    } else if (mode === 'score') {
      // Dynamic tilted Score!-style camera leading toward the attacking goal
      const boxProximity = clamp((bx * atkDir) / HALF_LENGTH, -0.5, 1.0);
      const leadX = bx + atkDir * (8 + boxProximity * 8);
      targetLook.set(clamp(leadX, -38, 38), 0.5, clamp(bz * 0.48, -14, 14));
      targetPos.set(
        clamp(bx - atkDir * (14 - boxProximity * 4), -48, 48),
        clamp(28 - boxProximity * 5, 22, 32),
        clamp(bz * 0.55 + 34, 24, 46),
      );
    } else {
      // Broadcast TV default: elevated south side showing wide passing options & crisp elevation
      const nearBox = Math.abs(bx) > 30 ? 1 : 0;
      const leadX = clamp(bx * 0.72 + atkDir * 4.5, -36, 36);
      const leadZ = clamp(bz * 0.38, -10, 10);
      targetLook.set(leadX, 0.2, leadZ);
      targetPos.set(
        leadX,
        nearBox ? 32.5 : 37.0,
        nearBox ? 46.0 + Math.max(0, bz * 0.28) : 52.5 + Math.max(0, bz * 0.22),
      );
    }

    if (!this.initialized) {
      this.currentPos.copy(targetPos);
      this.currentLook.copy(targetLook);
      this.initialized = true;
    } else {
      const alpha = 1 - Math.exp(-5.0 * Math.min(realDt, 0.08));
      this.currentPos.lerp(targetPos, alpha);
      this.currentLook.lerp(targetLook, alpha);
    }

    camera.position.copy(this.currentPos);
    camera.lookAt(this.currentLook);
  }
}
