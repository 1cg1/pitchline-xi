import * as THREE from 'three';
import type { MatchSimulation } from '../engine/simulation';
import type { DrawPreview, TeamSide } from '../types/game';
import { createJerseyTexture } from './textures';

const PLAYER_COUNT = 22;

interface PlayerRig {
  id: string;
  root: THREE.Object3D;
  bodyPivot: THREE.Object3D;
  leftArm: THREE.Object3D;
  rightArm: THREE.Object3D;
  leftLeg: THREE.Object3D;
  rightLeg: THREE.Object3D;
  torsoMesh: THREE.Mesh;
  shirtMat: THREE.MeshLambertMaterial;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  ringVisible: boolean;
  lastRingColor: string;
  isGk: boolean;
}

/**
 * Instanced batch renderer for all 22 articulated footballers.
 * Cuts ~330 individual draw calls down to ~32 draw calls total while preserving
 * full procedural run/kick/slide/dive/celebrate animations, club jerseys, and numbers.
 *
 * Includes a single-draw-call directional sun-shadow plane layer so LOW/MED presets
 * render crisp afternoon player shadows with ZERO shadow-map pass!
 */
export class PlayerBatchRenderer {
  group = new THREE.Group();
  private rigs: PlayerRig[] = [];

  // 10 shared InstancedMeshes across all 22 players
  private contactShadows: THREE.InstancedMesh;
  private sunShadows: THREE.InstancedMesh;
  private shortsInst: THREE.InstancedMesh;
  private headsInst: THREE.InstancedMesh;
  private hairsInst: THREE.InstancedMesh;
  private sleevesInst: THREE.InstancedMesh;
  private forearmsInst: THREE.InstancedMesh;
  private thighsInst: THREE.InstancedMesh;
  private socksInst: THREE.InstancedMesh;
  private bootsInst: THREE.InstancedMesh;

  // Precomputed static local offsets relative to each pivot
  private offShorts = new THREE.Matrix4().makeTranslation(0, 0.84, 0);
  private offHead = new THREE.Matrix4().makeTranslation(0, 1.72, 0);
  private offHair = new THREE.Matrix4().makeTranslation(0, 1.75, -0.02);
  private offSleeve = new THREE.Matrix4().makeTranslation(0, -0.1, 0);
  private offForearm = new THREE.Matrix4().makeTranslation(0, -0.36, 0);
  private offThigh = new THREE.Matrix4().makeTranslation(0, -0.16, 0);
  private offSock = new THREE.Matrix4().makeTranslation(0, -0.49, 0);
  private offBoot = new THREE.Matrix4().makeTranslation(0, -0.71, 0.06);

  private tmpMat = new THREE.Matrix4();
  private tmpObj = new THREE.Object3D();
  private tmpColor = new THREE.Color();

