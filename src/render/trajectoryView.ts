import * as THREE from 'three';
import { GOAL_HEIGHT, HALF_WIDTH } from '../engine/constants';
import { getOffsideLineX } from '../engine/physics';
import type { MatchSimulation } from '../engine/simulation';
import type { DrawPreview, TeamSide, Vec3 } from '../types/game';

const MAX_RIBBON_PTS = 48;
const MAX_DOTS = 20;
const MAX_RUN_LINES = 8;

const COLOR_MAP: Record<DrawPreview['type'], number> = {
  PASS: 0x38bdf8,
  THROUGH_BALL: 0x22d3ee,
  LOFT: 0x818cf8,
  SHOT: 0xf59e0b,
  SHOOTOUT_SHOT: 0xf59e0b,
  DRIBBLE: 0x34d399,
  OFF_BALL_RUN: 0x4ade80,
  DEFEND_PRESS: 0xf43f5e,
  DEFEND_SLIDE: 0xef4444,
  DEFEND_MARK: 0x38bdf8,
  DEFEND_SELECT: 0x22c55e,
  SHOOTOUT_DIVE: 0x38bdf8,
};

/**
 * Zero-allocation 3D Score!-style trajectory visualizer:
 * - Curved 3D flight ribbon & animated dotted chevrons
 * - Ground shadow projection line so loft/curl height is unmistakable
 * - Pulsing turf landing/intercept reticle
 * - Teammate projected sprint arrow
 * - 3D goal-mouth target crosshair + vertical height pole
 * - Subtle dashed offside line while aiming forward passes
 * - Persistent dashed run arrows for active manual orders
 */
export class TrajectoryView {
  group = new THREE.Group();

  // Main 3D ribbon mesh (triangle strip via pre-allocated vertices)
  private ribbonGeo: THREE.BufferGeometry;
  private ribbonPos: Float32Array;
  private ribbonMat: THREE.MeshBasicMaterial;
  private ribbonMesh: THREE.Mesh;

  // Ground shadow projection line
  private shadowGeo: THREE.BufferGeometry;
  private shadowPos: Float32Array;
  private shadowLine: THREE.Line;

  // Animated dots flying along preview arc
  private dotMeshes: THREE.Mesh[] = [];
  private dotMat: THREE.MeshBasicMaterial;

  // Target landing/intercept reticle
  private reticleGroup = new THREE.Group();
  private reticleMat: THREE.MeshBasicMaterial;
  private reticleRing: THREE.Mesh;
  private reticleInner: THREE.Mesh;

  // Teammate sprint arrow (line + cone)
  private sprintGeo: THREE.BufferGeometry;
  private sprintPos: Float32Array;
  private sprintLine: THREE.Line;
  private sprintHead: THREE.Mesh;
  private sprintMat: THREE.LineBasicMaterial;

  // 3D Goal crosshair + height guide line
  private goalMarkerGroup = new THREE.Group();
  private goalCrossMat: THREE.MeshBasicMaterial;
  private goalRing: THREE.Mesh;
  private goalPoleGeo: THREE.BufferGeometry;
  private goalPolePos: Float32Array;
  private goalPole: THREE.Line;

  // Offside dashed line across pitch
  private offsideGeo: THREE.BufferGeometry;
  private offsidePos: Float32Array;
  private offsideLine: THREE.Line;

  // Persistent manual order lines
  private runLines: Array<{ line: THREE.Line; pos: Float32Array; mat: THREE.LineBasicMaterial }> = [];
  private wasShowingPreview = true;
  private lastColorHex = -1;

