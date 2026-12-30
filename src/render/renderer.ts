import * as THREE from 'three';
import { BALL_RADIUS } from '../engine/constants';
import type { MatchSimulation } from '../engine/simulation';
import type { CameraMode, DrawPreview, MatchEvent, Vec2, Vec3 } from '../types/game';
import { CameraRig } from './cameraRig';
import { PitchScene } from './pitchScene';
import { PlayerMesh } from './playerMesh';
import { createBallTexture, createShadowBlobTexture } from './textures';
import { TrajectoryView } from './trajectoryView';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  gravity: number;
  rotSpeed: number;
}

const TRAIL_COUNT = 22;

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

  // Lightweight particle pool (turf sprays + goal confetti)
  private particles: Particle[] = [];
  private particleGeo = new THREE.PlaneGeometry(0.28, 0.28);

  // Raycaster for exact ground picking
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private ndc = new THREE.Vector2();
  private hitVec = new THREE.Vector3();

  private elapsed = 0;
  private lastHomeKitId = '';
  private lastAwayKitId = '';

  constructor(container: HTMLElement, sim: MatchSimulation) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color('#234c70');
    this.scene.fog = new THREE.Fog('#5d8bb0', 115, 255);

    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(42, aspect, 0.5, 420);

    // Pitch & stadium
    this.pitchScene = new PitchScene(sim.homeClub.kits.primary, sim.awayActiveKit.primary);
    this.scene.add(this.pitchScene.group);
    this.scene.add(this.trajectoryView.group);

    this.shadowTex = createShadowBlobTexture();

    // 3D Match Ball + contact shadow
    const ballTex = createBallTexture();
    this.ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_RADIUS, 20, 16),
      new THREE.MeshStandardMaterial({
        map: ballTex,
        roughness: 0.35,
        metalness: 0.05,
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

    this.syncPlayers(sim);
    this.lastHomeKitId = sim.homeClub.id;
    this.lastAwayKitId = sim.awayClub.id + sim.awayActiveKit.primary;
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  /** Project a client viewport coordinate onto the ground pitch plane (y = 0). */
  screenToPitch(clientX: number, clientY: number): Vec2 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.groundPlane, this.hitVec);
    if (!hit) return null;
    return { x: hit.x, z: hit.z };
  }

  /** Project a world 3D coordinate to screen pixel coordinates (for crisp cursor intent pills). */
  worldToScreen(pos: Vec3): { x: number; y: number } {
    const v = new THREE.Vector3(pos.x, pos.y, pos.z);
    v.project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: ((v.x + 1) / 2) * rect.width + rect.left,
      y: ((-v.y + 1) / 2) * rect.height + rect.top,
    };
  }

  syncPlayers(sim: MatchSimulation): void {
    // Rebuild or re-skin player meshes if clubs changed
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
    for (let i = 0; i < count; i++) {
      const col = palette[i % palette.length];
      const mat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.set(origin.x, origin.y + 0.12, origin.z);
      const ang = Math.random() * Math.PI * 2;
      const spd = speed * (0.4 + Math.random() * 0.7);
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(Math.cos(ang) * spd, 2.5 + Math.random() * speed * 0.6, Math.sin(ang) * spd),
        life,
        maxLife: life,
        gravity: 11,
        rotSpeed: (Math.random() - 0.5) * 14,
      });
    }
  }

  render(
    sim: MatchSimulation,
    preview: DrawPreview | null,
    cameraMode: CameraMode,
    realDt: number,
  ): void {
    this.elapsed += realDt;
    this.syncPlayers(sim);

    // Update all 22 player rigs with contextual selection rings
    const ownerId = sim.ball.ownerId;
    const intendedId = sim.ball.passInProgress ? sim.ball.intendedReceiverId : null;
    for (const p of sim.players) {
      const pm = this.playerMeshes.get(p.id);
      if (!pm) continue;
      let ringColor: string | null = null;
      let ringOpacity = 0;

      if (ownerId === p.id) {
        ringColor = p.side === 'home' ? '#fbbf24' : '#f43f5e';
        ringOpacity = 0.92;
      } else if (preview?.targetPlayerId === p.id) {
        ringColor = preview.isOffsideWarning ? '#ef4444' : '#4ade80';
        ringOpacity = 0.9;
      } else if (preview?.actorId === p.id && p.side === 'home') {
        ringColor = '#38bdf8';
        ringOpacity = 0.85;
      } else if (intendedId === p.id && p.side === 'home') {
        ringColor = '#22d3ee';
        ringOpacity = 0.78;
      } else if (p.manualOrder && sim.clock < p.manualOrder.expiresAt) {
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

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life -= realDt;
      if (pt.life <= 0) {
        this.scene.remove(pt.mesh);
        (pt.mesh.material as THREE.Material).dispose();
        this.particles.splice(i, 1);
        continue;
      }
      pt.vel.y -= pt.gravity * realDt;
      pt.mesh.position.addScaledVector(pt.vel, realDt);
      if (pt.mesh.position.y < 0.05) {
        pt.mesh.position.y = 0.05;
        pt.vel.y *= -0.35;
        pt.vel.x *= 0.72;
        pt.vel.z *= 0.72;
      }
      pt.mesh.rotation.x += pt.rotSpeed * realDt;
      pt.mesh.rotation.y += pt.rotSpeed * 0.7 * realDt;
      pt.mesh.scale.setScalar(pt.life / pt.maxLife);
    }

    // Update stadium, net billows, crowd bounce, trajectories & camera
    this.pitchScene.update(
      this.elapsed,
      sim.phase === 'GOAL_CELEBRATION',
      sim.ball.netImpactPoint,
      sim.ball.netImpactSide,
      sim.ball.netImpactTimer,
    );
    this.trajectoryView.update(sim, preview, this.elapsed);
    this.cameraRig.update(this.camera, sim, cameraMode, realDt, this.elapsed);

    this.renderer.render(this.scene, this.camera);
  }
}
