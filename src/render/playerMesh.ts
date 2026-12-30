import * as THREE from 'three';
import type { KitColors, PlayerState } from '../types/game';
import { createJerseyTexture } from './textures';

/**
 * Articulated semi-realistic stylised 3D footballer rig with club jersey,
 * shorts, socks, boots, skin/hair variety, crisp ground ring, and
 * procedural run/kick/slide/dive/celebrate animations.
 */
export class PlayerMesh {
  group = new THREE.Group();
  private bodyPivot = new THREE.Group();
  private headGroup = new THREE.Group();
  private torsoMesh: THREE.Mesh;
  private shortsMesh: THREE.Mesh;
  private leftArm = new THREE.Group();
  private rightArm = new THREE.Group();
  private leftLeg = new THREE.Group();
  private rightLeg = new THREE.Group();
  private ringMesh: THREE.Mesh;
  private ringMat: THREE.MeshBasicMaterial;
  private leftSockMat: THREE.MeshStandardMaterial;
  private rightSockMat: THREE.MeshStandardMaterial;
  private shirtMat: THREE.MeshStandardMaterial;
  private shortsMat: THREE.MeshStandardMaterial;
  private sleeveMat: THREE.MeshStandardMaterial;

  readonly playerId: string;
  private isGk: boolean;