  constructor() {
    // 1. Pre-allocated ribbon strip (2 vertices per segment point)
    this.ribbonPos = new Float32Array(MAX_RIBBON_PTS * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < MAX_RIBBON_PTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    this.ribbonGeo = new THREE.BufferGeometry();
    this.ribbonGeo.setAttribute('position', new THREE.BufferAttribute(this.ribbonPos, 3));
    this.ribbonGeo.setIndex(indices);
    this.ribbonGeo.setDrawRange(0, 0);
    this.ribbonMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ribbonMesh = new THREE.Mesh(this.ribbonGeo, this.ribbonMat);
    this.ribbonMesh.frustumCulled = false;
    this.group.add(this.ribbonMesh);

    // 2. Ground shadow line
    this.shadowPos = new Float32Array(MAX_RIBBON_PTS * 3);
    this.shadowGeo = new THREE.BufferGeometry();
    this.shadowGeo.setAttribute('position', new THREE.BufferAttribute(this.shadowPos, 3));
    this.shadowGeo.setDrawRange(0, 0);
    this.shadowLine = new THREE.Line(
      this.shadowGeo,
      new THREE.LineBasicMaterial({ color: 0x05150c, transparent: true, opacity: 0.42 }),
    );
    this.shadowLine.frustumCulled = false;
    this.group.add(this.shadowLine);

    // 3. Flowing dots along the curve
    const dotGeo = new THREE.SphereGeometry(0.24, 10, 8);
    this.dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92 });
    for (let i = 0; i < MAX_DOTS; i++) {
      const m = new THREE.Mesh(dotGeo, this.dotMat);
      m.visible = false;
      this.group.add(m);
      this.dotMeshes.push(m);
    }

