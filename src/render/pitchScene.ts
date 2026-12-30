import * as THREE from 'three';
import {
  GOAL_DEPTH,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  HALF_LENGTH,
  HALF_WIDTH,
  PITCH_LENGTH,
  PITCH_WIDTH,
  POST_RADIUS,
} from '../engine/constants';
import type { TeamSide, Vec3 } from '../types/game';
import {
  createCrowdTexture,
  createLedBoardTexture,
  createNetTexture,
  createPitchTexture,
} from './textures';

interface DynamicNet {
  mesh: THREE.Mesh;
  basePositions: Float32Array;
  side: TeamSide; // 'home' = +X goal (home attacks it in 1st half), 'away' = -X goal
  isDeformed: boolean;
}

export class PitchScene {
  group = new THREE.Group();
  private nets: DynamicNet[] = [];
  private flags: THREE.Mesh[] = [];
  private crowdMeshes: THREE.Mesh[] = [];
  private crowdMat: THREE.MeshLambertMaterial;
  private ledTex: THREE.CanvasTexture;
  private ledMat: THREE.MeshLambertMaterial;
  private sunLight: THREE.DirectionalLight;
  private pitchMesh: THREE.Mesh;
  private wasCelebrating = false;

  constructor(homeColor: string, awayColor: string) {
    // --- Sky / Atmosphere Dome (early-Z skips sky pixels occluded by pitch/stands) ---
    const skyGeo = new THREE.SphereGeometry(260, 20, 12);
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 16;
    skyCanvas.height = 128;
    const sctx = skyCanvas.getContext('2d')!;
    const grad = sctx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, '#1e4268');
    grad.addColorStop(0.36, '#3b73a5');
    grad.addColorStop(0.55, '#89b4d4');
    grad.addColorStop(0.68, '#f0c792');
    grad.addColorStop(1, '#1d3a2c');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 16, 128);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyDome = new THREE.Mesh(
      skyGeo,
      new THREE.MeshBasicMaterial({
        map: skyTex,
        side: THREE.BackSide,
        depthTest: true,
        depthWrite: false,
      }),
    );
    skyDome.renderOrder = 10;
    skyDome.updateMatrix();
    skyDome.matrixAutoUpdate = false;
    this.group.add(skyDome);

    // --- Golden-Hour Broadcast Lighting (tuned for NoToneMapping) ---
    const hemi = new THREE.HemisphereLight('#d4ecff', '#2b5e34', 0.86);
    this.group.add(hemi);

    this.sunLight = new THREE.DirectionalLight('#fff1d4', 1.38);
    this.sunLight.position.set(42, 72, 48);
    this.sunLight.castShadow = false;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 15;
    this.sunLight.shadow.camera.far = 190;
    const s = 64;
    this.sunLight.shadow.camera.left = -s;
    this.sunLight.shadow.camera.right = s;
    this.sunLight.shadow.camera.top = 48;
    this.sunLight.shadow.camera.bottom = -48;
    this.sunLight.shadow.bias = -0.0005;
    this.group.add(this.sunLight);

    // Cool sky rim fill from opposite side so player backs & kits pop crisply
    const rim = new THREE.DirectionalLight('#8ec5ff', 0.48);
    rim.position.set(-45, 38, -50);
    this.group.add(rim);

    // --- Pitch Surface (matches 1024x1024 canvas aspect with apron margin) ---
    const pitchTex = createPitchTexture();
    const apronW = PITCH_LENGTH * (1024 / (1024 - 112));
    const apronH = PITCH_WIDTH * (1024 / (1024 - 148));
    const pitchGeo = new THREE.PlaneGeometry(apronW, apronH);
    const pitchMat = new THREE.MeshLambertMaterial({
      map: pitchTex,
    });
    this.pitchMesh = new THREE.Mesh(pitchGeo, pitchMat);
    this.pitchMesh.rotation.x = -Math.PI / 2;
    this.pitchMesh.receiveShadow = false;
    this.pitchMesh.renderOrder = 0;
    this.pitchMesh.updateMatrix();
    this.pitchMesh.matrixAutoUpdate = false;
    this.group.add(this.pitchMesh);

    // Outer stadium floor surrounding apron (early-Z skips pixels behind pitch)
    const floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(320, 260),
      new THREE.MeshLambertMaterial({ color: '#143321' }),
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = -0.08;
    floorMesh.renderOrder = 1;
    floorMesh.updateMatrix();
    floorMesh.matrixAutoUpdate = false;
    this.group.add(floorMesh);

    // --- 3D Goals with Billowing Dynamic Nets ---
    const netTex = createNetTexture();
    this.buildGoal(1, netTex, 'home');
    this.buildGoal(-1, netTex, 'away');

    // --- Corner Flags ---
    const flagMat = new THREE.MeshLambertMaterial({
      color: '#facc15',
      side: THREE.DoubleSide,
    });
    const poleMat = new THREE.MeshLambertMaterial({ color: '#f8fafc' });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const cx = sx * HALF_LENGTH;
        const cz = sz * HALF_WIDTH;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.55, 8), poleMat);
        pole.position.set(cx, 0.775, cz);
        this.group.add(pole);

        const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.38, 3, 1), flagMat);
        flag.position.set(cx + 0.27, 1.35, cz);
        this.group.add(flag);
        this.flags.push(flag);
      }
    }

    // --- Perimeter LED Ad Boards ---
    this.ledTex = createLedBoardTexture(homeColor, awayColor);
    this.ledMat = new THREE.MeshLambertMaterial({
      map: this.ledTex,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: this.ledTex,
      emissiveIntensity: 0.42,
    });
    const boardH = 0.95;
    const northBoard = new THREE.Mesh(new THREE.BoxGeometry(PITCH_LENGTH + 8, boardH, 0.3), this.ledMat);
    northBoard.position.set(0, boardH / 2, -(HALF_WIDTH + 4.4));
    northBoard.updateMatrix();
    northBoard.matrixAutoUpdate = false;
    this.group.add(northBoard);

    const westBoard = new THREE.Mesh(new THREE.BoxGeometry(0.3, boardH, PITCH_WIDTH + 9), this.ledMat);
    westBoard.position.set(-(HALF_LENGTH + 4.8), boardH / 2, 0);
    westBoard.updateMatrix();
    westBoard.matrixAutoUpdate = false;
    this.group.add(westBoard);

    const eastBoard = new THREE.Mesh(new THREE.BoxGeometry(0.3, boardH, PITCH_WIDTH + 9), this.ledMat);
    eastBoard.position.set(HALF_LENGTH + 4.8, boardH / 2, 0);
    eastBoard.updateMatrix();
    eastBoard.matrixAutoUpdate = false;
    this.group.add(eastBoard);

    // Subtle low south board (low enough not to occlude camera)
    const southBoard = new THREE.Mesh(new THREE.BoxGeometry(PITCH_LENGTH + 8, 0.55, 0.25), this.ledMat);
    southBoard.position.set(0, 0.275, HALF_WIDTH + 4.4);
    southBoard.updateMatrix();
    southBoard.matrixAutoUpdate = false;
    this.group.add(southBoard);

    // --- Stylised Stadium Stands, Roofs & Floodlights ---
    const crowdTex = createCrowdTexture(homeColor, awayColor);
    this.crowdMat = new THREE.MeshLambertMaterial({
      map: crowdTex,
    });
    const concreteMat = new THREE.MeshLambertMaterial({ color: '#263245' });
    const roofMat = new THREE.MeshLambertMaterial({
      color: '#e2e8f0',
    });

    // North Stand (prominent backdrop!)
    this.addStand(0, -(HALF_WIDTH + 13.5), PITCH_LENGTH + 18, 13.5, 0, concreteMat, roofMat);
    // East & West Stands (behind goals!)
    this.addStand(HALF_LENGTH + 14.2, 0, PITCH_WIDTH + 16, 12.0, -Math.PI / 2, concreteMat, roofMat);
    this.addStand(-(HALF_LENGTH + 14.2), 0, PITCH_WIDTH + 16, 12.0, Math.PI / 2, concreteMat, roofMat);

    // 4 Corner Floodlight Pylons
    const pylonMat = new THREE.MeshLambertMaterial({ color: '#475569' });
    const lampMat = new THREE.MeshBasicMaterial({ color: '#fff8e1' });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = sx * (HALF_LENGTH + 16);
        const pz = sz * (HALF_WIDTH + 16);
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.85, 34, 8), pylonMat);
        mast.position.set(px, 17, pz);
        this.group.add(mast);

        const bank = new THREE.Mesh(new THREE.BoxGeometry(6.5, 2.8, 1.0), lampMat);
        bank.position.set(px, 34.2, pz);
        bank.lookAt(0, 0, 0);
        this.group.add(bank);
      }
    }
  }

  private addStand(
    x: number,
    z: number,
    length: number,
    depth: number,
    rotY: number,
    concreteMat: THREE.Material,
    roofMat: THREE.Material,
  ): void {
    const stand = new THREE.Group();
    stand.position.set(x, 0, z);
    stand.rotation.y = rotY;

    // Sloped crowd tier facing +Z (in local stand frame)
    const tierHeight = 14.5;
    const slopeLen = Math.hypot(depth, tierHeight);
    const crowdSlope = new THREE.Mesh(new THREE.PlaneGeometry(length, slopeLen), this.crowdMat);
    crowdSlope.position.set(0, tierHeight / 2, -depth * 0.15);
    crowdSlope.rotation.x = -Math.atan2(depth, tierHeight);
    stand.add(crowdSlope);
    this.crowdMeshes.push(crowdSlope);

    // Structural backing wall
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(length + 1, tierHeight + 2.5, 1.6), concreteMat);
    backWall.position.set(0, tierHeight / 2 + 1, -depth * 0.65);
    backWall.updateMatrix();
    backWall.matrixAutoUpdate = false;
    stand.add(backWall);

    // Stadium cantilever roof canopy
    const roof = new THREE.Mesh(new THREE.BoxGeometry(length + 2.5, 0.65, depth + 4.5), roofMat);
    roof.position.set(0, tierHeight + 2.6, -depth * 0.18);
    roof.rotation.x = 0.08;
    roof.castShadow = false;
    roof.updateMatrix();
    roof.matrixAutoUpdate = false;
    stand.add(roof);

    this.group.add(stand);
  }

  private buildGoal(sideSign: 1 | -1, netTex: THREE.CanvasTexture, netSide: TeamSide): void {
    const gx = sideSign * HALF_LENGTH;
    const postMat = new THREE.MeshPhongMaterial({
      color: '#f8fafc',
      shininess: 65,
      specular: '#cbd5e1',
    });

    // Two vertical posts
    for (const pzSign of [-1, 1]) {
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(POST_RADIUS, POST_RADIUS, GOAL_HEIGHT, 12),
        postMat,
      );
      post.position.set(gx, GOAL_HEIGHT / 2, pzSign * GOAL_HALF_WIDTH);
      post.castShadow = true;
      this.group.add(post);

      // Rear stanchion frame
      const backBar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.055, GOAL_HEIGHT, 8),
        postMat,
      );
      backBar.position.set(gx + sideSign * GOAL_DEPTH, GOAL_HEIGHT / 2, pzSign * GOAL_HALF_WIDTH);
      this.group.add(backBar);

      const topSideBar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.055, GOAL_DEPTH, 8),
        postMat,
      );
      topSideBar.rotation.z = Math.PI / 2;
      topSideBar.position.set(gx + sideSign * (GOAL_DEPTH / 2), GOAL_HEIGHT, pzSign * GOAL_HALF_WIDTH);
      this.group.add(topSideBar);
    }

    // Crossbar
    const crossbar = new THREE.Mesh(
      new THREE.CylinderGeometry(POST_RADIUS, POST_RADIUS, GOAL_HALF_WIDTH * 2 + POST_RADIUS * 2, 12),
      postMat,
    );
    crossbar.rotation.x = Math.PI / 2;
    crossbar.position.set(gx, GOAL_HEIGHT, 0);
    crossbar.castShadow = true;
    this.group.add(crossbar);

    // Dynamic subdivided back net (deforms smoothly when goal is scored!)
    const netMat = new THREE.MeshBasicMaterial({
      map: netTex,
      transparent: true,
      opacity: 0.68,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const backGeo = new THREE.PlaneGeometry(GOAL_HALF_WIDTH * 2, GOAL_HEIGHT, 14, 8);
    const backNet = new THREE.Mesh(backGeo, netMat);
    backNet.position.set(gx + sideSign * GOAL_DEPTH, GOAL_HEIGHT / 2, 0);
    backNet.rotation.y = sideSign > 0 ? -Math.PI / 2 : Math.PI / 2;
    this.group.add(backNet);
    this.nets.push({
      mesh: backNet,
      basePositions: new Float32Array((backGeo.attributes.position as THREE.BufferAttribute).array),
      side: netSide,
      isDeformed: false,
    });

    // Top net (static — 1x1 segments)
    const topNet = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GOAL_HALF_WIDTH * 2, 1, 1), netMat);
    topNet.rotation.x = Math.PI / 2;
    topNet.position.set(gx + sideSign * (GOAL_DEPTH / 2), GOAL_HEIGHT, 0);
    this.group.add(topNet);

    // Side nets (static — 1x1 segments)
    for (const pzSign of [-1, 1]) {
      const sideNet = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GOAL_HEIGHT, 1, 1), netMat);
      sideNet.position.set(gx + sideSign * (GOAL_DEPTH / 2), GOAL_HEIGHT / 2, pzSign * GOAL_HALF_WIDTH);
      this.group.add(sideNet);
    }
  }

  setRealShadows(enabled: boolean): void {
    this.sunLight.castShadow = enabled;
    this.pitchMesh.receiveShadow = enabled;
  }

  updateClubTheme(homeColor: string, awayColor: string): void {
    const newCrowd = createCrowdTexture(homeColor, awayColor);
    this.crowdMat.map?.dispose();
    this.crowdMat.map = newCrowd;
    this.crowdMat.needsUpdate = true;

    const newLed = createLedBoardTexture(homeColor, awayColor);
    this.ledTex.dispose();
    this.ledTex = newLed;
    this.ledMat.map = newLed;
    this.ledMat.emissiveMap = newLed;
    this.ledMat.needsUpdate = true;
  }

  update(
    time: number,
    isCelebrating: boolean,
    netImpactPoint: Vec3 | null,
    netImpactSide: TeamSide | null,
    netImpactTimer: number,
  ): void {
    // Gentle corner flag breeze
    for (let i = 0; i < this.flags.length; i++) {
      this.flags[i].rotation.y = Math.sin(time * 3.8 + i) * 0.25 + 0.15;
    }

    // Crowd bounce wave only during goal celebrations (skip matrix dirties when idle)
    if (isCelebrating) {
      for (let i = 0; i < this.crowdMeshes.length; i++) {
        this.crowdMeshes[i].position.y = 7.25 + Math.abs(Math.sin(time * 9 + i)) * 0.48;
      }
      this.wasCelebrating = true;
    } else if (this.wasCelebrating) {
      for (let i = 0; i < this.crowdMeshes.length; i++) {
        this.crowdMeshes[i].position.y = 7.25;
      }
      this.wasCelebrating = false;
    }

    // Billow the dynamic goal net when scored (skip 270-vertex loop when at rest)
    for (const net of this.nets) {
      if (netImpactPoint && netImpactSide === net.side && netImpactTimer > 0) {
        const posAttr = net.mesh.geometry.attributes.position as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        const base = net.basePositions;
        const amp = Math.sin((1.6 - netImpactTimer) * 14) * Math.exp(-(1.6 - netImpactTimer) * 2.1) * 0.95;
        const sideSign = net.side === 'home' ? 1 : -1;
        for (let i = 0; i < posAttr.count; i++) {
          const bx = base[i * 3];
          const by = base[i * 3 + 1];
          const dz = bx - netImpactPoint.z * (sideSign > 0 ? -1 : 1);
          const dy = by + GOAL_HEIGHT / 2 - netImpactPoint.y;
          const d2 = dz * dz + dy * dy;
          const ripple = Math.exp(-d2 / 5.5) * amp;
          arr[i * 3 + 2] = base[i * 3 + 2] - Math.abs(ripple) - ripple * 0.35;
        }
        posAttr.needsUpdate = true;
        net.isDeformed = true;
      } else if (net.isDeformed) {
        const posAttr = net.mesh.geometry.attributes.position as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        const base = net.basePositions;
        let dirty = false;
        for (let i = 0; i < posAttr.count; i++) {
          const diff = base[i * 3 + 2] - arr[i * 3 + 2];
          if (Math.abs(diff) > 0.002) {
            arr[i * 3 + 2] += diff * 0.15;
            dirty = true;
          } else {
            arr[i * 3 + 2] = base[i * 3 + 2];
          }
        }
        posAttr.needsUpdate = true;
        if (!dirty) net.isDeformed = false;
      }
    }
  }
}
