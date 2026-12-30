import { CLUBS } from '../data/clubs';
import { FORMATION_IDS } from '../data/formations';
import type {
  CameraMode,
  Difficulty,
  DrawPreview,
  DrawToolMode,
  FormationId,
  GfxQuality,
  HudSnapshot,
  LobbyState,
  MatchConfigPrefs,
  MatchStats,
  Mentality,
  PvpTempo,
  SlowMoMode,
} from '../types/game';

export interface HudCallbacks {
  onStartMatch: () => void;
  onStartSecondHalf: () => void;
  onStartShootout: () => void;
  onMainMenu: () => void;
  onTogglePause: () => void;
  onToggleControls: () => void;
  onCycleCamera: () => void;
  onCycleGfx: () => void;
  onToggleMute: () => void;
  onChangeDrawMode: (mode: DrawToolMode) => void;
  onChangeMentality: (m: Mentality) => void;
  onChangeFormation: (f: FormationId) => void;
  onUpdatePrefs: (patch: Partial<MatchConfigPrefs>) => void;
  onHostRoom: () => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onStartOnlineMatch: () => void;
  onUpdateLobby: (patch: {
    homeClubId?: string;
    awayClubId?: string;
    homeFormation?: FormationId;
    awayFormation?: FormationId;
    pvpTempo?: PvpTempo;
    offsideEnabled?: boolean;
  }) => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`;
}

export class GameHud {
  private root: HTMLElement;
  private cb: HudCallbacks;
  private prefs: MatchConfigPrefs;

  // Cached element refs
  private slomoVignette!: HTMLElement;
  private intentPill!: HTMLElement;
  private intentMain!: HTMLElement;
  private intentSub!: HTMLElement;
  private hudTop!: HTMLElement;
  private hudBottom!: HTMLElement;
  private radarWrap!: HTMLElement;
  private radarCanvas!: HTMLCanvasElement;

  private sbHomeTeam!: HTMLElement;
  private sbAwayTeam!: HTMLElement;
  private sbHomeSwatch!: HTMLElement;
  private sbAwaySwatch!: HTMLElement;
  private sbHomeCode!: HTMLElement;
  private sbAwayCode!: HTMLElement;
  private sbHomeScore!: HTMLElement;
  private sbAwayScore!: HTMLElement;
  private sbHalf!: HTMLElement;
  private sbTime!: HTMLElement;
  private sbDir!: HTMLElement;
  private p2pBadge!: HTMLElement;
  private disconnectBanner!: HTMLElement;
  private disconnectText!: HTMLElement;

  // Online Lobby UI refs
  private tabSolo!: HTMLButtonElement;
  private tabOnline!: HTMLButtonElement;
  private soloPane!: HTMLElement;
  private onlinePane!: HTMLElement;
  private lobbyIdle!: HTMLElement;
  private lobbyRoom!: HTMLElement;
  private joinCodeInput!: HTMLInputElement;
  private lobbyIdleStatus!: HTMLElement;
  private lobbyCodeVal!: HTMLElement;
  private lobbyStatusDot!: HTMLElement;
  private lobbyStatusText!: HTMLElement;
  private lobbySelHome!: HTMLSelectElement;
  private lobbySelAway!: HTMLSelectElement;
  private lobbyTempoBtn!: HTMLButtonElement;
  private lobbyOffsideBtn!: HTMLButtonElement;
  private lobbyHostActions!: HTMLElement;
  private lobbyGuestWait!: HTMLElement;
  private btnStartOnline!: HTMLButtonElement;
  private btnCopyCode!: HTMLButtonElement;
  private btnCopyLink!: HTMLButtonElement;
  private btn2ndHalf!: HTMLButtonElement;
  private htWaitPill!: HTMLElement;
  private btnRematch!: HTMLButtonElement;
  private ftWaitPill!: HTMLElement;
  private ftMenuBtn!: HTMLButtonElement;
  private btnPauseRestart!: HTMLButtonElement;
  private btnPauseMenu!: HTMLButtonElement;
  private currentRoomCode = '';
  private currentLocalFormation: FormationId = '4-3-3';
  private lastPingKey = '';
  private lastLocalSideKey = '';

  private camBtn!: HTMLButtonElement;
  private gfxBtn!: HTMLButtonElement;
  private muteBtn!: HTMLButtonElement;
  private setPiecePill!: HTMLElement;
  private goalBanner!: HTMLElement;
  private goalBannerBar!: HTMLElement;
  private goalBannerKicker!: HTMLElement;
  private goalBannerTitle!: HTMLElement;
  private goalBannerMeta!: HTMLElement;

  private shootoutBar!: HTMLElement;
  private soHomeCode!: HTMLElement;
  private soAwayCode!: HTMLElement;
  private soHomeDots!: HTMLElement;
  private soAwayDots!: HTMLElement;
  private soPrompt!: HTMLElement;

  private bottomTip!: HTMLElement;
  private drawPills!: HTMLElement;
  private defPills!: HTMLElement;

  private preMatchOverlay!: HTMLElement;
  private halfTimeOverlay!: HTMLElement;
  private fullTimeOverlay!: HTMLElement;
  private pauseOverlay!: HTMLElement;
  private controlsOverlay!: HTMLElement;
  private kickoffControls!: HTMLElement;
  private kickoffControlsWanted = false;

  private htScoreBox!: HTMLElement;
  private htStatsBox!: HTMLElement;
  private htFormationRow!: HTMLElement;

  private ftTitle!: HTMLElement;
  private ftScoreBox!: HTMLElement;
  private ftStatsBox!: HTMLElement;
  private ftShootoutBtn!: HTMLButtonElement;

  // Dirty-check caches to avoid redundant DOM writes & innerHTML rebuilds at 60Hz
  private lastIntentKey = '';
  private lastIntentX = -9999;
  private lastIntentY = -9999;
  private lastIntentVisible = false;
  private lastPhase = '';
  private lastHalf = 0;
  private lastClockSec = -1;
  private lastHomeScore = -1;
  private lastAwayScore = -1;
  private lastHomeCode = '';
  private lastAwayCode = '';
  private lastHomeColor = '';
  private lastAwayColor = '';
  private lastAttackDir = 0;
  private lastSlowMoActive = false;
  private lastSetPiecePill: string | null = null;
  private lastAttackingContext: boolean | null = null;
  private lastTipKey = '';
  private lastGoalBannerKey = '';
  private lastShootoutKey = '';
  private lastAtkModKey = '';
  private lastMentKey = '';
  private renderedModalKey = '';

  constructor(root: HTMLElement, prefs: MatchConfigPrefs, cb: HudCallbacks) {
    this.root = root;
    this.prefs = prefs;
    this.cb = cb;
    this.mount();
  }

  getRadarCanvas(): HTMLCanvasElement {
    return this.radarCanvas;
  }

  private buildControlsCardHtml(): string {
    return `
      <div class="controls-card">
        <div class="ctrl-col ctrl-move">
          <div class="ctrl-heading">Move (With Ball)</div>
          <div class="ctrl-row"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>Move / dribble <em>(or arrows)</em></span></div>
          <div class="ctrl-row"><kbd>Drag</kbd><span>Off-ball teammate to run</span></div>
        </div>
        <div class="ctrl-col ctrl-def">
          <div class="ctrl-heading">Defend (AI Auto)</div>
          <div class="ctrl-row"><kbd>AI</kbd><span>AI handles defence</span></div>
          <div class="ctrl-row"><kbd>Click</kbd><span>Pick player + WASD to move</span></div>
          <div class="ctrl-row"><kbd>Ctrl</kbd><span>Press</span><kbd>Shift</kbd><span>Cover</span></div>
        </div>
        <div class="ctrl-col ctrl-pass">
          <div class="ctrl-heading">Pass</div>
          <div class="ctrl-row"><kbd>Click</kbd><span>Straight floor pass</span></div>
          <div class="ctrl-row"><kbd>Ctrl</kbd><span>Curved pass <em>(click or drag)</em></span></div>
          <div class="ctrl-row"><kbd>Shift</kbd><span>Lobbed pass</span></div>
        </div>
        <div class="ctrl-col ctrl-shoot">
          <div class="ctrl-heading">Shoot (Click Goal)</div>
          <div class="ctrl-row"><kbd>Click</kbd><span>Straight low driven</span></div>
          <div class="ctrl-row"><kbd>Ctrl</kbd><span>Curved shot <em>(click or drag)</em></span></div>
          <div class="ctrl-row"><kbd>Shift</kbd><span>Air shot <em>(Ctrl+Shift curls high)</em></span></div>
        </div>
      </div>
    `;
  }

  private mount(): void {
    const clubOptions = CLUBS.map(
      (c) => `<option value="${c.id}">${c.name} (${c.shortCode})</option>`,
    ).join('');
    const controlsCardHtml = this.buildControlsCardHtml();

    this.root.innerHTML = `
      <div id="canvas-host"></div>
      <div id="slomo-vignette"></div>
      <div id="intent-pill">
        <span class="intent-main"></span>
        <span class="intent-sub"></span>
      </div>

