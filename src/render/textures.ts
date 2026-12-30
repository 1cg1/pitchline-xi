import * as THREE from 'three';
import type { KitColors } from '../types/game';
import {
  CENTER_CIRCLE_R,
  GOAL_WIDTH,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_HALF_W,
  PENALTY_SPOT_DIST,
  PITCH_LENGTH,
  PITCH_WIDTH,
  SIX_YARD_DEPTH,
  SIX_YARD_HALF_W,
} from '../engine/constants';

/**
 * Procedural crisp mown pitch texture with subtle grass grain, box wear,
 * and razor-sharp white chalk pitch markings.
 */
export function createPitchTexture(): THREE.CanvasTexture {
  const W = 2048;
  const H = 1320;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Outer emerald apron
  ctx.fillStyle = '#1b5e36';
  ctx.fillRect(0, 0, W, H);

  // Map pitch coords (-HALF_LENGTH..HALF_LENGTH, -HALF_WIDTH..HALF_WIDTH) to canvas with margin
  const padX = 110;
  const padZ = 95;
  const pw = W - padX * 2;
  const ph = H - padZ * 2;
  const sx = (x: number) => padX + ((x + PITCH_LENGTH / 2) / PITCH_LENGTH) * pw;
  const sz = (z: number) => padZ + ((z + PITCH_WIDTH / 2) / PITCH_WIDTH) * ph;
  const dxLen = (d: number) => (d / PITCH_LENGTH) * pw;
  const dzLen = (d: number) => (d / PITCH_WIDTH) * ph;

  // Alternating mown grass stripes (18 stripes lengthwise)
  const stripeCount = 18;
  const stripeW = pw / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#277a42' : '#2e884b';
    ctx.fillRect(padX + i * stripeW - 1, padZ - 4, stripeW + 2, ph + 8);
  }

  // Cross-mow faint sheen bands
  for (let j = 0; j < 10; j++) {
    ctx.fillStyle = j % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.025)';
    ctx.fillRect(padX, padZ + (j * ph) / 10, pw, ph / 10);
  }

  // Subtle turf micro-grain noise
  const grainCanvas = document.createElement('canvas');
  grainCanvas.width = 128;
  grainCanvas.height = 128;
  const gctx = grainCanvas.getContext('2d')!;
  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 3200; i++) {
    const gx = rand() * 128;
    const gy = rand() * 128;
    gctx.fillStyle = rand() > 0.5 ? 'rgba(180,255,190,0.055)' : 'rgba(8,38,18,0.06)';
    gctx.fillRect(gx, gy, 2, 2);
  }
  const grainPat = ctx.createPattern(grainCanvas, 'repeat');
  if (grainPat) {
    ctx.fillStyle = grainPat;
    ctx.fillRect(0, 0, W, H);
  }

  // Subtle sun-warmed vignette & light penalty-box wear
  const vig = ctx.createRadialGradient(W * 0.5, H * 0.5, pw * 0.18, W * 0.5, H * 0.5, pw * 0.65);
  vig.addColorStop(0, 'rgba(255,248,210,0.04)');
  vig.addColorStop(1, 'rgba(4,28,14,0.18)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);

  for (const sgn of [-1, 1]) {
    const gx = sx(sgn * (PITCH_LENGTH / 2 - 5));
    const gz = sz(0);
    const wear = ctx.createRadialGradient(gx, gz, 10, gx, gz, dxLen(13));
    wear.addColorStop(0, 'rgba(148,136,88,0.16)');
    wear.addColorStop(1, 'rgba(148,136,88,0)');
    ctx.fillStyle = wear;
    ctx.fillRect(gx - dxLen(15), gz - dzLen(14), dxLen(30), dzLen(28));
  }

  // White chalk markings
  ctx.strokeStyle = 'rgba(250, 252, 250, 0.94)';
  ctx.fillStyle = 'rgba(250, 252, 250, 0.94)';
  ctx.lineWidth = 5.2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Touchlines & goal lines
  ctx.strokeRect(padX, padZ, pw, ph);

  // Halfway line
  ctx.beginPath();
  ctx.moveTo(sx(0), sz(-PITCH_WIDTH / 2));
  ctx.lineTo(sx(0), sz(PITCH_WIDTH / 2));
  ctx.stroke();

  // Center circle & spot
  ctx.beginPath();
  ctx.ellipse(sx(0), sz(0), dxLen(CENTER_CIRCLE_R), dzLen(CENTER_CIRCLE_R), 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(sx(0), sz(0), 6.5, 0, Math.PI * 2);
  ctx.fill();

  // Boxes on both ends
  for (const sgn of [-1, 1]) {
    const xLine = sgn * (PITCH_LENGTH / 2);
    const xPen = sgn * (PITCH_LENGTH / 2 - PENALTY_BOX_DEPTH);
    const xSix = sgn * (PITCH_LENGTH / 2 - SIX_YARD_DEPTH);

    // Penalty box
    ctx.strokeRect(
      Math.min(sx(xLine), sx(xPen)),
      sz(-PENALTY_BOX_HALF_W),
      Math.abs(sx(xLine) - sx(xPen)),
      dzLen(PENALTY_BOX_HALF_W * 2),
    );
    // 6-yard box
    ctx.strokeRect(
      Math.min(sx(xLine), sx(xSix)),
      sz(-SIX_YARD_HALF_W),
      Math.abs(sx(xLine) - sx(xSix)),
      dzLen(SIX_YARD_HALF_W * 2),
    );
    // Penalty spot
    const spotX = sgn * (PITCH_LENGTH / 2 - PENALTY_SPOT_DIST);
    ctx.beginPath();
    ctx.arc(sx(spotX), sz(0), 5.5, 0, Math.PI * 2);
    ctx.fill();

    // Penalty arc
    const startAngle = sgn > 0 ? Math.PI - 0.65 : -0.65;
    const endAngle = sgn > 0 ? Math.PI + 0.65 : 0.65;
    ctx.beginPath();
    ctx.ellipse(sx(spotX), sz(0), dxLen(CENTER_CIRCLE_R), dzLen(CENTER_CIRCLE_R), 0, startAngle, endAngle);
    ctx.stroke();

    // Subtle dark goal-mouth grass line
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    ctx.moveTo(sx(xLine), sz(-GOAL_WIDTH / 2));
    ctx.lineTo(sx(xLine), sz(GOAL_WIDTH / 2));
    ctx.stroke();
    ctx.strokeStyle = 'rgba(250, 252, 250, 0.94)';
  }

  // Corner arcs
  const cr = 1.6;
  const corners: Array<[number, number, number, number]> = [
    [-PITCH_LENGTH / 2, -PITCH_WIDTH / 2, 0, Math.PI / 2],
    [PITCH_LENGTH / 2, -PITCH_WIDTH / 2, Math.PI / 2, Math.PI],
    [PITCH_LENGTH / 2, PITCH_WIDTH / 2, Math.PI, Math.PI * 1.5],
    [-PITCH_LENGTH / 2, PITCH_WIDTH / 2, Math.PI * 1.5, Math.PI * 2],
  ];
  for (const [cx, cz, a0, a1] of corners) {
    ctx.beginPath();
    ctx.ellipse(sx(cx), sz(cz), dxLen(cr), dzLen(cr), 0, a0, a1);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

const jerseyCache = new Map<string, THREE.CanvasTexture>();

/** Procedural club jersey texture with pattern + crisp squad number on back & chest. */
export function createJerseyTexture(
  kit: KitColors,
  number: number,
  isGk: boolean,
): THREE.CanvasTexture {
  const primary = isGk ? kit.gkPrimary : kit.primary;
  const secondary = isGk ? kit.gkSecondary : kit.secondary;
  const pattern = isGk ? 'solid' : kit.pattern;
  const numColor = isGk ? '#0f172a' : kit.numberColor;

  const key = `${primary}|${secondary}|${pattern}|${numColor}|${number}|${isGk}`;
  const cached = jerseyCache.get(key);
  if (cached) return cached;

  const W = 256;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, W, H);

  if (pattern === 'stripes') {
    ctx.fillStyle = secondary;
    for (let x = 0; x < W; x += 32) {
      ctx.fillRect(x, 0, 14, H);
    }
  } else if (pattern === 'hoops') {
    ctx.fillStyle = secondary;
    for (let y = 0; y < H; y += 36) {
      ctx.fillRect(0, y, W, 16);
    }
  } else if (pattern === 'sash') {
    ctx.fillStyle = secondary;
    ctx.beginPath();
    ctx.moveTo(0, H * 0.15);
    ctx.lineTo(W * 0.72, H);
    ctx.lineTo(W * 0.96, H);
    ctx.lineTo(W * 0.24, 0);
    ctx.closePath();
    ctx.fill();
  } else if (pattern === 'halves') {
    ctx.fillStyle = secondary;
    ctx.fillRect(0, 0, W / 2, H);
  }

  // Collar trim & side accents
  ctx.fillStyle = secondary;
  ctx.fillRect(0, 0, W, 18);

  // Subtle fabric shading
  const shade = ctx.createLinearGradient(0, 0, 0, H);
  shade.addColorStop(0, 'rgba(255,255,255,0.12)');
  shade.addColorStop(0.55, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);

  // Crisp squad number badge on center
  ctx.save();
  ctx.font = '900 108px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.strokeText(String(number), W / 2, H * 0.56);
  ctx.fillStyle = numColor;
  ctx.fillText(String(number), W / 2, H * 0.56);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  jerseyCache.set(key, tex);
  return tex;
}

/** High-contrast modern geometric football texture so spin & curve read crisply! */
export function createBallTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, H);

  // Bold modern hex/chevron panels
  const colors = ['#0f172a', '#0284c7', '#f59e0b'];
  const spots: Array<[number, number, number, string]> = [
    [64, 64, 34, colors[0]],
    [192, 64, 34, colors[1]],
    [320, 64, 34, colors[0]],
    [448, 64, 34, colors[2]],
    [128, 128, 36, colors[0]],
    [256, 128, 36, colors[2]],
    [384, 128, 36, colors[1]],
    [64, 192, 34, colors[1]],
    [192, 192, 34, colors[0]],
    [320, 192, 34, colors[2]],
    [448, 192, 34, colors[0]],
  ];
  for (const [cx, cy, r, col] of spots) {
    ctx.fillStyle = col;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = (i * Math.PI) / 3 + 0.2;
      const px = cx + Math.cos(ang) * r;
      const py = cy + Math.sin(ang) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(15,23,42,0.5)';
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Transparent diamond mesh texture for the 3D goal nets. */
export function createNetTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
  ctx.lineWidth = 4;

  const step = 32;
  for (let i = -S; i <= S * 2; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + S, S);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i, S);
    ctx.lineTo(i + S, 0);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2);
  return tex;
}

