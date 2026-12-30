import * as THREE from 'three';
import { BALL_RADIUS } from '../engine/constants';
import type { MatchSimulation } from '../engine/simulation';
import type { CameraMode, DrawPreview, MatchEvent, TeamSide, Vec2, Vec3 } from '../types/game';
import { CameraRig } from './cameraRig';
import { PitchScene } from './pitchScene';
import { PlayerMesh } from './playerMesh';
import { createBallTexture, createShadowBlobTexture } from './textures';
import { TrajectoryView } from './trajectoryView';

const TRAIL_COUNT = 22;
const MAX_PARTICLES = 96;

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private pitchScene: PitchScene;
  private playerMeshes = new Map<string, PlayerMesh>();
  private trajectoryView = new TrajectoryView();
  private cameraRig = new CameraRig();

  private ballMesh: THREE.Mesh;
  private ballShadow: THREE.Mesh;
  private shadowTex: THREE.CanvasTexture;

  // Tapered ball motion trail ribbon
  private trailHistory: Vec3[] = [];
  private trailPos: Float32Array;
  private trailGeo: THREE.BufferGeometry;
  private trailMat: THREE.MeshBasicMaterial;
  private trailMesh: THREE.Mesh;

  // Single InstancedMesh particle pool (1 draw call total, zero runtime allocations)
  private particleInstanced: THREE.InstancedMesh;
  private pActive = new Uint8Array(MAX_PARTICLES);
  private pPosX = new Float32Array(MAX_PARTICLES);
  private pPosY = new Float32Array(MAX_PARTICLES);
  private pPosZ = new Float32Array(MAX_PARTICLES);
  private pVelX = new Float32Array(MAX_PARTICLES);
  private pVelY = new Float32Array(MAX_PARTICLES);
  private pVelZ = new Float32Array(MAX_PARTICLES);
  private pRotX = new Float32Array(MAX_PARTICLES);
  private pRotY = new Float32Array(MAX_PARTICLES);
  private pRotSpeed = new Float32Array(MAX_PARTICLES);
  private pLife = new Float32Array(MAX_PARTICLES);
  private pMaxLife = new Float32Array(MAX_PARTICLES);
  private pCursor = 0;
  private activeParticleCount = 0;
  private tmpObj = new THREE.Object3D();
  private tmpColor = new THREE.Color();

  // Raycaster for exact ground picking (cached rect avoids layout reflow on pointermove)
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private ndc = new THREE.Vector2();
  private hitVec = new THREE.Vector3();
  private projVec = new THREE.Vector3();
  private canvasRect: DOMRect;

  // Adaptive one-way DPR safety step-down for slower laptop GPUs
  private currentDpr: number;
  private dprCheckFrames = 0;
  private dprCheckAccumMs = 0;
  private dprDropped = false;

  private elapsed = 0;
  private lastHomeKitId = '';
  private lastAwayKitId = '';

  constructor(container: HTMLElement, sim: MatchSimulation) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.currentDpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.renderer.setPixelRatio(this.currentDpr);
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    container.appendChild(this.renderer.domElement);
    this.canvasRect = this.renderer.domElement.getBoundingClientRect();

    this.scene.background = new THREE.Color('#234c70');
    this.scene.fog = new THREE.Fog('#5d8bb0', 115, 255);

    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(42, aspect, 0.5, 420);

    // Pitch & stadium
    this.pitchScene = new PitchScene(sim.homeClub.kits.primary, sim.awayActiveKit.primary);
    this.scene.add(this.pitchScene.group);
    this.scene.add(this.trajectoryView.group);

    this.shadowTex = createShadowBlobTexture();

    // 3D Match Ball + contact shadow (MeshPhong keeps crisp specular highlight cheaply)
    const ballTex = createBallTexture();
    this.ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_RADIUS, 16, 12),
      new THREE.MeshPhongMaterial({
        map: ballTex,
        shininess: 55,
        specular: '#94a3b8',
      }),
    );
    this.ballMesh.castShadow = true;
    this.scene.add(this.ballMesh);

    this.ballShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.85, 0.85),
      new THREE.MeshBasicMaterial({
        map: this.shadowTex,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.ballShadow.rotation.x = -Math.PI / 2;
    this.ballShadow.position.y = 0.03;
    this.scene.add(this.ballShadow);

    // Motion trail ribbon behind fast passes & shots
    this.trailPos = new Float32Array(TRAIL_COUNT * 2 * 3);
    const trailIndices: number[] = [];
    for (let i = 0; i < TRAIL_COUNT - 1; i++) {
      const a = i * 2;
      trailIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.trailGeo = new THREE.BufferGeometry();
    this.trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    this.trailGeo.setIndex(trailIndices);
    this.trailGeo.setDrawRange(0, 0);
    this.trailMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.trailMesh = new THREE.Mesh(this.trailGeo, this.trailMat);
    this.trailMesh.frustumCulled = false;
    this.scene.add(this.trailMesh);

    // Pre-allocated InstancedMesh particle pool (1 draw call for all grass sprays + confetti)
    const particleGeo = new THREE.PlaneGeometry(0.28, 0.28);
    const particleMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.particleInstanced = new THREE.InstancedMesh(particleGeo, particleMat, MAX_PARTICLES);
    this.particleInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleInstanced.frustumCulled = false;
    this.particleInstanced.count = 0;
    // Initialize instanceColor and hide unused matrices until spawned
    this.tmpColor.setHex(0xffffff);
    this.tmpObj.position.set(0, -100, 0);
    this.tmpObj.scale.setScalar(0);
    this.tmpObj.updateMatrix();
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particleInstanced.setColorAt(i, this.tmpColor);
      this.particleInstanced.setMatrixAt(i, this.tmpObj.matrix);
    }
    this.particleInstanced.instanceMatrix.needsUpdate = true;
    this.scene.add(this.particleInstanced);

    this.syncPlayers(sim);
    this.lastHomeKitId = sim.homeClub.id;
    this.lastAwayKitId = sim.awayClub.id + sim.awayActiveKit.primary;
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.canvasRect = this.renderer.domElement.getBoundingClientRect();
  }

  /** Project a client viewport coordinate onto the ground pitch plane (y = 0). */
  screenToPitch(clientX: number, clientY: number): Vec2 | null {
    if (this.canvasRect.width <= 0 || this.canvasRect.height <= 0) {
      this.canvasRect = this.renderer.domElement.getBoundingClientRect();
      if (this.canvasRect.width <= 0 || this.canvasRect.height <= 0) return null;
    }
    this.ndc.x = ((clientX - this.canvasRect.left) / this.canvasRect.width) * 2 - 1;
    this.ndc.y = -((clientY - this.canvasRect.top) / this.canvasRect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.groundPlane, this.hitVec);
    if (!hit) return null;
    return { x: hit.x, z: hit.z };
  }

  /** Project a world 3D coordinate to screen pixel coordinates. */
  worldToScreen(pos: Vec3): { x: number; y: number } {
    this.projVec.set(pos.x, pos.y, pos.z);
    this.projVec.project(this.camera);
    const rect = this.canvasRect;
    return {
      x: ((this.projVec.x + 1) / 2) * rect.width + rect.left,
      y: ((-this.projVec.y + 1) / 2) * rect.height + rect.top,
    };
  }

  syncPlayers(sim: MatchSimulation): void {
    const awayKey = sim.awayClub.id + sim.awayActiveKit.primary;
    const kitsChanged = this.lastHomeKitId !== sim.homeClub.id || this.lastAwayKitId !== awayKey;

    if (this.playerMeshes.size === 0) {
      for (const p of sim.players) {
        const kit = p.side === 'home' ? sim.homeClub.kits : sim.awayActiveKit;
        const pm = new PlayerMesh(p, kit, this.shadowTex);
        this.playerMeshes.set(p.id, pm);
        this.scene.add(pm.group);
      }
      this.lastHomeKitId = sim.homeClub.id;
      this.lastAwayKitId = awayKey;
      return;
    }

    if (kitsChanged) {
      for (const p of sim.players) {
        const pm = this.playerMeshes.get(p.id);
        const kit = p.side === 'home' ? sim.homeClub.kits : sim.awayActiveKit;
        pm?.updateKit(p, kit);
      }
      this.pitchScene.updateClubTheme(sim.homeClub.kits.primary, sim.awayActiveKit.primary);
      this.lastHomeKitId = sim.homeClub.id;
      this.lastAwayKitId = awayKey;
    }
  }

  triggerEvents(events: MatchEvent[]): void {
    for (const ev of events) {
      if ((ev.type === 'KICK' || ev.type === 'SHOT' || ev.type === 'TACKLE') && ev.pos) {
        this.spawnBurst(ev.pos, ev.type === 'SHOT' ? 14 : 7, ['#4ade80', '#166534', '#fde68a'], 5.5, 0.55);
      } else if (ev.type === 'GOAL' && ev.pos) {
        this.spawnBurst(
          { x: ev.pos.x, y: 2.2, z: ev.pos.z },
          46,
          ['#fbbf24', '#38bdf8', '#f8fafc', '#4ade80', '#f43f5e'],
          10.5,
          2.2,
        );
      }
    }
  }

  private spawnBurst(
    origin: Vec3,
    count: number,
    palette: string[],
    speed: number,
    life: number,
  ): void {
    let colorDirty = false;
    for (let i = 0; i < count; i++) {
      const idx = this.pCursor;
      this.pCursor = (this.pCursor + 1) % MAX_PARTICLES;
      if (!this.pActive[idx]) this.activeParticleCount++;
      this.pActive[idx] = 1;
      this.pPosX[idx] = origin.x;
      this.pPosY[idx] = origin.y + 0.12;
      this.pPosZ[idx] = origin.z;
      const ang = Math.random() * Math.PI * 2;
      const spd = speed * (0.4 + Math.random() * 0.7);
      this.pVelX[idx] = Math.cos(ang) * spd;
      this.pVelY[idx] = 2.5 + Math.random() * speed * 0.6;
      this.pVelZ[idx] = Math.sin(ang) * spd;
      this.pRotX[idx] = 0;
      this.pRotY[idx] = 0;
      this.pRotSpeed[idx] = (Math.random() - 0.5) * 14;
      this.pLife[idx] = life;
      this.pMaxLife[idx] = life;

      this.tmpColor.set(palette[i % palette.length]);
      this.particleInstanced.setColorAt(idx, this.tmpColor);
      colorDirty = true;
    }
    if (colorDirty && this.particleInstanced.instanceColor) {
      this.particleInstanced.instanceColor.needsUpdate = true;
    }
  }

  render(
    sim: MatchSimulation,
    preview: DrawPreview | null,
    cameraMode: CameraMode,
    realDt: number,
    localSide: TeamSide = 'home',
  ): void {
    this.elapsed += realDt;
    this.syncPlayers(sim);

    // One-way adaptive DPR fallback if a laptop sustains > 23ms average frame time
    if (!this.dprDropped && this.currentDpr > 1.0 && sim.phase === 'PLAYING') {
      this.dprCheckFrames++;
      this.dprCheckAccumMs += realDt * 1000;
      if (this.dprCheckFrames >= 90) {
        const avgMs = this.dprCheckAccumMs / this.dprCheckFrames;
        if (avgMs > 23) {
          this.currentDpr = 1.0;
          this.renderer.setPixelRatio(1.0);
          this.dprDropped = true;
        }
        this.dprCheckFrames = 0;
        this.dprCheckAccumMs = 0;
      }
    }

    // Update all 22 player rigs with contextual selection rings
    const ownerId = sim.ball.ownerId;
    const intendedId = sim.ball.passInProgress ? sim.ball.intendedReceiverId : null;
    for (const p of sim.players) {
      const pm = this.playerMeshes.get(p.id);
      if (!pm) continue;
      let ringColor: string | null = null;
      let ringOpacity = 0;

      if (ownerId === p.id) {
        ringColor = p.side === localSide ? '#fbbf24' : '#f43f5e';
        ringOpacity = 0.92;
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
        ringColor = p.manualOrder.type === 'press' ? '#f43f5e' : '#4ade80';
        ringOpacity = 0.55;
      }

      pm.updateFromState(p, ringColor, ringOpacity, this.elapsed);
    }

    // Update 3D ball & spinning rotation
    const bp = sim.ball.pos;
    this.ballMesh.position.set(bp.x, bp.y, bp.z);
    this.ballMesh.rotation.x += sim.ball.spin.x * realDt * 0.45;
    this.ballMesh.rotation.y += sim.ball.spin.y * realDt * 0.45;
    this.ballMesh.rotation.z += sim.ball.spin.z * realDt * 0.45;

    // Grounded contact shadow scaled inversely with height
    const h = Math.max(0, bp.y - BALL_RADIUS);
    const shScale = Math.max(0.45, 1.0 - h * 0.08);
    this.ballShadow.position.set(bp.x, 0.03, bp.z);
    this.ballShadow.scale.setScalar(shScale);

    // Update tapered glowing ball trail
    if (sim.ball.trailType !== 'none' && sim.ball.ownerId === null) {
      this.trailHistory.unshift({ x: bp.x, y: bp.y, z: bp.z });
      if (this.trailHistory.length > TRAIL_COUNT) this.trailHistory.pop();
      this.trailMat.color.setHex(
        sim.ball.trailType === 'shot' ? 0xfbbf24 : sim.ball.trailType === 'loft' ? 0x818cf8 : 0x38bdf8,
      );
    } else if (this.trailHistory.length > 0) {
      this.trailHistory.pop();
    }

    if (this.trailHistory.length >= 2) {
      const n = this.trailHistory.length;
      for (let i = 0; i < n; i++) {
        const cur = this.trailHistory[i];
        const next = this.trailHistory[Math.min(i + 1, n - 1)];
        let dx = next.x - cur.x;
        let dz = next.z - cur.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        const taper = (1 - i / n) * (sim.ball.trailType === 'shot' ? 0.28 : 0.19);
        const px = -dz * taper;
        const pz = dx * taper;
        const base = i * 6;
        this.trailPos[base] = cur.x - px;
        this.trailPos[base + 1] = cur.y;
        this.trailPos[base + 2] = cur.z - pz;
        this.trailPos[base + 3] = cur.x + px;
        this.trailPos[base + 4] = cur.y;
        this.trailPos[base + 5] = cur.z + pz;
      }
      this.trailGeo.setDrawRange(0, (n - 1) * 6);
      this.trailGeo.attributes.position.needsUpdate = true;
    } else {
      this.trailGeo.setDrawRange(0, 0);
    }

    // Update InstancedMesh particles (zero allocations; skipped completely when none active)
    if (this.activeParticleCount > 0) {
      let alive = 0;
      for (let i = 0; i < MAX_PARTICLES; i++) {
        if (!this.pActive[i]) continue;
        this.pLife[i] -= realDt;
        if (this.pLife[i] <= 0) {
          this.pActive[i] = 0;
          this.tmpObj.position.set(0, -100, 0);
          this.tmpObj.scale.setScalar(0);
          this.tmpObj.updateMatrix();
          this.particleInstanced.setMatrixAt(i, this.tmpObj.matrix);
          continue;
        }
        alive++;
        this.pVelY[i] -= 11 * realDt;
        this.pPosX[i] += this.pVelX[i] * realDt;
        this.pPosY[i] += this.pVelY[i] * realDt;
        this.pPosZ[i] += this.pVelZ[i] * realDt;
        if (this.pPosY[i] < 0.05) {
          this.pPosY[i] = 0.05;
          this.pVelY[i] *= -0.35;
          this.pVelX[i] *= 0.72;
          this.pVelZ[i] *= 0.72;
        }
        this.pRotX[i] += this.pRotSpeed[i] * realDt;
        this.pRotY[i] += this.pRotSpeed[i] * 0.7 * realDt;
        const sc = this.pLife[i] / this.pMaxLife[i];
        this.tmpObj.position.set(this.pPosX[i], this.pPosY[i], this.pPosZ[i]);
        this.tmpObj.rotation.set(this.pRotX[i], this.pRotY[i], 0);
        this.tmpObj.scale.setScalar(sc);
        this.tmpObj.updateMatrix();
        this.particleInstanced.setMatrixAt(i, this.tmpObj.matrix);
      }
      this.activeParticleCount = alive;
      this.particleInstanced.count = alive > 0 ? MAX_PARTICLES : 0;
      this.particleInstanced.instanceMatrix.needsUpdate = true;
    }

    // Update stadium, net billows, crowd bounce, trajectories & camera
    this.pitchScene.update(
      this.elapsed,
      sim.phase === 'GOAL_CELEBRATION',
      sim.ball.netImpactPoint,
      sim.ball.netImpactSide,
      sim.ball.netImpactTimer,
    );
    this.trajectoryView.update(sim, preview, this.elapsed, localSide);
    this.cameraRig.update(this.camera, sim, cameraMode, realDt, this.elapsed, localSide);

    this.renderer.render(this.scene, this.camera);
  }
}