      <div id="hud-top" class="hidden">
        <div class="scorebug">
          <div class="sb-team" id="sb-home-team">
            <span class="sb-swatch" id="sb-home-swatch"></span>
            <span id="sb-home-code">ALB</span>
          </div>
          <div class="sb-score">
            <span id="sb-home-score">0</span>
            <span class="sb-sep">-</span>
            <span id="sb-away-score">0</span>
          </div>
          <div class="sb-team" id="sb-away-team">
            <span id="sb-away-code">CRM</span>
            <span class="sb-swatch" id="sb-away-swatch"></span>
          </div>
          <div class="sb-clock">
            <span class="sb-half" id="sb-half">1ST</span>
            <span class="sb-time" id="sb-time">00:00</span>
            <span class="sb-dir" id="sb-dir">ATK →</span>
          </div>
        </div>
        <div class="hud-actions">
          <span class="p2p-badge hidden" id="p2p-badge">P2P</span>
          <button class="icon-btn" id="btn-gfx" title="Cycle Graphics Quality">GFX · MED</button>
          <button class="icon-btn" id="btn-cam" title="Switch Camera (C)">CAM</button>
          <button class="icon-btn" id="btn-mute" title="Toggle Audio">SFX</button>
          <button class="icon-btn" id="btn-controls" title="Controls (?)">?</button>
          <button class="icon-btn" id="btn-pause" title="Pause (Esc)">II</button>
        </div>
      </div>

      <div id="kickoff-controls">
        <div class="ko-header">
          <span class="ko-title">Quick Controls</span>
          <button class="ko-close" id="btn-ko-close">Got it</button>
        </div>
        ${controlsCardHtml}
      </div>

      <div id="disconnect-banner">
        <span id="disconnect-text">Opponent disconnected.</span>
        <button class="copy-btn" id="btn-disc-menu">Back to Menu</button>
      </div>

      <div id="set-piece-pill"></div>

      <div id="shootout-bar">
        <div class="so-row">
          <span id="so-home-code">ALB</span>
          <div class="so-dots" id="so-home-dots"></div>
          <span style="opacity:.4">|</span>
          <div class="so-dots" id="so-away-dots"></div>
          <span id="so-away-code">CRM</span>
        </div>
        <div class="so-prompt" id="so-prompt">DRAW CURVED SHOT INTO GOAL</div>
      </div>

      <div id="goal-banner">
        <div class="gb-color" id="gb-color"></div>
        <div class="gb-body">
          <div class="gb-kicker" id="gb-kicker">GOAL!</div>
          <div class="gb-title" id="gb-title">S. VANCE</div>
          <div class="gb-meta" id="gb-meta">ALB · #9 · 01:24</div>
        </div>
      </div>

      <div id="hud-bottom" class="hidden">
        <div class="control-tip" id="bottom-tip">WASD: Move with ball · Click: Straight pass / Low shot · Ctrl: Curve · Shift: Lob / Air</div>
        <div class="pill-group" id="draw-pills">
          <button class="mode-btn active" data-draw="straight">Straight</button>
          <button class="mode-btn" data-draw="curve">Curve (Ctrl)</button>
          <button class="mode-btn" data-draw="loft">Lob / Air (Shift)</button>
        </div>
        <div class="pill-group hidden" id="def-pills">
          <button class="mode-btn active def" data-ment="balanced">AI Auto</button>
          <button class="mode-btn" data-ment="high-press">Press (Ctrl)</button>
          <button class="mode-btn" data-ment="low-block">Cover (Shift)</button>
        </div>
      </div>

      <div id="radar-wrap" class="hidden">
        <canvas id="radar-canvas" width="220" height="142"></canvas>
      </div>

      <!-- PRE-MATCH OVERLAY -->
      <div class="overlay visible" id="ov-prematch">
        <div class="panel">
          <div class="brand-eyebrow">11 v 11 Draw-The-Line Football</div>
          <h1 class="brand-title">PITCHLINE XI</h1>
          <p class="brand-sub">5-minute full-pitch matches · Curve passes, command runs &amp; score top bins</p>

          <div class="mode-tabs">
            <button class="mode-tab active" id="tab-solo">vs Computer</button>
            <button class="mode-tab" id="tab-online">Play a Friend (1v1)</button>
          </div>

          <div id="solo-pane">
            <div class="setup-grid">
              <div class="field">
                <label for="sel-home">Your Club (Home)</label>
                <select id="sel-home">${clubOptions}</select>
              </div>
              <div class="field">
                <label for="sel-away">Opponent (Computer)</label>
                <select id="sel-away">${clubOptions}</select>
              </div>
            </div>

            <div class="field" style="margin-bottom: 10px;">
              <label>Formation</label>
              <div class="chip-row" id="pre-formation">
                ${FORMATION_IDS.map((f) => `<button class="chip" data-form="${f}">${f}</button>`).join('')}
              </div>
            </div>

            <div class="setup-grid">
              <div class="field">
                <label>Difficulty</label>
                <div class="chip-row" id="pre-diff">
                  <button class="chip" data-diff="club">Club</button>
                  <button class="chip" data-diff="pro">Pro</button>
                  <button class="chip" data-diff="world-class">Elite</button>
                </div>
              </div>
              <div class="field">
                <label>Slow-Mo, Offside &amp; Graphics</label>
                <div class="chip-row">
                  <button class="chip" id="pre-slomo">Smooth</button>
                  <button class="chip" id="pre-offside">Offside: On</button>
                  <button class="chip" id="pre-gfx">GFX: MED</button>
                </div>
              </div>
            </div>

