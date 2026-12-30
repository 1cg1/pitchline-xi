import { joinRoom, type Room } from 'trystero';
import type { NetConnStatus, NetRole } from '../types/game';
import {
  normalizeRoomCode,
  type NetControlMsg,
  type NetGuestInput,
  type NetHello,
  type NetLobbyConfig,
  type StateSnapshot,
} from './protocol';

const APP_ID = 'pitchline-xi-p2p-v1';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

export interface P2PCallbacks {
  onStatus: (status: NetConnStatus, text: string) => void;
  onPing: (ms: number | null) => void;
  onHello: (hello: NetHello) => void;
  onLobby: (cfg: NetLobbyConfig) => void;
  onState: (snap: StateSnapshot) => void;
  onGuestInput: (msg: NetGuestInput) => void;
  onControl: (msg: NetControlMsg) => void;
  onPeerDisconnected: (reason: string) => void;
}

type ActionSender<T> = {
  send: (data: T, opts?: { target?: string | null }) => Promise<void>;
};

/**
 * Serverless WebRTC peer-to-peer client powered by Trystero v0.27.
 * Uses free public Nostr WebSocket relays solely for the ~1s handshake;
 * gameplay streams directly browser-to-browser over a WebRTC DataChannel.
 */
export class P2PClient {
  role: NetRole = 'offline';
  roomCode: string = '';
  status: NetConnStatus = 'idle';
  remotePeerId: string | null = null;
  pingMs: number | null = null;

  private room: Room | null = null;
  private cb: P2PCallbacks;
  private pingTimer: number | null = null;

  private helloAction: ActionSender<NetHello> | null = null;
  private lobbyAction: ActionSender<NetLobbyConfig> | null = null;
  private stateAction: ActionSender<StateSnapshot> | null = null;
  private inputAction: ActionSender<NetGuestInput> | null = null;
  private ctrlAction: ActionSender<NetControlMsg> | null = null;

  constructor(cb: P2PCallbacks) {
    this.cb = cb;
  }

  private setStatus(status: NetConnStatus, text: string): void {
    this.status = status;
    this.cb.onStatus(status, text);
  }

  async connect(role: 'host' | 'guest', rawCode: string, myHello: NetHello): Promise<void> {
    await this.disconnect();

    const code = normalizeRoomCode(rawCode);
    if (code.length < 4) {
      this.setStatus('error', 'Enter a valid 6-character join code.');
      return;
    }

    this.role = role;
    this.roomCode = code;
    this.remotePeerId = null;
    this.pingMs = null;
    this.cb.onPing(null);
    this.setStatus(
      role === 'host' ? 'waiting' : 'connecting',
      role === 'host'
        ? 'Waiting for your friend to join...'
        : 'Connecting to match room...',
    );

    try {
      const room = joinRoom(
        {
          appId: APP_ID,
          maxUsers: 2,
          rtcConfig: RTC_CONFIG,
        },
        `match-${code}`,
      );
      this.room = room;

      // Register typed actions
      const helloA = room.makeAction<NetHello>('hello');
      const lobbyA = room.makeAction<NetLobbyConfig>('lobby');
      const stateA = room.makeAction<StateSnapshot>('state');
      const inputA = room.makeAction<NetGuestInput>('input');
      const ctrlA = room.makeAction<NetControlMsg>('ctrl');

      this.helloAction = helloA;
      this.lobbyAction = lobbyA;
      this.stateAction = stateA;
      this.inputAction = inputA;
      this.ctrlAction = ctrlA;

      helloA.onMessage((data, ctx) => {
        if (this.remotePeerId && ctx.peerId !== this.remotePeerId) return;
        if (data.role === this.role) return; // ignore duplicate role
        this.remotePeerId = ctx.peerId;
        this.setStatus('connected', 'Connected via P2P!');
        this.cb.onHello(data);
        this.startPingLoop();
      });

      lobbyA.onMessage((data, ctx) => {
        if (this.remotePeerId && ctx.peerId !== this.remotePeerId) return;
        this.cb.onLobby(data);
      });

      stateA.onMessage((data, ctx) => {
        if (this.remotePeerId && ctx.peerId !== this.remotePeerId) return;
        this.cb.onState(data);
      });

      inputA.onMessage((data, ctx) => {
        if (this.remotePeerId && ctx.peerId !== this.remotePeerId) return;
        this.cb.onGuestInput(data);
      });

      ctrlA.onMessage((data, ctx) => {
        if (this.remotePeerId && ctx.peerId !== this.remotePeerId) return;
        this.cb.onControl(data);
      });

      room.onPeerJoin(({ peerId }) => {
        if (this.remotePeerId && this.remotePeerId !== peerId) return;
        this.remotePeerId = peerId;
        void helloA.send(myHello, { target: peerId }).catch(() => {});
      });

      room.onPeerLeave(({ peerId }) => {
        if (peerId !== this.remotePeerId) return;
        this.remotePeerId = null;
        this.stopPingLoop();
        this.pingMs = null;
        this.cb.onPing(null);
        this.setStatus('disconnected', 'Opponent disconnected.');
        this.cb.onPeerDisconnected('Opponent disconnected.');
      });

      room.onError((err) => {
        if (err.code === 'peer-connect-failed') {
          this.setStatus(
            'error',
            'Direct P2P connection was blocked by a strict network/firewall.',
          );
        } else if (err.code === 'room-full') {
          this.setStatus('error', 'That match room is already full.');
        } else if (err.code === 'relay-failed') {
          this.setStatus('error', 'Unable to reach public signaling relays. Try again.');
        }
      });

      await room.ready;
    } catch {
      this.setStatus('error', 'Failed to initialize peer-to-peer room.');
    }
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    const runPing = () => {
      if (!this.room || !this.remotePeerId) return;
      this.room
        .ping(this.remotePeerId)
        .then((rtt) => {
          this.pingMs = Math.max(1, Math.round(rtt));
          this.cb.onPing(this.pingMs);
        })
        .catch(() => {});
    };
    runPing();
    this.pingTimer = window.setInterval(runPing, 2500);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  sendHello(hello: NetHello): void {
    if (!this.remotePeerId || !this.helloAction) return;
    void this.helloAction.send(hello, { target: this.remotePeerId }).catch(() => {});
  }

  sendLobby(cfg: NetLobbyConfig): void {
    if (!this.remotePeerId || !this.lobbyAction) return;
    void this.lobbyAction.send(cfg, { target: this.remotePeerId }).catch(() => {});
  }

  sendState(snap: StateSnapshot): void {
    if (!this.remotePeerId || !this.stateAction) return;
    void this.stateAction.send(snap, { target: this.remotePeerId }).catch(() => {});
  }

  sendGuestInput(msg: NetGuestInput): void {
    if (!this.remotePeerId || !this.inputAction) return;
    void this.inputAction.send(msg, { target: this.remotePeerId }).catch(() => {});
  }

  sendControl(msg: NetControlMsg): void {
    if (!this.remotePeerId || !this.ctrlAction) return;
    void this.ctrlAction.send(msg, { target: this.remotePeerId }).catch(() => {});
  }

  async disconnect(): Promise<void> {
    this.stopPingLoop();
    this.remotePeerId = null;
    this.pingMs = null;
    this.helloAction = null;
    this.lobbyAction = null;
    this.stateAction = null;
    this.inputAction = null;
    this.ctrlAction = null;
    const r = this.room;
    this.room = null;
    this.role = 'offline';
    this.roomCode = '';
    this.status = 'idle';
    if (r) {
      try {
        await r.leave();
      } catch {
        // ignore close errors
      }
    }
  }
}