  constructor(sim: MatchSimulation, shadowTex: THREE.CanvasTexture) {
    const lambertWhite = new THREE.MeshLambertMaterial({ color: 0xffffff });

    // Contact shadows (1 draw call for all 22 players)
    const contactGeo = new THREE.PlaneGeometry(1.45, 1.45);
    contactGeo.rotateX(-Math.PI / 2);
    const contactMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });
    this.contactShadows = new THREE.InstancedMesh(contactGeo, contactMat, PLAYER_COUNT);
    this.contactShadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.contactShadows.frustumCulled = false;

    // Directional afternoon sun shadows (1 draw call, replaces expensive real-time shadow pass!)
    const sunGeo = new THREE.PlaneGeometry(1.15, 2.25);
    sunGeo.rotateX(-Math.PI / 2);
    sunGeo.rotateY(Math.atan2(-0.46, -0.52));
    const sunMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.sunShadows = new THREE.InstancedMesh(sunGeo, sunMat, PLAYER_COUNT);
    this.sunShadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sunShadows.frustumCulled = false;

    // Shared articulated body part InstancedMeshes
    this.shortsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.54, 0.30, 0.31), lambertWhite, PLAYER_COUNT);
    this.headsInst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.20, 10, 8), lambertWhite, PLAYER_COUNT);
    this.hairsInst = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.212, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.56),
      lambertWhite,
      PLAYER_COUNT,
    );
    this.sleevesInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.082, 0.074, 0.24, 6), lambertWhite, PLAYER_COUNT * 2);
    this.forearmsInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.068, 0.058, 0.34, 6), lambertWhite, PLAYER_COUNT * 2);
    this.thighsInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.105, 0.088, 0.34, 6), lambertWhite, PLAYER_COUNT * 2);
    this.socksInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.085, 0.072, 0.36, 6), lambertWhite, PLAYER_COUNT * 2);
    this.bootsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.10, 0.26), lambertWhite, PLAYER_COUNT * 2);

    const dynamicInstanced = [
      this.shortsInst,
      this.headsInst,
      this.hairsInst,
      this.sleevesInst,
      this.forearmsInst,
      this.thighsInst,
      this.socksInst,
      this.bootsInst,
    ];
    for (const im of dynamicInstanced) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      this.group.add(im);
    }
    this.shortsInst.castShadow = true;
    this.headsInst.castShadow = true;

    this.group.add(this.sunShadows, this.contactShadows);

    // Lightweight pivots + textured jersey torso + optional selection ring per player
    const torsoGeo = new THREE.BoxGeometry(0.56, 0.62, 0.32);
    const ringGeo = new THREE.RingGeometry(0.68, 0.90, 24);
    ringGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < sim.players.length; i++) {
      const p = sim.players[i];
      const isGk = p.role === 'GK';
      const kit = p.side === 'home' ? sim.homeClub.kits : sim.awayActiveKit;

      const root = new THREE.Object3D();
      const bodyPivot = new THREE.Object3D();
      const leftArm = new THREE.Object3D();
      const rightArm = new THREE.Object3D();
      const leftLeg = new THREE.Object3D();
      const rightLeg = new THREE.Object3D();

      leftArm.position.set(-0.37, 1.48, 0);
      rightArm.position.set(0.37, 1.48, 0);
      leftLeg.position.set(-0.15, 0.78, 0);
      rightLeg.position.set(0.15, 0.78, 0);

      const shirtMat = new THREE.MeshLambertMaterial({
        map: createJerseyTexture(kit, p.number, isGk),
      });
      const torsoMesh = new THREE.Mesh(torsoGeo, shirtMat);
      torsoMesh.position.y = 1.24;
      bodyPivot.add(torsoMesh, leftArm, rightArm, leftLeg, rightLeg);

      const ringMat = new THREE.MeshBasicMaterial({
        color: '#fbbf24',
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.position.y = 0.04;
      ringMesh.visible = false;

      root.add(bodyPivot, ringMesh);
      this.group.add(root);

      this.rigs.push({
        id: p.id,
        root,
        bodyPivot,
        leftArm,
        rightArm,
        leftLeg,
        rightLeg,
        torsoMesh,
        shirtMat,
        ringMesh,
        ringMat,
        ringVisible: false,
        lastRingColor: '',
        isGk,
      });
    }

    this.updateKits(sim);
  }

  setSunShadowsVisible(visible: boolean): void {
    this.sunShadows.visible = visible;
  }

  setCastShadows(enabled: boolean): void {
    this.shortsInst.castShadow = enabled;
    this.headsInst.castShadow = enabled;
    for (const rig of this.rigs) {
      rig.torsoMesh.castShadow = enabled;
    }
  }

  updateKits(sim: MatchSimulation): void {
    for (let i = 0; i < sim.players.length && i < this.rigs.length; i++) {
      const p = sim.players[i];
      const rig = this.rigs[i];
      const kit = p.side === 'home' ? sim.homeClub.kits : sim.awayActiveKit;
      const isGk = rig.isGk;

      rig.shirtMat.map = createJerseyTexture(kit, p.number, isGk);
      rig.shirtMat.needsUpdate = true;

      this.tmpColor.set(isGk ? kit.gkSecondary : kit.shorts);
      this.shortsInst.setColorAt(i, this.tmpColor);

      this.tmpColor.set(p.skinTone);
      this.headsInst.setColorAt(i, this.tmpColor);
      this.forearmsInst.setColorAt(i * 2, this.tmpColor);
      this.forearmsInst.setColorAt(i * 2 + 1, this.tmpColor);
      this.thighsInst.setColorAt(i * 2, this.tmpColor);
      this.thighsInst.setColorAt(i * 2 + 1, this.tmpColor);

      this.tmpColor.set(p.hairColor);
      this.hairsInst.setColorAt(i, this.tmpColor);

      this.tmpColor.set(isGk ? kit.gkPrimary : kit.primary);
      this.sleevesInst.setColorAt(i * 2, this.tmpColor);
      this.sleevesInst.setColorAt(i * 2 + 1, this.tmpColor);

      this.tmpColor.set(isGk ? kit.gkPrimary : kit.socks);
      this.socksInst.setColorAt(i * 2, this.tmpColor);
      this.socksInst.setColorAt(i * 2 + 1, this.tmpColor);

      this.tmpColor.set(p.side === 'home' ? '#0f172a' : '#f8fafc');
      this.bootsInst.setColorAt(i * 2, this.tmpColor);
      this.bootsInst.setColorAt(i * 2 + 1, this.tmpColor);
    }

    const colorMeshes = [
      this.shortsInst,
      this.headsInst,
      this.hairsInst,
      this.sleevesInst,
      this.forearmsInst,
      this.thighsInst,
      this.socksInst,
      this.bootsInst,
    ];
    for (const im of colorMeshes) {
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }

  update(
    sim: MatchSimulation,
    preview: DrawPreview | null,
    localSide: TeamSide,
    elapsed: number,
  ): void {
    const ownerId = sim.ball.ownerId;
    const owner = ownerId ? sim.getPlayerById(ownerId) : null;
    const intendedId = sim.ball.passInProgress ? sim.ball.intendedReceiverId : null;
    const useSunBlob = this.sunShadows.visible;

    const isLocalDefending =
      sim.phase === 'PLAYING' &&
      ((owner !== null && owner.side !== localSide) ||
        (owner === null && sim.ball.lastTouchSide !== localSide));
    const localMentality = localSide === 'home' ? sim.mentality : sim.awayMentality;
    const selectedDefId =
      isLocalDefending
        ? localSide === 'home'
          ? sim.selectedDefenderHomeId
          : sim.selectedDefenderAwayId
        : null;
    let primaryDefId: string | null = null;
    let secondaryDefId: string | null = null;
    if (isLocalDefending && (localMentality === 'high-press' || localMentality === 'low-block')) {
      const bx = sim.ball.pos.x;
      const bz = sim.ball.pos.z;
      let d1 = Infinity;
      let d2 = Infinity;
      for (const cand of sim.players) {
        if (cand.side !== localSide || cand.role === 'GK' || cand.id === selectedDefId) continue;
        const d = Math.hypot(cand.pos.x - bx, cand.pos.z - bz);
        if (d < d1) {
          d2 = d1;
          secondaryDefId = primaryDefId;
          d1 = d;
          primaryDefId = cand.id;
        } else if (d < d2) {
          d2 = d;
          secondaryDefId = cand.id;
        }
      }
    }

    for (let i = 0; i < sim.players.length && i < this.rigs.length; i++) {
      const p = sim.players[i];
      const rig = this.rigs[i];

      rig.root.position.set(p.pos.x, 0, p.pos.z);
      rig.root.rotation.y = p.facing;

      // Selection ring
      let ringColor: string | null = null;
      let ringOpacity = 0;
      if (ownerId === p.id) {
        ringColor = p.side === localSide ? '#fbbf24' : '#f43f5e';
        ringOpacity = 0.92;
      } else if (isLocalDefending && p.id === selectedDefId) {
        ringColor = '#22c55e';
        ringOpacity = 0.95;
      } else if (preview?.type === 'DEFEND_SELECT' && preview.actorId === p.id) {
        ringColor = '#4ade80';
        ringOpacity = 0.9;
      } else if (preview?.targetPlayerId === p.id) {
        ringColor = preview.isOffsideWarning ? '#ef4444' : '#4ade80';
        ringOpacity = 0.9;
      } else if (preview?.actorId === p.id && p.side === localSide) {
        ringColor = '#38bdf8';
        ringOpacity = 0.85;
      } else if (intendedId === p.id && p.side === localSide) {
        ringColor = '#22d3ee';
        ringOpacity = 0.78;
      } else if (p.side === localSide && p.manualOrder && sim.clock < p.manualOrder.expiresAt) {
        ringColor =
          p.manualOrder.type === 'press'
            ? '#f43f5e'
            : p.manualOrder.type === 'mark'
              ? '#38bdf8'
              : '#4ade80';
        ringOpacity = p.manualOrder.type === 'press' ? 0.85 : 0.72;
      } else if (isLocalDefending && localMentality === 'high-press' && p.id === primaryDefId) {
        ringColor = '#f43f5e';
        ringOpacity = 0.85;
      } else if (
        isLocalDefending &&
        localMentality === 'low-block' &&
        (p.id === primaryDefId || p.id === secondaryDefId)
      ) {
        ringColor = '#38bdf8';
        ringOpacity = 0.78;
      }

      if (ringColor && ringOpacity > 0.01) {
        if (!rig.ringVisible) {
          rig.ringMesh.visible = true;
          rig.ringVisible = true;
        }
        if (ringColor !== rig.lastRingColor) {
          rig.ringMat.color.set(ringColor);
          rig.lastRingColor = ringColor;
        }
        rig.ringMat.opacity = ringOpacity;
        rig.ringMesh.scale.setScalar(1.0 + Math.sin(elapsed * 6) * 0.07);
      } else if (rig.ringVisible) {
        rig.ringMesh.visible = false;
        rig.ringVisible = false;
      }

      // Procedural limb animation
      const speed = Math.hypot(p.vel.x, p.vel.z);
      const t = p.animTime;
      rig.bodyPivot.position.set(0, 0, 0);
      rig.bodyPivot.rotation.set(0, 0, 0);
      rig.leftArm.rotation.set(0, 0, 0.14);
      rig.rightArm.rotation.set(0, 0, -0.14);
      rig.leftLeg.rotation.set(0, 0, 0);
      rig.rightLeg.rotation.set(0, 0, 0);

      switch (p.animState) {
        case 'run': {
          const freq = 8.5 + speed * 0.7;
          const swing = Math.min(0.85, 0.22 + speed * 0.075);
          const s = Math.sin(t * freq);
          rig.leftLeg.rotation.x = s * swing;
          rig.rightLeg.rotation.x = -s * swing;
          rig.leftArm.rotation.x = -s * swing * 0.72;
          rig.rightArm.rotation.x = s * swing * 0.72;
          rig.bodyPivot.rotation.x = 0.08 + speed * 0.012;
          rig.bodyPivot.position.y = Math.abs(Math.sin(t * freq)) * 0.075;
          break;
        }
        case 'kick': {
          const pr = Math.min(1, t / 0.28);
          const kickAng = Math.sin(pr * Math.PI) * 1.15;
          rig.rightLeg.rotation.x = -kickAng + 0.25;
          rig.leftLeg.rotation.x = 0.22;
          rig.leftArm.rotation.x = -0.65 * Math.sin(pr * Math.PI);
          rig.rightArm.rotation.x = 0.45 * Math.sin(pr * Math.PI);
          rig.bodyPivot.rotation.x = -0.12 * Math.sin(pr * Math.PI);
          break;
        }
        case 'slide': {
          rig.bodyPivot.position.y = -0.58;
          rig.bodyPivot.rotation.x = -1.18;
          rig.rightLeg.rotation.x = -0.25;
          rig.leftLeg.rotation.x = 0.45;
          rig.leftArm.rotation.z = 0.9;
          rig.rightArm.rotation.z = -0.9;
          break;
        }
        case 'dive': {
          const sign = p.diveDir.z >= 0 ? 1 : -1;
          rig.bodyPivot.position.y = 0.42 + Math.sin(Math.min(1, t / 0.44) * Math.PI) * 0.55;
          rig.bodyPivot.rotation.z = sign * 1.38;
          rig.leftArm.rotation.z = 2.6;
          rig.rightArm.rotation.z = -2.6;
          rig.leftLeg.rotation.z = -0.25;
          rig.rightLeg.rotation.z = 0.25;
          break;
        }
        case 'celebrate': {
          const s = Math.sin(t * 11);
          rig.leftLeg.rotation.x = s * 0.65;
          rig.rightLeg.rotation.x = -s * 0.65;
          rig.leftArm.rotation.z = 1.45;
          rig.rightArm.rotation.z = -1.45;
          rig.bodyPivot.position.y = Math.abs(Math.sin(t * 9)) * 0.14;
          break;
        }
        default: {
          const b = Math.sin(t * 2.4) * 0.02;
          rig.bodyPivot.position.y = b;
          rig.leftArm.rotation.z = 0.16 + b;
          rig.rightArm.rotation.z = -0.16 - b;
          break;
        }
      }

      // Compute world matrices for this rig's lightweight pivots once
      rig.root.updateMatrixWorld(true);

      const bw = rig.bodyPivot.matrixWorld;
      this.tmpMat.multiplyMatrices(bw, this.offShorts);
      this.shortsInst.setMatrixAt(i, this.tmpMat);

      this.tmpMat.multiplyMatrices(bw, this.offHead);
      this.headsInst.setMatrixAt(i, this.tmpMat);

      this.tmpMat.multiplyMatrices(bw, this.offHair);
      this.hairsInst.setMatrixAt(i, this.tmpMat);

      // Left / Right arm segments
      const la = rig.leftArm.matrixWorld;
      const ra = rig.rightArm.matrixWorld;
      this.tmpMat.multiplyMatrices(la, this.offSleeve);
      this.sleevesInst.setMatrixAt(i * 2, this.tmpMat);
      this.tmpMat.multiplyMatrices(ra, this.offSleeve);
      this.sleevesInst.setMatrixAt(i * 2 + 1, this.tmpMat);

      this.tmpMat.multiplyMatrices(la, this.offForearm);
      this.forearmsInst.setMatrixAt(i * 2, this.tmpMat);
      this.tmpMat.multiplyMatrices(ra, this.offForearm);
      this.forearmsInst.setMatrixAt(i * 2 + 1, this.tmpMat);

      // Left / Right leg segments
      const ll = rig.leftLeg.matrixWorld;
      const rl = rig.rightLeg.matrixWorld;
      this.tmpMat.multiplyMatrices(ll, this.offThigh);
      this.thighsInst.setMatrixAt(i * 2, this.tmpMat);
      this.tmpMat.multiplyMatrices(rl, this.offThigh);
      this.thighsInst.setMatrixAt(i * 2 + 1, this.tmpMat);

      this.tmpMat.multiplyMatrices(ll, this.offSock);
      this.socksInst.setMatrixAt(i * 2, this.tmpMat);
      this.tmpMat.multiplyMatrices(rl, this.offSock);
      this.socksInst.setMatrixAt(i * 2 + 1, this.tmpMat);

      this.tmpMat.multiplyMatrices(ll, this.offBoot);
      this.bootsInst.setMatrixAt(i * 2, this.tmpMat);
      this.tmpMat.multiplyMatrices(rl, this.offBoot);
      this.bootsInst.setMatrixAt(i * 2 + 1, this.tmpMat);

      // Contact shadow blob directly under player
      this.tmpObj.position.set(p.pos.x, 0.025, p.pos.z);
      this.tmpObj.rotation.set(0, 0, 0);
      this.tmpObj.scale.setScalar(1);
      this.tmpObj.updateMatrix();
      this.contactShadows.setMatrixAt(i, this.tmpObj.matrix);

      // Elongated afternoon sun shadow blob (only updated when real-time shadows are off)
      if (useSunBlob) {
        this.tmpObj.position.set(p.pos.x - 0.56, 0.02, p.pos.z - 0.64);
        this.tmpObj.updateMatrix();
        this.sunShadows.setMatrixAt(i, this.tmpObj.matrix);
      }
    }

    this.shortsInst.instanceMatrix.needsUpdate = true;
    this.headsInst.instanceMatrix.needsUpdate = true;
    this.hairsInst.instanceMatrix.needsUpdate = true;
    this.sleevesInst.instanceMatrix.needsUpdate = true;
    this.forearmsInst.instanceMatrix.needsUpdate = true;
    this.thighsInst.instanceMatrix.needsUpdate = true;
    this.socksInst.instanceMatrix.needsUpdate = true;
    this.bootsInst.instanceMatrix.needsUpdate = true;
    this.contactShadows.instanceMatrix.needsUpdate = true;
    if (useSunBlob) {
      this.sunShadows.instanceMatrix.needsUpdate = true;
    }
  }
}