            <button class="primary-btn" id="btn-kickoff">Kick Off (5:00)</button>
          </div>

          <div id="online-pane" class="hidden">
            <div id="lobby-idle">
              <button class="primary-btn" id="btn-host-room" style="margin-top: 2px;">Host a Match (Create Code)</button>
              <div class="field" style="margin-top: 14px;">
                <label for="join-code-input">Or join a friend's 6-character code</label>
                <div class="join-row">
                  <input class="code-input" id="join-code-input" type="text" maxlength="6" placeholder="K9P4MX" autocomplete="off" spellcheck="false" />
                  <button class="secondary-btn" id="btn-join-room" style="width: auto; margin-top: 0; padding: 0 22px;">Join</button>
                </div>
              </div>
              <div id="lobby-idle-status" style="margin-top: 10px; font-size: 12px; color: #fda4af; text-align: center; min-height: 16px;"></div>
              <p style="margin-top: 8px; font-size: 11px; color: var(--text-dim); text-align: center; line-height: 1.4;">
                Direct peer-to-peer WebRTC — no account or game server required. Works best on home Wi-Fi or regular broadband.
              </p>
            </div>

            <div id="lobby-room" class="hidden">
              <div class="code-card">
                <div class="code-label">Match Join Code</div>
                <div class="code-value" id="lobby-code-val">------</div>
                <div class="copy-row">
                  <button class="copy-btn" id="btn-copy-code">Copy Code</button>
                  <button class="copy-btn" id="btn-copy-link">Copy Invite Link</button>
                </div>
              </div>

              <div class="conn-status">
                <span class="conn-dot waiting" id="lobby-status-dot"></span>
                <span id="lobby-status-text">Waiting for friend...</span>
              </div>

              <div class="setup-grid">
                <div class="field">
                  <label for="lobby-sel-home">Host Club (Home)</label>
                  <select id="lobby-sel-home">${clubOptions}</select>
                </div>
                <div class="field">
                  <label for="lobby-sel-away">Guest Club (Away)</label>
                  <select id="lobby-sel-away">${clubOptions}</select>
                </div>
              </div>

              <div class="field" style="margin-bottom: 10px;">
                <label id="lobby-form-label">Your Formation</label>
                <div class="chip-row" id="lobby-formation">
                  ${FORMATION_IDS.map((f) => `<button class="chip" data-form="${f}">${f}</button>`).join('')}
                </div>
              </div>

              <div class="field" style="margin-bottom: 6px;">
                <label>Match Rules (Host Controls)</label>
                <div class="chip-row">
                  <button class="chip" id="lobby-tempo">Tactical Slow-Mo</button>
                  <button class="chip" id="lobby-offside">Offside: On</button>
                </div>
              </div>

              <div id="lobby-host-actions">
                <button class="primary-btn" id="btn-start-online" disabled>Kick Off Online Match (5:00)</button>
              </div>
              <div id="lobby-guest-wait" class="wait-pill hidden">Waiting for Host to kick off...</div>
              <button class="secondary-btn" id="btn-leave-room">Leave Room</button>
            </div>
          </div>

          ${controlsCardHtml}
          <p class="controls-footnote">Drag directly on an off-ball teammate for a run · Press <kbd>?</kbd> anytime to view controls · <kbd>C</kbd> Camera · <kbd>1/2/3</kbd> Defence</p>
        </div>
      </div>

      <!-- HALF-TIME OVERLAY -->
      <div class="overlay" id="ov-halftime">
        <div class="panel">
          <div class="brand-eyebrow">Half Time · Ends Swap</div>
          <div class="modal-score" id="ht-score"></div>
          <div id="ht-stats"></div>
          <div class="field" style="margin-top: 14px;">
            <label>Adjust Formation</label>
            <div class="chip-row" id="ht-formation">
              ${FORMATION_IDS.map((f) => `<button class="chip" data-form="${f}">${f}</button>`).join('')}
            </div>
          </div>
          <button class="primary-btn" id="btn-2nd-half">Start 2nd Half (2:30)</button>
          <div class="wait-pill hidden" id="ht-wait-pill">Waiting for Host to start 2nd half...</div>
        </div>
      </div>

      <!-- FULL-TIME OVERLAY -->
      <div class="overlay" id="ov-fulltime">
        <div class="panel">
          <div class="brand-eyebrow" id="ft-title">Full Time</div>
          <div class="modal-score" id="ft-score"></div>
          <div id="ft-stats"></div>
          <button class="primary-btn hidden" id="btn-shootout">Penalty Shootout</button>
          <button class="primary-btn" id="btn-rematch">Rematch</button>
          <div class="wait-pill hidden" id="ft-wait-pill">Waiting for Host...</div>
          <button class="secondary-btn" id="btn-ft-menu">Back to Menu</button>
        </div>
      </div>

      <!-- PAUSE OVERLAY -->
      <div class="overlay" id="ov-pause">
        <div class="panel" style="max-width: 380px;">
          <div class="brand-eyebrow">Match Paused</div>
          <button class="primary-btn" id="btn-resume">Resume Match</button>
          <button class="secondary-btn" id="btn-pause-controls">Controls (?)</button>
          <button class="secondary-btn" id="btn-pause-restart">Restart Match</button>
          <button class="secondary-btn" id="btn-pause-menu">Quit to Menu</button>
        </div>
      </div>