    // 4. Turf target reticle
    this.reticleMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.reticleRing = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.32, 32), this.reticleMat);
    this.reticleRing.rotation.x = -Math.PI / 2;
    this.reticleInner = new THREE.Mesh(new THREE.CircleGeometry(0.32, 20), this.reticleMat);
    this.reticleInner.rotation.x = -Math.PI / 2;
    this.reticleGroup.position.y = 0.08;
    this.reticleGroup.add(this.reticleRing, this.reticleInner);
    this.reticleGroup.visible = false;
    this.group.add(this.reticleGroup);

    // 5. Teammate sprint arrow
    this.sprintPos = new Float32Array(6);
    this.sprintGeo = new THREE.BufferGeometry();
    this.sprintGeo.setAttribute('position', new THREE.BufferAttribute(this.sprintPos, 3));
    this.sprintMat = new THREE.LineBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.9 });
    this.sprintLine = new THREE.Line(this.sprintGeo, this.sprintMat);
    this.sprintLine.frustumCulled = false;
    this.sprintLine.visible = false;
    this.sprintHead = new THREE.Mesh(
      new THREE.ConeGeometry(0.42, 1.0, 10),
      new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.92 }),
    );
    this.sprintHead.visible = false;
    this.group.add(this.sprintLine, this.sprintHead);

    // 6. 3D Goal Target Crosshair + vertical pole
    this.goalCrossMat = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
    });
    this.goalRing = new THREE.Mesh(new THREE.RingGeometry(0.36, 0.58, 24), this.goalCrossMat);
    this.goalRing.rotation.y = Math.PI / 2;
    this.goalMarkerGroup.add(this.goalRing);
    this.goalMarkerGroup.visible = false;
    this.group.add(this.goalMarkerGroup);

    this.goalPolePos = new Float32Array(6);
    this.goalPoleGeo = new THREE.BufferGeometry();
    this.goalPoleGeo.setAttribute('position', new THREE.BufferAttribute(this.goalPolePos, 3));
    this.goalPole = new THREE.Line(
      this.goalPoleGeo,
      new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.65 }),
    );
    this.goalPole.frustumCulled = false;
    this.goalPole.visible = false;
    this.group.add(this.goalPole);

    // 7. Offside line across pitch
    this.offsidePos = new Float32Array([0, 0.08, -HALF_WIDTH, 0, 0.08, HALF_WIDTH]);
    this.offsideGeo = new THREE.BufferGeometry();
    this.offsideGeo.setAttribute('position', new THREE.BufferAttribute(this.offsidePos, 3));
    this.offsideLine = new THREE.Line(
      this.offsideGeo,
      new THREE.LineBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.45 }),
    );
    this.offsideLine.frustumCulled = false;
    this.offsideLine.visible = false;
    this.group.add(this.offsideLine);

    // 8. Persistent manual order dashed lines
    for (let i = 0; i < MAX_RUN_LINES; i++) {
      const pos = new Float32Array(MAX_RIBBON_PTS * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setDrawRange(0, 0);
      const mat = new THREE.LineBasicMaterial({
        color: 0x4ade80,
        transparent: true,
        opacity: 0.58,
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.group.add(line);
      this.runLines.push({ line, pos, mat });
    }
  }

  update(
    sim: MatchSimulation,
    preview: DrawPreview | null,
    elapsed: number,
    localSide: TeamSide = 'home',
  ): void {
    // Update persistent manual order arrows first (only show localSide's private tactics!)
    let runIdx = 0;
    let hasManualDefOrder = false;
    const ownList = localSide === 'home' ? sim.homePlayers : sim.awayPlayers;
    for (const p of ownList) {
      if (!p.manualOrder || runIdx >= MAX_RUN_LINES) continue;
      if (sim.clock >= p.manualOrder.expiresAt) continue;
      if (p.manualOrder.type === 'press' || p.manualOrder.type === 'mark') {
        hasManualDefOrder = true;
      }
      const slot = this.runLines[runIdx++];
      slot.mat.color.setHex(
        p.manualOrder.type === 'press'
          ? 0xf43f5e
          : p.manualOrder.type === 'mark'
            ? 0x38bdf8
            : p.manualOrder.type === 'dribble'
              ? 0x34d399
              : 0x4ade80,
      );
      let vIdx = 0;
      slot.pos[vIdx++] = p.pos.x;
      slot.pos[vIdx++] = 0.14;
      slot.pos[vIdx++] = p.pos.z;
      const path = p.manualOrder.path;
      for (let i = p.manualOrder.cursor; i < path.length && vIdx < MAX_RIBBON_PTS * 3; i++) {
        slot.pos[vIdx++] = path[i].x;
        slot.pos[vIdx++] = 0.14;
        slot.pos[vIdx++] = path[i].z;
      }
      if (p.manualOrder.type === 'press') {
        const explicitTarget = p.manualOrder.targetPlayerId
          ? sim.getPlayerById(p.manualOrder.targetPlayerId)
          : null;
        const tx = explicitTarget ? explicitTarget.pos.x : sim.ball.pos.x;
        const tz = explicitTarget ? explicitTarget.pos.z : sim.ball.pos.z;
        slot.pos[vIdx++] = tx;
        slot.pos[vIdx++] = 0.14;
        slot.pos[vIdx++] = tz;
      }
      slot.line.geometry.setDrawRange(0, vIdx / 3);
      slot.line.geometry.attributes.position.needsUpdate = true;
      slot.line.visible = true;
    }

    // Show live Press (red) or Cover (cyan) indicator line when defending with Ctrl/Shift or stance toggle
    if (!hasManualDefOrder && runIdx < MAX_RUN_LINES && sim.phase === 'PLAYING') {
      const owner = sim.ball.ownerId ? sim.getPlayerById(sim.ball.ownerId) : null;
      const isLocalDefending =
        (owner !== null && owner.side !== localSide) ||
        (owner === null && sim.ball.lastTouchSide !== localSide);
      const localMentality = localSide === 'home' ? sim.mentality : sim.awayMentality;
      if (isLocalDefending && (localMentality === 'high-press' || localMentality === 'low-block')) {
        const selectedDefId =
          localSide === 'home' ? sim.selectedDefenderHomeId : sim.selectedDefenderAwayId;
        let nearest = null as (typeof ownList)[number] | null;
        let bestD = Infinity;
        for (const p of ownList) {
          if (p.role === 'GK' || p.id === selectedDefId) continue;
          const d = Math.hypot(p.pos.x - sim.ball.pos.x, p.pos.z - sim.ball.pos.z);
          if (d < bestD) {
            bestD = d;
            nearest = p;
          }
        }
        if (nearest) {
          const slot = this.runLines[runIdx++];
          if (localMentality === 'high-press') {
            slot.mat.color.setHex(0xf43f5e);
            slot.pos[0] = nearest.pos.x;
            slot.pos[1] = 0.14;
            slot.pos[2] = nearest.pos.z;
            slot.pos[3] = owner ? owner.pos.x : sim.ball.pos.x;
            slot.pos[4] = 0.14;
            slot.pos[5] = owner ? owner.pos.z : sim.ball.pos.z;
          } else {
            slot.mat.color.setHex(0x38bdf8);
            slot.pos[0] = nearest.pos.x;
            slot.pos[1] = 0.14;
            slot.pos[2] = nearest.pos.z;
            slot.pos[3] = nearest.targetPos.x;
            slot.pos[4] = 0.14;
            slot.pos[5] = nearest.targetPos.z;
          }
          slot.line.geometry.setDrawRange(0, 2);
          slot.line.geometry.attributes.position.needsUpdate = true;
          slot.line.visible = true;
        }
      }
    }
    for (let i = runIdx; i < MAX_RUN_LINES; i++) {
      this.runLines[i].line.visible = false;
    }

    // Hide active preview meshes if nothing is drawn (skip redundant resets when already hidden)
    if (!preview || preview.sampledArc.length < 2) {
      if (this.wasShowingPreview) {
        this.ribbonGeo.setDrawRange(0, 0);
        this.shadowGeo.setDrawRange(0, 0);
        this.ribbonMesh.visible = false;
        this.shadowLine.visible = false;
        this.reticleGroup.visible = false;
        this.sprintLine.visible = false;
        this.sprintHead.visible = false;
        this.goalMarkerGroup.visible = false;
        this.goalPole.visible = false;
        this.offsideLine.visible = false;
        for (const d of this.dotMeshes) d.visible = false;
        this.wasShowingPreview = false;
      }
      return;
    }
    if (!this.wasShowingPreview) {
      this.ribbonMesh.visible = true;
      this.shadowLine.visible = true;
      this.wasShowingPreview = true;
    }

    const colorHex = preview.isOverBar || preview.isOffsideWarning
      ? 0xef4444
      : COLOR_MAP[preview.type];
    if (colorHex !== this.lastColorHex) {
      this.ribbonMat.color.setHex(colorHex);
      this.reticleMat.color.setHex(colorHex);
      this.lastColorHex = colorHex;
    }
    this.dotMat.color.setHex(preview.isOverBar ? 0xfca5a5 : 0xffffff);

    // Build ribbon triangle strip along sampledArc
    const arc: Vec3[] = preview.sampledArc;
    const count = Math.min(arc.length, MAX_RIBBON_PTS);
    const halfW = preview.type === 'SHOT' || preview.type === 'SHOOTOUT_SHOT' ? 0.34 : 0.25;

    for (let i = 0; i < count; i++) {
      const curr = arc[i];
      const next = arc[Math.min(i + 1, count - 1)];
      const prev = arc[Math.max(i - 1, 0)];
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const tLen = Math.hypot(tx, tz) || 1;
      tx /= tLen;
      tz /= tLen;
      // Perpendicular width vector on XZ plane
      const px = -tz * halfW;
      const pz = tx * halfW;
      const y = Math.max(0.11, curr.y);

      const base = i * 6;
      this.ribbonPos[base] = curr.x - px;
      this.ribbonPos[base + 1] = y;
      this.ribbonPos[base + 2] = curr.z - pz;
      this.ribbonPos[base + 3] = curr.x + px;
      this.ribbonPos[base + 4] = y;
      this.ribbonPos[base + 5] = curr.z + pz;

      this.shadowPos[i * 3] = curr.x;
      this.shadowPos[i * 3 + 1] = 0.06;
      this.shadowPos[i * 3 + 2] = curr.z;
    }

    this.ribbonGeo.setDrawRange(0, (count - 1) * 6);
    this.ribbonGeo.attributes.position.needsUpdate = true;

    this.shadowGeo.setDrawRange(0, count);
    this.shadowGeo.attributes.position.needsUpdate = true;

    // Animated traveling flow dots along arc
    const numDots = Math.min(MAX_DOTS, Math.max(4, Math.floor(count * 0.48)));
    const phase = (elapsed * 1.15) % 1;
    for (let i = 0; i < MAX_DOTS; i++) {
      const dot = this.dotMeshes[i];
      if (i >= numDots) {
        dot.visible = false;
        continue;
      }
      const f = ((i / numDots) + phase) % 1;
      const idxF = f * (count - 1);
      const i0 = Math.floor(idxF);
      const i1 = Math.min(count - 1, i0 + 1);
      const lerp = idxF - i0;
      dot.position.set(
        arc[i0].x + (arc[i1].x - arc[i0].x) * lerp,
        Math.max(0.22, arc[i0].y + (arc[i1].y - arc[i0].y) * lerp),
        arc[i0].z + (arc[i1].z - arc[i0].z) * lerp,
      );
      const s = 0.72 + Math.sin(f * Math.PI) * 0.45;
      dot.scale.setScalar(s);
      dot.visible = true;
    }

    // Target reticle on ground
    const lastPt = arc[count - 1];
    this.reticleGroup.position.set(lastPt.x, 0.08, lastPt.z);
    const pulse = 1.0 + Math.sin(elapsed * 8) * 0.14;
    this.reticleRing.scale.setScalar(pulse);
    this.reticleGroup.visible = preview.type !== 'SHOT' && preview.type !== 'SHOOTOUT_SHOT';

    // Teammate sprint arrow when passing into space
    if (preview.targetPlayerId && preview.interceptPoint && (preview.type === 'PASS' || preview.type === 'THROUGH_BALL' || preview.type === 'LOFT')) {
      const mate = sim.getPlayerById(preview.targetPlayerId);
      if (mate && Math.hypot(mate.pos.x - preview.interceptPoint.x, mate.pos.z - preview.interceptPoint.z) > 1.8) {
        this.sprintPos[0] = mate.pos.x;
        this.sprintPos[1] = 0.16;
        this.sprintPos[2] = mate.pos.z;
        this.sprintPos[3] = preview.interceptPoint.x;
        this.sprintPos[4] = 0.16;
        this.sprintPos[5] = preview.interceptPoint.z;
        this.sprintGeo.attributes.position.needsUpdate = true;
        this.sprintMat.color.setHex(preview.isOffsideWarning ? 0xef4444 : 0x4ade80);
        this.sprintLine.visible = true;

        const dx = preview.interceptPoint.x - mate.pos.x;
        const dz = preview.interceptPoint.z - mate.pos.z;
        const ang = Math.atan2(dx, dz);
        this.sprintHead.position.set(preview.interceptPoint.x, 0.25, preview.interceptPoint.z);
        this.sprintHead.rotation.set(Math.PI / 2, 0, -ang);
        (this.sprintHead.material as THREE.MeshBasicMaterial).color.setHex(preview.isOffsideWarning ? 0xef4444 : 0x4ade80);
        this.sprintHead.visible = true;
      } else {
        this.sprintLine.visible = false;
        this.sprintHead.visible = false;
      }
    } else {
      this.sprintLine.visible = false;
      this.sprintHead.visible = false;
    }

    // 3D Goal Mouth target ring & height guide line
    if ((preview.type === 'SHOT' || preview.type === 'SHOOTOUT_SHOT') && preview.goalTarget) {
      const gt = preview.goalTarget;
      this.goalCrossMat.color.setHex(
        gt.y > GOAL_HEIGHT + 0.04 ? 0xef4444 : gt.y > 1.75 ? 0xfbbf24 : 0x22c55e,
      );
      this.goalMarkerGroup.position.set(gt.x, gt.y, gt.z);
      this.goalRing.scale.setScalar(1.0 + Math.sin(elapsed * 10) * 0.12);
      this.goalMarkerGroup.visible = true;

      this.goalPolePos[0] = gt.x;
      this.goalPolePos[1] = 0.05;
      this.goalPolePos[2] = gt.z;
      this.goalPolePos[3] = gt.x;
      this.goalPolePos[4] = gt.y;
      this.goalPolePos[5] = gt.z;
      this.goalPoleGeo.attributes.position.needsUpdate = true;
      this.goalPole.visible = true;
    } else {
      this.goalMarkerGroup.visible = false;
      this.goalPole.visible = false;
    }

    // Offside line when aiming a forward pass in open play
    const localAtkDir = sim.getAttackDir(localSide);
    if (
      sim.config.offsideEnabled &&
      sim.phase === 'PLAYING' &&
      (preview.type === 'PASS' || preview.type === 'THROUGH_BALL' || preview.type === 'LOFT') &&
      preview.end.x * localAtkDir > -5
    ) {
      const lineX = getOffsideLineX(sim.players, localSide, localAtkDir, sim.ball.pos.x);
      this.offsidePos[0] = lineX;
      this.offsidePos[2] = -HALF_WIDTH;
      this.offsidePos[3] = lineX;
      this.offsidePos[5] = HALF_WIDTH;
      this.offsideGeo.attributes.position.needsUpdate = true;
      this.offsideLine.visible = true;
    } else {
      this.offsideLine.visible = false;
    }
  }
}