/** Stylised crowd mosaic texture for stadium stand tiers. */
export function createCrowdTexture(homeColor: string, awayColor: string): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#182234';
  ctx.fillRect(0, 0, W, H);

  // Horizontal tier steps
  for (let y = 0; y < H; y += 16) {
    ctx.fillStyle = y % 32 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.16)';
    ctx.fillRect(0, y, W, 16);
  }

  const palette = [homeColor, homeColor, awayColor, '#e2e8f0', '#cbd5e1', '#fbbf24', '#334155', '#475569'];
  let seed = 109;
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 6; y < H; y += 14) {
    for (let x = 4; x < W; x += 10) {
      if (rand() < 0.14) continue; // aisle gap / empty seat
      ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
      ctx.fillRect(x + (rand() - 0.5) * 3, y, 6, 8);
      // head dot
      ctx.fillStyle = rand() > 0.45 ? '#e2b992' : '#9c6c46';
      ctx.beginPath();
      ctx.arc(x + 3, y - 2, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 1);
  return tex;
}

/** Crisp LED perimeter board texture. */
export function createLedBoardTexture(homeColor: string, awayColor: string): THREE.CanvasTexture {
  const W = 1024;
  const H = 64;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#09111f');
  grad.addColorStop(0.25, homeColor);
  grad.addColorStop(0.5, '#09111f');
  grad.addColorStop(0.75, awayColor);
  grad.addColorStop(1, '#09111f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 28px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labels = ['PITCHLINE XI', 'DRAW · CURVE · SCORE', 'MATCHDAY LIVE', '11 v 11 TACTICAL'];
  for (let i = 0; i < 4; i++) {
    ctx.fillText(labels[i], (i + 0.5) * (W / 4), H / 2 + 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  return tex;
}

/** Soft round radial contact shadow texture for players & ball. */
export function createShadowBlobTexture(): THREE.CanvasTexture {
  const S = 64;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(6, 18, 10, 0.62)');
  grad.addColorStop(0.55, 'rgba(6, 18, 10, 0.28)');
  grad.addColorStop(1, 'rgba(6, 18, 10, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, S, S);
  return new THREE.CanvasTexture(canvas);
}