      <!-- CONTROLS OVERLAY -->
      <div class="overlay" id="ov-controls">
        <div class="panel">
          <div class="brand-eyebrow">Controls Reference</div>
          <h2 class="modal-heading">How to Play</h2>
          ${controlsCardHtml}
          <div class="ctrl-extras">
            <div><kbd>Drag teammate</kbd> Send off-ball teammate on a run</div>
            <div><kbd>Ctrl + Shift</kbd> Curved lobbed pass or curved air shot</div>
            <div><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> Toggle Press / AI Auto / Cover</div>
            <div><kbd>C</kbd> Cycle camera · <kbd>Space</kbd> Freeze slow-mo · <kbd>Esc</kbd> Pause</div>
          </div>
          <button class="primary-btn" id="btn-controls-close">Got It</button>
        </div>
      </div>
    `;

    // Query elements
    this.slomoVignette = this.root.querySelector('#slomo-vignette')!;
    this.intentPill = this.root.querySelector('#intent-pill')!;
    this.intentMain = this.intentPill.querySelector('.intent-main')!;
    this.intentSub = this.intentPill.querySelector('.intent-sub')!;
    this.hudTop = this.root.querySelector('#hud-top')!;
    this.hudBottom = this.root.querySelector('#hud-bottom')!;
    this.radarWrap = this.root.querySelector('#radar-wrap')!;
    this.radarCanvas = this.root.querySelector('#radar-canvas')!;

    this.sbHomeTeam = this.root.querySelector('#sb-home-team')!;
    this.sbAwayTeam = this.root.querySelector('#sb-away-team')!;
    this.sbHomeSwatch = this.root.querySelector('#sb-home-swatch')!;
    this.sbAwaySwatch = this.root.querySelector('#sb-away-swatch')!;
    this.sbHomeCode = this.root.querySelector('#sb-home-code')!;
    this.sbAwayCode = this.root.querySelector('#sb-away-code')!;
    this.sbHomeScore = this.root.querySelector('#sb-home-score')!;
    this.sbAwayScore = this.root.querySelector('#sb-away-score')!;
    this.sbHalf = this.root.querySelector('#sb-half')!;
    this.sbTime = this.root.querySelector('#sb-time')!;
    this.sbDir = this.root.querySelector('#sb-dir')!;
    this.p2pBadge = this.root.querySelector('#p2p-badge')!;
    this.disconnectBanner = this.root.querySelector('#disconnect-banner')!;
    this.disconnectText = this.root.querySelector('#disconnect-text')!;

    this.tabSolo = this.root.querySelector('#tab-solo')!;
    this.tabOnline = this.root.querySelector('#tab-online')!;
    this.soloPane = this.root.querySelector('#solo-pane')!;
    this.onlinePane = this.root.querySelector('#online-pane')!;
    this.lobbyIdle = this.root.querySelector('#lobby-idle')!;
    this.lobbyRoom = this.root.querySelector('#lobby-room')!;
    this.joinCodeInput = this.root.querySelector('#join-code-input')!;
    this.lobbyIdleStatus = this.root.querySelector('#lobby-idle-status')!;
    this.lobbyCodeVal = this.root.querySelector('#lobby-code-val')!;
    this.lobbyStatusDot = this.root.querySelector('#lobby-status-dot')!;
    this.lobbyStatusText = this.root.querySelector('#lobby-status-text')!;
    this.lobbySelHome = this.root.querySelector('#lobby-sel-home')!;
    this.lobbySelAway = this.root.querySelector('#lobby-sel-away')!;
    this.lobbyTempoBtn = this.root.querySelector('#lobby-tempo')!;
    this.lobbyOffsideBtn = this.root.querySelector('#lobby-offside')!;
    this.lobbyHostActions = this.root.querySelector('#lobby-host-actions')!;
    this.lobbyGuestWait = this.root.querySelector('#lobby-guest-wait')!;
    this.btnStartOnline = this.root.querySelector('#btn-start-online')!;
    this.btnCopyCode = this.root.querySelector('#btn-copy-code')!;
    this.btnCopyLink = this.root.querySelector('#btn-copy-link')!;
    this.btn2ndHalf = this.root.querySelector('#btn-2nd-half')!;
    this.htWaitPill = this.root.querySelector('#ht-wait-pill')!;
    this.btnRematch = this.root.querySelector('#btn-rematch')!;
    this.ftWaitPill = this.root.querySelector('#ft-wait-pill')!;
    this.ftMenuBtn = this.root.querySelector('#btn-ft-menu')!;
    this.btnPauseRestart = this.root.querySelector('#btn-pause-restart')!;
    this.btnPauseMenu = this.root.querySelector('#btn-pause-menu')!;

    this.camBtn = this.root.querySelector('#btn-cam')!;
    this.gfxBtn = this.root.querySelector('#btn-gfx')!;
    this.muteBtn = this.root.querySelector('#btn-mute')!;
    this.setPiecePill = this.root.querySelector('#set-piece-pill')!;
    this.goalBanner = this.root.querySelector('#goal-banner')!;
    this.goalBannerBar = this.root.querySelector('#gb-color')!;
    this.goalBannerKicker = this.root.querySelector('#gb-kicker')!;
    this.goalBannerTitle = this.root.querySelector('#gb-title')!;
    this.goalBannerMeta = this.root.querySelector('#gb-meta')!;

    this.shootoutBar = this.root.querySelector('#shootout-bar')!;
    this.soHomeCode = this.root.querySelector('#so-home-code')!;
    this.soAwayCode = this.root.querySelector('#so-away-code')!;
    this.soHomeDots = this.root.querySelector('#so-home-dots')!;
    this.soAwayDots = this.root.querySelector('#so-away-dots')!;
    this.soPrompt = this.root.querySelector('#so-prompt')!;

    this.bottomTip = this.root.querySelector('#bottom-tip')!;
    this.drawPills = this.root.querySelector('#draw-pills')!;
    this.defPills = this.root.querySelector('#def-pills')!;

    this.preMatchOverlay = this.root.querySelector('#ov-prematch')!;
    this.halfTimeOverlay = this.root.querySelector('#ov-halftime')!;
    this.fullTimeOverlay = this.root.querySelector('#ov-fulltime')!;
    this.pauseOverlay = this.root.querySelector('#ov-pause')!;
    this.controlsOverlay = this.root.querySelector('#ov-controls')!;
    this.kickoffControls = this.root.querySelector('#kickoff-controls')!;

    this.htScoreBox = this.root.querySelector('#ht-score')!;
    this.htStatsBox = this.root.querySelector('#ht-stats')!;
    this.htFormationRow = this.root.querySelector('#ht-formation')!;

    this.ftTitle = this.root.querySelector('#ft-title')!;
    this.ftScoreBox = this.root.querySelector('#ft-score')!;
    this.ftStatsBox = this.root.querySelector('#ft-stats')!;
    this.ftShootoutBtn = this.root.querySelector('#btn-shootout')!;

    this.bindEvents();
    this.syncPrefsUI();
  }

  private bindEvents(): void {
    const selHome = this.root.querySelector('#sel-home') as HTMLSelectElement;
    const selAway = this.root.querySelector('#sel-away') as HTMLSelectElement;
    selHome.value = this.prefs.homeClubId;
    selAway.value = this.prefs.awayClubId;

    selHome.addEventListener('change', () => {
      this.prefs.homeClubId = selHome.value;
      this.cb.onUpdatePrefs({ homeClubId: selHome.value });
    });
    selAway.addEventListener('change', () => {
      this.prefs.awayClubId = selAway.value;
      this.cb.onUpdatePrefs({ awayClubId: selAway.value });
    });

    this.root.querySelectorAll('#pre-formation .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = (btn as HTMLElement).dataset.form as FormationId;
        this.prefs.homeFormation = f;
        this.cb.onUpdatePrefs({ homeFormation: f });
        this.syncPrefsUI();
      });
    });

    this.htFormationRow.querySelectorAll('.chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = (btn as HTMLElement).dataset.form as FormationId;
        this.prefs.homeFormation = f;
        this.cb.onChangeFormation(f);
        this.syncPrefsUI();
      });
    });

    this.root.querySelectorAll('#pre-diff .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = (btn as HTMLElement).dataset.diff as Difficulty;
        this.prefs.difficulty = d;
        this.cb.onUpdatePrefs({ difficulty: d });
        this.syncPrefsUI();
      });
    });

    const slomoBtn = this.root.querySelector('#pre-slomo')!;
    slomoBtn.addEventListener('click', () => {
      const order: SlowMoMode[] = ['smooth', 'freeze', 'fast'];
      const next = order[(order.indexOf(this.prefs.slowMoMode) + 1) % order.length];
      this.prefs.slowMoMode = next;
      this.cb.onUpdatePrefs({ slowMoMode: next });
      this.syncPrefsUI();
    });

    const offsideBtn = this.root.querySelector('#pre-offside')!;
    offsideBtn.addEventListener('click', () => {
      this.prefs.offsideEnabled = !this.prefs.offsideEnabled;
      this.cb.onUpdatePrefs({ offsideEnabled: this.prefs.offsideEnabled });
      this.syncPrefsUI();
    });

    this.root.querySelector('#pre-gfx')!.addEventListener('click', () => {
      this.cb.onCycleGfx();
    });

    this.root.querySelector('#btn-kickoff')!.addEventListener('click', () => this.cb.onStartMatch());
    this.root.querySelector('#btn-2nd-half')!.addEventListener('click', () => this.cb.onStartSecondHalf());
    this.ftShootoutBtn.addEventListener('click', () => this.cb.onStartShootout());
    this.root.querySelector('#btn-rematch')!.addEventListener('click', () => this.cb.onStartMatch());
    this.root.querySelector('#btn-ft-menu')!.addEventListener('click', () => this.cb.onMainMenu());
    this.root.querySelector('#btn-resume')!.addEventListener('click', () => this.cb.onTogglePause());
    this.root.querySelector('#btn-pause-controls')!.addEventListener('click', () => this.cb.onToggleControls());
    this.root.querySelector('#btn-pause-restart')!.addEventListener('click', () => {
      this.cb.onTogglePause();
      this.cb.onStartMatch();
    });
    this.root.querySelector('#btn-pause-menu')!.addEventListener('click', () => {
      this.cb.onTogglePause();
      this.cb.onMainMenu();
    });

    this.camBtn.addEventListener('click', () => this.cb.onCycleCamera());
    this.gfxBtn.addEventListener('click', () => this.cb.onCycleGfx());
    this.muteBtn.addEventListener('click', () => this.cb.onToggleMute());
    this.root.querySelector('#btn-controls')!.addEventListener('click', () => this.cb.onToggleControls());
    this.root.querySelector('#btn-controls-close')!.addEventListener('click', () => this.cb.onToggleControls());
    this.root.querySelector('#btn-ko-close')!.addEventListener('click', () => this.dismissKickoffControls());
    this.controlsOverlay.addEventListener('click', (e) => {
      if (e.target === this.controlsOverlay) this.cb.onToggleControls();
    });
    this.root.querySelector('#btn-pause')!.addEventListener('click', () => this.cb.onTogglePause());

    this.drawPills.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.draw as DrawToolMode;
        this.cb.onChangeDrawMode(mode);
      });
    });

    this.defPills.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = (btn as HTMLElement).dataset.ment as Mentality;
        this.cb.onChangeMentality(m);
      });
    });

    // Mode tabs (vs Computer / Play a Friend)
    this.tabSolo.addEventListener('click', () => this.showOnlineTab(false));
    this.tabOnline.addEventListener('click', () => this.showOnlineTab(true));

    // Online Lobby actions
    this.root.querySelector('#btn-host-room')!.addEventListener('click', () => this.cb.onHostRoom());
    this.root.querySelector('#btn-join-room')!.addEventListener('click', () => {
      this.cb.onJoinRoom(this.joinCodeInput.value);
    });
    this.joinCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.cb.onJoinRoom(this.joinCodeInput.value);
    });
    this.joinCodeInput.addEventListener('input', () => {
      this.joinCodeInput.value = this.joinCodeInput.value
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 6);
    });
    this.root.querySelector('#btn-leave-room')!.addEventListener('click', () => this.cb.onLeaveRoom());
    this.btnStartOnline.addEventListener('click', () => this.cb.onStartOnlineMatch());
    this.root.querySelector('#btn-disc-menu')!.addEventListener('click', () => this.cb.onLeaveRoom());

    const flashCopy = (btn: HTMLButtonElement, text: string, defaultLabel: string) => {
      navigator.clipboard?.writeText(text).catch(() => {});
      btn.textContent = 'Copied!';
      window.setTimeout(() => {
        btn.textContent = defaultLabel;
      }, 1400);
    };
    this.btnCopyCode.addEventListener('click', () => {
      if (this.currentRoomCode) flashCopy(this.btnCopyCode, this.currentRoomCode, 'Copy Code');
    });
    this.btnCopyLink.addEventListener('click', () => {
      if (!this.currentRoomCode) return;
      const base = `${window.location.origin}${window.location.pathname}`;
      flashCopy(this.btnCopyLink, `${base}?join=${this.currentRoomCode}`, 'Copy Invite Link');
    });

    this.lobbySelHome.addEventListener('change', () => {
      this.cb.onUpdateLobby({ homeClubId: this.lobbySelHome.value });
    });
    this.lobbySelAway.addEventListener('change', () => {
      this.cb.onUpdateLobby({ awayClubId: this.lobbySelAway.value });
    });
    this.root.querySelectorAll('#lobby-formation .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = (btn as HTMLElement).dataset.form as FormationId;
        if (this.lobbySelHome.disabled) {
          this.cb.onUpdateLobby({ awayFormation: f });
        } else {
          this.cb.onUpdateLobby({ homeFormation: f });
        }
      });
    });
    this.lobbyTempoBtn.addEventListener('click', () => {
      const next: PvpTempo = this.lobbyTempoBtn.dataset.tempo === 'live' ? 'tactical' : 'live';
      this.cb.onUpdateLobby({ pvpTempo: next });
    });
    this.lobbyOffsideBtn.addEventListener('click', () => {
      const currentlyOn = this.lobbyOffsideBtn.dataset.on === '1';
      this.cb.onUpdateLobby({ offsideEnabled: !currentlyOn });
    });
  }

  showOnlineTab(online: boolean): void {
    this.tabSolo.classList.toggle('active', !online);
    this.tabOnline.classList.toggle('active', online);
    this.soloPane.classList.toggle('hidden', online);
    this.onlinePane.classList.toggle('hidden', !online);
  }

  setJoinCodeInput(code: string): void {
    this.joinCodeInput.value = code;
  }

  showDisconnectBanner(text: string | null): void {
    if (text) {
      this.disconnectText.textContent = text;
      this.disconnectBanner.classList.add('visible');
    } else {
      this.disconnectBanner.classList.remove('visible');
    }
  }

  updateLobby(state: LobbyState): void {
    this.currentRoomCode = state.roomCode;
    const inRoom = state.role === 'host' || state.role === 'guest';
    this.lobbyIdle.classList.toggle('hidden', inRoom);
    this.lobbyRoom.classList.toggle('hidden', !inRoom);

    if (!inRoom) {
      this.lobbyIdleStatus.textContent =
        state.status === 'error' || state.status === 'disconnected' ? state.statusText : '';
      return;
    }

    const isHost = state.role === 'host';
    this.lobbyCodeVal.textContent = state.roomCode || '------';
    this.lobbyStatusDot.className = `conn-dot ${state.status}`;
    this.lobbyStatusText.textContent =
      state.status === 'connected' && state.pingMs !== null
        ? `Connected via P2P · ${state.pingMs}ms`
        : state.statusText;

    this.lobbySelHome.value = state.homeClubId;
    this.lobbySelAway.value = state.awayClubId;
    this.lobbySelHome.disabled = !isHost;
    this.lobbySelAway.disabled = isHost;

    const myForm = isHost ? state.homeFormation : state.awayFormation;
    this.root.querySelector('#lobby-form-label')!.textContent = isHost
      ? 'Your Formation (Host · Home)'
      : 'Your Formation (Guest · Away)';
    this.root.querySelectorAll('#lobby-formation .chip').forEach((b) => {
      b.classList.toggle('active', (b as HTMLElement).dataset.form === myForm);
    });

    this.lobbyTempoBtn.dataset.tempo = state.pvpTempo;
    this.lobbyTempoBtn.textContent =
      state.pvpTempo === 'tactical' ? 'Tempo: Tactical Slow-Mo' : 'Tempo: Live Real-Time';
    this.lobbyTempoBtn.classList.toggle('active', state.pvpTempo === 'tactical');
    this.lobbyTempoBtn.disabled = !isHost;

    this.lobbyOffsideBtn.dataset.on = state.offsideEnabled ? '1' : '0';
    this.lobbyOffsideBtn.textContent = `Offside: ${state.offsideEnabled ? 'On' : 'Off'}`;
    this.lobbyOffsideBtn.classList.toggle('active', state.offsideEnabled);
    this.lobbyOffsideBtn.disabled = !isHost;

    this.lobbyHostActions.classList.toggle('hidden', !isHost);
    this.lobbyGuestWait.classList.toggle('hidden', isHost);
    this.btnStartOnline.disabled = state.status !== 'connected';
    this.lobbyGuestWait.textContent =
      state.status === 'connected'
        ? 'Connected — waiting for Host to kick off...'
        : state.statusText;
  }

  private syncPrefsUI(): void {
    this.root.querySelectorAll('#pre-formation .chip, #ht-formation .chip').forEach((b) => {
      b.classList.toggle('active', (b as HTMLElement).dataset.form === this.prefs.homeFormation);
    });
    this.root.querySelectorAll('#pre-diff .chip').forEach((b) => {
      b.classList.toggle('active', (b as HTMLElement).dataset.diff === this.prefs.difficulty);
    });
    const slomoLabel: Record<SlowMoMode, string> = {
      smooth: 'Smooth Slow-Mo',
      freeze: 'Freeze Draw',
      fast: 'Fast Flow',
    };
    this.root.querySelector('#pre-slomo')!.textContent = slomoLabel[this.prefs.slowMoMode];
    const offBtn = this.root.querySelector('#pre-offside')!;
    offBtn.textContent = `Offside: ${this.prefs.offsideEnabled ? 'On' : 'Off'}`;
    offBtn.classList.toggle('active', this.prefs.offsideEnabled);
  }

  setCameraLabel(mode: CameraMode): void {
    const labels: Record<CameraMode, string> = {
      broadcast: 'CAM · TV',
      score: 'CAM · PRO',
      tactical: 'CAM · HIGH',
    };
    this.camBtn.textContent = labels[mode];
  }

  setGfxLabel(q: GfxQuality): void {
    const label = q.toUpperCase();
    this.gfxBtn.textContent = `GFX · ${label}`;
    const preGfx = this.root.querySelector('#pre-gfx');
    if (preGfx) preGfx.textContent = `GFX: ${label}`;
  }

  setMuteLabel(muted: boolean): void {
    this.muteBtn.textContent = muted ? 'MUTE' : 'SFX';
  }

  setDrawModeActive(mode: DrawToolMode): void {
    this.setAttackModifiersActive(mode, false, false);
  }

  setAttackModifiersActive(mode: DrawToolMode, ctrlHeld: boolean, shiftHeld: boolean): void {
    const wantCurve = ctrlHeld || mode === 'curve';
    const wantLoft = shiftHeld || mode === 'loft';
    const isStraight = !wantCurve && !wantLoft;
    const key = `${isStraight ? 1 : 0}${wantCurve ? 1 : 0}${wantLoft ? 1 : 0}`;
    if (key === this.lastAtkModKey) return;
    this.lastAtkModKey = key;

    this.drawPills.querySelectorAll('.mode-btn').forEach((b) => {
      const id = (b as HTMLElement).dataset.draw;
      const active =
        (id === 'straight' && isStraight) ||
        (id === 'curve' && wantCurve) ||
        (id === 'loft' && wantLoft);
      b.classList.toggle('active', active);
      b.classList.toggle('curve', id === 'curve' && active);
      b.classList.toggle('loft', id === 'loft' && active);
    });
  }

  setMentalityActive(m: Mentality): void {
    if (m === this.lastMentKey) return;
    this.lastMentKey = m;
    this.defPills.querySelectorAll('.mode-btn').forEach((b) => {
      const id = (b as HTMLElement).dataset.ment;
      const active = id === m;
      b.classList.toggle('active', active);
      b.classList.toggle('def', active && m === 'balanced');
      b.classList.toggle('press', active && m === 'high-press');
      b.classList.toggle('cover', active && m === 'low-block');
    });
  }

  setControlsOpen(open: boolean): void {
    this.controlsOverlay.classList.toggle('visible', open);
  }

  showKickoffControls(): void {
    this.kickoffControlsWanted = true;
    this.kickoffControls.classList.add('visible');
  }

  dismissKickoffControls(): void {
    this.kickoffControlsWanted = false;
    this.kickoffControls.classList.remove('visible');
  }

  setPaused(paused: boolean): void {
    this.pauseOverlay.classList.toggle('visible', paused);
  }

  updateIntentPill(preview: DrawPreview | null, screenX: number, screenY: number): void {
    if (!preview) {
      if (this.lastIntentVisible) {
        this.intentPill.classList.remove('visible');
        this.lastIntentVisible = false;
      }
      return;
    }
    const rx = Math.round(screenX);
    const ry = Math.round(screenY);
    if (rx !== this.lastIntentX || ry !== this.lastIntentY) {
      this.intentPill.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -145%)`;
      this.lastIntentX = rx;
      this.lastIntentY = ry;
    }
    const warn = !!(preview.isOffsideWarning || preview.isOverBar);
    const shot = preview.type === 'SHOT' || preview.type === 'SHOOTOUT_SHOT';
    const sub = preview.subLabel ?? '';
    const key = `${preview.label}|${sub}|${warn}|${shot}`;
    if (key !== this.lastIntentKey) {
      this.intentMain.textContent = preview.label;
      this.intentSub.textContent = sub;
      this.intentSub.style.display = sub ? 'block' : 'none';
      this.intentPill.classList.toggle('warn', warn);
      this.intentPill.classList.toggle('shot', shot);
      this.lastIntentKey = key;
    }
    if (!this.lastIntentVisible) {
      this.intentPill.classList.add('visible');
      this.lastIntentVisible = true;
    }
  }

  private renderStatsHtml(
    h: MatchStats,
    a: MatchStats,
    homeColor: string,
    awayColor: string,
  ): string {
    const totalPoss = Math.max(0.01, h.possessionTime + a.possessionTime);
    const hPoss = Math.round((h.possessionTime / totalPoss) * 100);
    const aPoss = 100 - hPoss;
    const hAcc = h.passesAttempted > 0 ? Math.round((h.passesCompleted / h.passesAttempted) * 100) : 0;
    const aAcc = a.passesAttempted > 0 ? Math.round((a.passesCompleted / a.passesAttempted) * 100) : 0;

    const rows: Array<[string, string, string, number, number]> = [
      ['Possession', `${hPoss}%`, `${aPoss}%`, hPoss, aPoss],
      ['Shots (On Target)', `${h.shots} (${h.shotsOnTarget})`, `${a.shots} (${a.shotsOnTarget})`, h.shots, a.shots],
      ['Pass Accuracy', `${hAcc}%`, `${aAcc}%`, hAcc, aAcc],
      ['Tackles / Int.', `${h.tackles + h.interceptions}`, `${a.tackles + a.interceptions}`, h.tackles + h.interceptions, a.tackles + a.interceptions],
      ['Saves', `${h.saves}`, `${a.saves}`, h.saves, a.saves],
      ['xG', h.xg.toFixed(2), a.xg.toFixed(2), h.xg, a.xg],
    ];

    return rows
      .map(([label, hTxt, aTxt, hVal, aVal]) => {
        const sum = hVal + aVal;
        const pct = sum > 0 ? (hVal / sum) * 100 : 50;
        return `
          <div class="stat-row">
            <span style="text-align:left">${hTxt}</span>
            <div class="stat-center">
              <span class="stat-label">${label}</span>
              <div class="stat-bar">
                <div class="stat-bar-home" style="width:${pct}%; background:${homeColor}"></div>
                <div class="stat-bar-away" style="background:${awayColor}"></div>
              </div>
            </div>
            <span style="text-align:right">${aTxt}</span>
          </div>
        `;
      })
      .join('');
  }

  update(snap: HudSnapshot): void {
    const inLiveMatch =
      snap.phase === 'PLAYING' ||
      snap.phase === 'SET_PIECE' ||
      snap.phase === 'GOAL_CELEBRATION' ||
      snap.phase === 'SHOOTOUT';

    if (snap.phase !== this.lastPhase) {
      this.preMatchOverlay.classList.toggle('visible', snap.phase === 'PRE_MATCH');
      this.halfTimeOverlay.classList.toggle('visible', snap.phase === 'HALFTIME');
      this.fullTimeOverlay.classList.toggle('visible', snap.phase === 'FULLTIME');
      this.hudTop.classList.toggle('hidden', !inLiveMatch);
      this.hudBottom.classList.toggle('hidden', !inLiveMatch || snap.phase === 'SHOOTOUT' || snap.phase === 'GOAL_CELEBRATION');
      this.radarWrap.classList.toggle('hidden', !inLiveMatch || snap.phase === 'SHOOTOUT');
      if (snap.phase !== 'PLAYING' && snap.phase !== 'SET_PIECE' && this.kickoffControlsWanted) {
        this.dismissKickoffControls();
      }
      this.lastPhase = snap.phase;
    }

    // Scorebug (only mutate changed fields)
    const homeColor = snap.homeClub.kits.primary;
    const awayColor = snap.awayActiveKit.primary;
    if (homeColor !== this.lastHomeColor) {
      this.sbHomeSwatch.style.background = homeColor;
      this.lastHomeColor = homeColor;
    }
    if (awayColor !== this.lastAwayColor) {
      this.sbAwaySwatch.style.background = awayColor;
      this.lastAwayColor = awayColor;
    }
    if (snap.homeClub.shortCode !== this.lastHomeCode) {
      this.sbHomeCode.textContent = snap.homeClub.shortCode;
      this.lastHomeCode = snap.homeClub.shortCode;
    }
    if (snap.awayClub.shortCode !== this.lastAwayCode) {
      this.sbAwayCode.textContent = snap.awayClub.shortCode;
      this.lastAwayCode = snap.awayClub.shortCode;
    }
    if (snap.homeScore !== this.lastHomeScore) {
      this.sbHomeScore.textContent = String(snap.homeScore);
      this.lastHomeScore = snap.homeScore;
    }
    if (snap.awayScore !== this.lastAwayScore) {
      this.sbAwayScore.textContent = String(snap.awayScore);
      this.lastAwayScore = snap.awayScore;
    }
    const halfKey = snap.phase === 'SHOOTOUT' ? 3 : snap.half;
    if (halfKey !== this.lastHalf) {
      this.sbHalf.textContent = snap.phase === 'SHOOTOUT' ? 'PENS' : snap.half === 1 ? '1ST' : '2ND';
      this.lastHalf = halfKey;
    }
    const clockSec = Math.max(0, Math.floor(snap.matchClock));
    if (clockSec !== this.lastClockSec) {
      this.sbTime.textContent = formatClock(clockSec);
      this.lastClockSec = clockSec;
    }
    if (snap.attackDirLocal !== this.lastAttackDir) {
      this.sbDir.textContent = snap.attackDirLocal > 0 ? 'ATK →' : '← ATK';
      this.lastAttackDir = snap.attackDirLocal;
    }
    const localSideKey = `${snap.netRole}|${snap.localSide}`;
    if (localSideKey !== this.lastLocalSideKey) {
      this.sbHomeTeam.classList.toggle('local-side', snap.netRole !== 'offline' && snap.localSide === 'home');
      this.sbAwayTeam.classList.toggle('local-side', snap.netRole !== 'offline' && snap.localSide === 'away');
      this.btnPauseRestart.classList.toggle('hidden', snap.netRole === 'guest');
      this.btnPauseMenu.textContent = snap.netRole !== 'offline' ? 'Leave Online Match' : 'Quit to Menu';
      this.ftMenuBtn.textContent = snap.netRole !== 'offline' ? 'Leave Online Match' : 'Back to Menu';
      this.lastLocalSideKey = localSideKey;
    }
    const pingKey = snap.netRole === 'offline' ? 'off' : `${snap.pingMs ?? ''}`;
    if (pingKey !== this.lastPingKey) {
      if (snap.netRole === 'offline') {
        this.p2pBadge.classList.add('hidden');
      } else {
        this.p2pBadge.classList.remove('hidden');
        this.p2pBadge.textContent = snap.pingMs !== null ? `P2P · ${snap.pingMs}ms` : 'P2P';
      }
      this.lastPingKey = pingKey;
    }

    // Slow-Mo vignette feedback
    const slowMoActive = inLiveMatch && snap.slowMoFactor < 0.35;
    if (slowMoActive !== this.lastSlowMoActive) {
      this.slomoVignette.classList.toggle('active', slowMoActive);
      this.lastSlowMoActive = slowMoActive;
    }

    // Set-piece pill
    if (snap.setPiecePill !== this.lastSetPiecePill) {
      if (snap.setPiecePill) {
        this.setPiecePill.textContent = snap.setPiecePill;
        this.setPiecePill.classList.add('visible');
      } else {
        this.setPiecePill.classList.remove('visible');
      }
      this.lastSetPiecePill = snap.setPiecePill;
    }

    // Contextual attack / defense bar
    const attackingContext = snap.playerHasBall || snap.playerReceiving;
    if (attackingContext !== this.lastAttackingContext) {
      this.drawPills.classList.toggle('hidden', !attackingContext);
      this.defPills.classList.toggle('hidden', attackingContext);
      this.lastAttackingContext = attackingContext;
    }
    const tipKey = attackingContext
      ? snap.playerReceiving && !snap.playerHasBall
        ? '1t'
        : 'atk'
      : snap.selectedDefenderNumber !== null
        ? `def:${snap.selectedDefenderNumber}`
        : 'def';
    if (tipKey !== this.lastTipKey) {
      this.bottomTip.textContent =
        tipKey === '1t'
          ? '1-Touch: Click to pass/shoot · Ctrl: Curve · Shift: Lob / Air'
          : tipKey === 'atk'
            ? 'WASD: Move with ball · Click: Straight pass / Low shot · Ctrl: Curve · Shift: Lob / Air'
            : snap.selectedDefenderNumber !== null
              ? `Controlling #${snap.selectedDefenderNumber} (WASD) · Click empty pitch for AI · Hold Ctrl: Press · Hold Shift: Cover`
              : 'AI auto-defends · Click a player + WASD to control · Hold Ctrl: Press · Hold Shift: Cover';
      this.lastTipKey = tipKey;
    }

    // Goal banner
    const gb = snap.goalBanner;
    const goalKey = gb
      ? `${gb.clubColor}|${gb.flairTag}|${gb.scorerName}|${gb.clubCode}|${gb.scorerNumber}|${gb.minuteText}`
      : '';
    if (goalKey !== this.lastGoalBannerKey) {
      if (gb) {
        this.goalBannerBar.style.background = gb.clubColor;
        this.goalBannerKicker.textContent = gb.flairTag;
        this.goalBannerTitle.textContent = gb.scorerName.toUpperCase();
        this.goalBannerMeta.textContent = `${gb.clubCode} · #${gb.scorerNumber} · ${gb.minuteText}`;
        this.goalBanner.classList.add('visible');
      } else {
        this.goalBanner.classList.remove('visible');
      }
      this.lastGoalBannerKey = goalKey;
    }

    // Shootout bar (only rebuild dots when shootout state changes)
    if (snap.phase === 'SHOOTOUT' && snap.shootout) {
      const so = snap.shootout;
      const isKicking = so.turnSide === snap.localSide;
      const myLocked = isKicking ? Boolean(so.kickerLocked) : Boolean(so.keeperLocked);
      const soKey = `${snap.homeClub.shortCode}|${snap.awayClub.shortCode}|${so.kicksHome.join(',')}|${so.kicksAway.join(',')}|${so.phase}|${so.turnSide}|${so.lastResultText}|${snap.localSide}|${myLocked}`;
      if (soKey !== this.lastShootoutKey) {
        this.shootoutBar.classList.add('visible');
        this.soHomeCode.textContent = snap.homeClub.shortCode;
        this.soAwayCode.textContent = snap.awayClub.shortCode;
        const dotsHtml = (arr: boolean[]) =>
          [0, 1, 2, 3, 4]
            .map((i) => {
              const cls = i >= arr.length ? '' : arr[i] ? 'goal' : 'miss';
              return `<span class="so-dot ${cls}"></span>`;
            })
            .join('');
        this.soHomeDots.innerHTML = dotsHtml(so.kicksHome);
        this.soAwayDots.innerHTML = dotsHtml(so.kicksAway);
        this.soPrompt.textContent =
          so.phase === 'RESULT'
            ? so.lastResultText
            : myLocked && snap.awayIsHuman
              ? 'LOCKED IN · Waiting for opponent...'
              : isKicking
                ? 'PENALTY · Click goal: Low driven · Ctrl: Curve · Shift: Air'
                : 'SAVE IT · Click left, center, or right · Shift: High save!';
        this.lastShootoutKey = soKey;
      }
    } else if (this.lastShootoutKey !== '') {
      this.shootoutBar.classList.remove('visible');
      this.lastShootoutKey = '';
    }

    // Halftime modal content (render once on entry!)
    if (snap.phase === 'HALFTIME') {
      const isGuest = snap.netRole === 'guest';
      const key = `HT|${snap.homeScore}|${snap.awayScore}|${snap.homeClub.shortCode}|${snap.awayClub.shortCode}|${snap.netRole}|${snap.localFormation}`;
      if (key !== this.renderedModalKey) {
        this.htScoreBox.innerHTML = `
          <div class="modal-club"><span class="sb-swatch" style="background:${homeColor}"></span>${snap.homeClub.shortCode}</div>
          <span>${snap.homeScore} - ${snap.awayScore}</span>
          <div class="modal-club">${snap.awayClub.shortCode}<span class="sb-swatch" style="background:${awayColor}"></span></div>
        `;
        this.htStatsBox.innerHTML = this.renderStatsHtml(
          snap.homeStats,
          snap.awayStats,
          homeColor,
          awayColor,
        );
        this.currentLocalFormation = snap.localFormation;
        this.htFormationRow.querySelectorAll('.chip').forEach((b) => {
          b.classList.toggle('active', (b as HTMLElement).dataset.form === this.currentLocalFormation);
        });
        this.btn2ndHalf.classList.toggle('hidden', isGuest);
        this.htWaitPill.classList.toggle('hidden', !isGuest);
        this.renderedModalKey = key;
      }
    } else if (snap.phase === 'FULLTIME') {
      // Fulltime modal content (render once on entry!)
      const isGuest = snap.netRole === 'guest';
      const key = `FT|${snap.homeScore}|${snap.awayScore}|${snap.shootout?.winner ?? ''}|${snap.homeClub.shortCode}|${snap.awayClub.shortCode}|${snap.netRole}`;
      if (key !== this.renderedModalKey) {
        let titleText = 'Full Time';
        if (snap.shootout?.winner) {
          titleText = snap.shootout.winner === 'home'
            ? `${snap.homeClub.name} Win on Penalties!`
            : `${snap.awayClub.name} Win on Penalties`;
        } else if (snap.homeScore > snap.awayScore) {
          titleText = `Victory · ${snap.homeClub.name}!`;
        } else if (snap.awayScore > snap.homeScore) {
          titleText = `${snap.awayClub.name} Win`;
        } else {
          titleText = 'Draw · Full Time';
        }
        this.ftTitle.textContent = titleText;
        this.ftScoreBox.innerHTML = `
          <div class="modal-club"><span class="sb-swatch" style="background:${homeColor}"></span>${snap.homeClub.shortCode}</div>
          <span>${snap.homeScore} - ${snap.awayScore}</span>
          <div class="modal-club">${snap.awayClub.shortCode}<span class="sb-swatch" style="background:${awayColor}"></span></div>
        `;
        this.ftStatsBox.innerHTML = this.renderStatsHtml(
          snap.homeStats,
          snap.awayStats,
          homeColor,
          awayColor,
        );
        const isTie = snap.homeScore === snap.awayScore && !snap.shootout?.winner;
        this.ftShootoutBtn.classList.toggle('hidden', !isTie || isGuest);
        this.btnRematch.classList.toggle('hidden', isGuest);
        this.ftWaitPill.classList.toggle('hidden', !isGuest);
        this.renderedModalKey = key;
      }
    } else if (this.renderedModalKey !== '') {
      this.renderedModalKey = '';
    }
  }
}
