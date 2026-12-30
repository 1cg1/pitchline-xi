import { HALF_LENGTH, HALF_WIDTH, PITCH_LENGTH, PITCH_WIDTH } from '../engine/constants';
import type { MatchSimulation } from '../engine/simulation';
import type { TeamSide } from '../types/game';

/**
 * Compact crisp 2D tactical minimap showing all 22 players, ball,
 * possession carrier halo, and active player-drawn run lines.
 * Static pitch markings are cached once on an offscreen canvas.
 */
export class TacticalRadar {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private bgCanvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.bgCanvas = document.createElement('canvas');
    this.bgCanvas.width = canvas.width;
    this.bgCanvas.height = canvas.height;
    this.paintStaticBackground();
  }

  private paintStaticBackground(): void {
    const W = this.bgCanvas.width;
    const H = this.bgCanvas.height;
    const ctx = this.bgCanvas.getContext('2d')!;
    const pad = 6;
    const pw = W - pad * 2;
    const ph = H - pad * 2;
    const sx = (x: number) => pad + ((x + HALF_LENGTH) / PITCH_LENGTH) * pw;
    const sz = (z: number) => pad + ((z + HALF_WIDTH) / PITCH_WIDTH) * ph;

    // Pitch turf
    ctx.fillStyle = 'rgba(13, 46, 28, 0.90)';
    ctx.beginPath();
    ctx.roundRect(0, 0, W, H, 8);
    ctx.fill();

    // Markings
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad, pad, pw, ph);

    ctx.beginPath();
    ctx.moveTo(sx(0), pad);
    ctx.lineTo(sx(0), H - pad);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(sx(0), sz(0), pw * 0.087, 0, Math.PI * 2);
    ctx.stroke();

    // Penalty boxes
    const penW = (16.5 / PITCH_LENGTH) * pw;
    const penH = (40.32 / PITCH_WIDTH) * ph;
    ctx.strokeRect(pad, sz(0) - penH / 2, penW, penH);
    ctx.strokeRect(W - pad - penW, sz(0) - penH / 2, penW, penH);
  }

  render(sim: MatchSimulation, localSide: TeamSide = 'home'): void {
    const W = this.canvas.width;
    const H = this.canvas.height;
    const ctx = this.ctx;
    const pad = 6;
    const pw = W - pad * 2;
    const ph = H - pad * 2;

    const sx = (x: number) => pad + ((x + HALF_LENGTH) / PITCH_LENGTH) * pw;
    const sz = (z: number) => pad + ((z + HALF_WIDTH) / PITCH_WIDTH) * ph;

    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.bgCanvas, 0, 0);

    // Active manual run lines (private to localSide)
    ctx.lineWidth = 1.3;
    const ownList = localSide === 'home' ? sim.homePlayers : sim.awayPlayers;
    for (const p of ownList) {
      if (!p.manualOrder || sim.clock >= p.manualOrder.expiresAt) continue;
      const last = p.manualOrder.path[p.manualOrder.path.length - 1];
      if (!last) continue;
      ctx.strokeStyle = p.manualOrder.type === 'press' ? 'rgba(244,63,94,0.8)' : 'rgba(74,222,128,0.8)';
      ctx.beginPath();
      ctx.moveTo(sx(p.pos.x), sz(p.pos.z));
      ctx.lineTo(sx(last.x), sz(last.z));
      ctx.stroke();
    }

    // 22 players
    const homeCol = sim.homeClub.kits.primary;
    const awayCol = sim.awayActiveKit.primary;
    for (const p of sim.players) {
      const px = sx(p.pos.x);
      const pz = sz(p.pos.z);
      const isOwner = sim.ball.ownerId === p.id;
      if (isOwner) {
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, pz, 6.2, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = p.role === 'GK' ? (p.side === 'home' ? sim.homeClub.kits.gkPrimary : sim.awayActiveKit.gkPrimary) : (p.side === 'home' ? homeCol : awayCol);
      ctx.beginPath();
      ctx.arc(px, pz, p.role === 'GK' ? 3.5 : 3.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.65)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // Ball
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(sx(sim.ball.pos.x), sz(sim.ball.pos.z), 2.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }
}