  constructor(
    player: PlayerState,
    kit: KitColors,
    shadowTex: THREE.CanvasTexture,
  ) {
    this.playerId = player.id;
    this.isGk = player.role === 'GK';

    const primaryColor = this.isGk ? kit.gkPrimary : kit.primary;
    const jerseyTex = createJerseyTexture(kit, player.number, this.isGk);

    this.shirtMat = new THREE.MeshStandardMaterial({
      map: jerseyTex,
      roughness: 0.62,
      metalness: 0.04,
    });
    this.sleeveMat = new THREE.MeshStandardMaterial({
      color: primaryColor,
      roughness: 0.62,
    });
    this.shortsMat = new THREE.MeshStandardMaterial({
      color: this.isGk ? kit.gkSecondary : kit.shorts,
      roughness: 0.68,
    });
    this.leftSockMat = new THREE.MeshStandardMaterial({
      color: this.isGk ? kit.gkPrimary : kit.socks,
      roughness: 0.68,
    });
    this.rightSockMat = this.leftSockMat;
    const skinMat = new THREE.MeshStandardMaterial({
      color: player.skinTone,
      roughness: 0.58,
    });
    const hairMat = new THREE.MeshStandardMaterial({
      color: player.hairColor,
      roughness: 0.85,
    });
    const bootMat = new THREE.MeshStandardMaterial({
      color: player.side === 'home' ? '#0f172a' : '#f8fafc',
      roughness: 0.4,
      metalness: 0.15,
    });

    // Contact shadow plane directly under player
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1.55, 1.55),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
      }),
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.025;
    this.group.add(shadowPlane);

    // Selection / possession indicator ring
    this.ringMat = new THREE.MeshBasicMaterial({
      color: '#fbbf24',
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ringMesh = new THREE.Mesh(new THREE.RingGeometry(0.68, 0.90, 28), this.ringMat);
    this.ringMesh.rotation.x = -Math.PI / 2;
    this.ringMesh.position.y = 0.04;
    this.group.add(this.ringMesh);

    // Articulated body hierarchy (pivot near hips so dives/slides tilt cleanly)
    this.bodyPivot.position.y = 0;
    this.group.add(this.bodyPivot);

    // Sculpted Torso (with club jersey texture & back number facing -Z, chest facing +Z)
    this.torsoMesh = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.62, 0.32), this.shirtMat);
    this.torsoMesh.position.y = 1.24;
    this.torsoMesh.castShadow = true;
    this.bodyPivot.add(this.torsoMesh);

    // Shorts / pelvis
    this.shortsMesh = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.30, 0.31), this.shortsMat);
    this.shortsMesh.position.y = 0.84;
    this.shortsMesh.castShadow = true;
    this.bodyPivot.add(this.shortsMesh);

    // Head + neck + stylised hair cap
    this.headGroup.position.set(0, 1.72, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.20, 14, 12), skinMat);
    head.castShadow = true;
    this.headGroup.add(head);

    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.212, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.56),
      hairMat,
    );
    hair.position.set(0, 0.03, -0.02);
    this.headGroup.add(hair);
    this.bodyPivot.add(this.headGroup);

    // Arms
    this.buildArm(this.leftArm, -0.37, this.sleeveMat, skinMat);
    this.buildArm(this.rightArm, 0.37, this.sleeveMat, skinMat);

    // Legs with socks & boots
    this.buildLeg(this.leftLeg, -0.15, skinMat, this.leftSockMat, bootMat);
    this.buildLeg(this.rightLeg, 0.15, skinMat, this.rightSockMat, bootMat);
  }

  private buildArm(
    pivot: THREE.Group,
    xOffset: number,
    sleeveMat: THREE.Material,
    skinMat: THREE.Material,
  ): void {
    pivot.position.set(xOffset, 1.48, 0);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.074, 0.24, 8), sleeveMat);
    sleeve.position.y = -0.1;
    sleeve.castShadow = true;
    pivot.add(sleeve);

    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.058, 0.34, 8), skinMat);
    forearm.position.y = -0.36;
    pivot.add(forearm);

    this.bodyPivot.add(pivot);
  }

  private buildLeg(
    pivot: THREE.Group,
    xOffset: number,
    skinMat: THREE.Material,
    sockMat: THREE.Material,
    bootMat: THREE.Material,
  ): void {
    pivot.position.set(xOffset, 0.78, 0);
    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.088, 0.34, 8), skinMat);
    thigh.position.y = -0.16;
    thigh.castShadow = true;
    pivot.add(thigh);

    const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.072, 0.36, 8), sockMat);
    sock.position.y = -0.49;
    sock.castShadow = true;
    pivot.add(sock);

    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.10, 0.26), bootMat);
    boot.position.set(0, -0.71, 0.06);
    pivot.add(boot);

    this.bodyPivot.add(pivot);
  }

  updateKit(player: PlayerState, kit: KitColors): void {
    const primary = this.isGk ? kit.gkPrimary : kit.primary;
    this.shirtMat.map = createJerseyTexture(kit, player.number, this.isGk);
    this.shirtMat.needsUpdate = true;
    this.sleeveMat.color.set(primary);
    this.shortsMat.color.set(this.isGk ? kit.gkSecondary : kit.shorts);
    this.leftSockMat.color.set(this.isGk ? kit.gkPrimary : kit.socks);
  }

  updateFromState(
    player: PlayerState,
    ringColor: string | null,
    ringOpacity: number,
    pulsePhase: number,
  ): void {
    this.group.position.set(player.pos.x, 0, player.pos.z);
    this.group.rotation.y = player.facing;

    // Selection/carrier ring
    if (ringColor && ringOpacity > 0.01) {
      this.ringMat.color.set(ringColor);
      this.ringMat.opacity = ringOpacity;
      const sc = 1.0 + Math.sin(pulsePhase * 6) * 0.07;
      this.ringMesh.scale.set(sc, sc, 1);
    } else {
      this.ringMat.opacity = 0;
    }

    const speed = Math.hypot(player.vel.x, player.vel.z);
    const t = player.animTime;

    // Reset body pivot transform
    this.bodyPivot.position.set(0, 0, 0);
    this.bodyPivot.rotation.set(0, 0, 0);
    this.leftArm.rotation.set(0, 0, 0.14);
    this.rightArm.rotation.set(0, 0, -0.14);
    this.leftLeg.rotation.set(0, 0, 0);
    this.rightLeg.rotation.set(0, 0, 0);

    switch (player.animState) {
      case 'run': {
        const freq = 8.5 + speed * 0.7;
        const swing = Math.min(0.85, 0.22 + speed * 0.075);
        const s = Math.sin(t * freq);
        this.leftLeg.rotation.x = s * swing;
        this.rightLeg.rotation.x = -s * swing;
        this.leftArm.rotation.x = -s * swing * 0.72;
        this.rightArm.rotation.x = s * swing * 0.72;
        this.bodyPivot.rotation.x = 0.08 + speed * 0.012;
        this.bodyPivot.position.y = Math.abs(Math.sin(t * freq)) * 0.075;
        break;
      }
      case 'kick': {
        const p = Math.min(1, t / 0.28);
        const kickAng = Math.sin(p * Math.PI) * 1.15;
        this.rightLeg.rotation.x = -kickAng + 0.25;
        this.leftLeg.rotation.x = 0.22;
        this.leftArm.rotation.x = -0.65 * Math.sin(p * Math.PI);
        this.rightArm.rotation.x = 0.45 * Math.sin(p * Math.PI);
        this.bodyPivot.rotation.x = -0.12 * Math.sin(p * Math.PI);
        break;
      }
      case 'slide': {
        this.bodyPivot.position.y = -0.58;
        this.bodyPivot.rotation.x = -1.18;
        this.rightLeg.rotation.x = -0.25;
        this.leftLeg.rotation.x = 0.45;
        this.leftArm.rotation.z = 0.9;
        this.rightArm.rotation.z = -0.9;
        break;
      }
      case 'dive': {
        const sign = player.diveDir.z >= 0 ? 1 : -1;
        this.bodyPivot.position.y = 0.42 + Math.sin(Math.min(1, t / 0.44) * Math.PI) * 0.55;
        this.bodyPivot.rotation.z = sign * 1.38;
        this.leftArm.rotation.z = 2.6;
        this.rightArm.rotation.z = -2.6;
        this.leftLeg.rotation.z = -0.25;
        this.rightLeg.rotation.z = 0.25;
        break;
      }
      case 'celebrate': {
        const s = Math.sin(t * 11);
        this.leftLeg.rotation.x = s * 0.65;
        this.rightLeg.rotation.x = -s * 0.65;
        this.leftArm.rotation.z = 1.45;
        this.rightArm.rotation.z = -1.45;
        this.bodyPivot.position.y = Math.abs(Math.sin(t * 9)) * 0.14;
        break;
      }
      default: {
        // Gentle idle breathing
        const b = Math.sin(t * 2.4) * 0.02;
        this.bodyPivot.position.y = b;
        this.leftArm.rotation.z = 0.16 + b;
        this.rightArm.rotation.z = -0.16 - b;
        break;
      }
    }
  }
}
