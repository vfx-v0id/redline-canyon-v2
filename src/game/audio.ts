import {
  cleanTrackTitle,
  detectRcutFolderLabel,
  filesToRadioTracks,
  formatStandbyClock,
  getDjProfile,
  pickChatterSegment,
  probeAndPreloadRadioChatter,
  revokeRadioTrackUrls,
  scanPlatformRcutTracks,
  type DjStyle,
  type RadioPhase,
  type RadioStateSnapshot,
  type RadioTrack,
} from './radioBridge';

export class CanyonAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private active = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.45, this.ctx.currentTime, 0.04);
    }
    rcutRadio.setMasterMuted(muted);
  }

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.45;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Shared noise buffer for wind, sand, impacts, and nitro
    const len = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      data[i] = last * 2.2 + white * 0.25;
    }
    this.noiseBuffer = buffer;

    // Engine drone (twin detuned oscillators through low-pass filter)
    const engineGain = ctx.createGain();
    engineGain.gain.value = 0.0;
    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 260;
    engineFilter.Q.value = 3.2;

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.value = 62;
    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 124;

    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.55;

    osc1.connect(engineFilter);
    osc2.connect(osc2Gain);
    osc2Gain.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(master);

    osc1.start();
    osc2.start();

    this.engineOsc1 = osc1;
    this.engineOsc2 = osc2;
    this.engineFilter = engineFilter;
    this.engineGain = engineGain;

    // Continuous canyon wind/tire-on-sand bed
    const windSource = ctx.createBufferSource();
    windSource.buffer = buffer;
    windSource.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 0.8;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;

    windSource.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    windSource.start();

    this.windSource = windSource;
    this.windFilter = windFilter;
    this.windGain = windGain;
  }

  public setDrivingActive(active: boolean): void {
    this.active = active;
    if (!this.ctx || !this.engineGain || !this.windGain) return;
    const now = this.ctx.currentTime;
    if (!active) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.windGain.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  public updateEngine(
    speedRatio: number,
    isBoosting: boolean,
    isAirborne: boolean,
    stuntMode: 'none' | 'burnout' | 'rev' = 'none',
    revNormalized = 0,
    blizzardBlend = 0
  ): void {
    if (!this.ctx || !this.engineOsc1 || !this.engineOsc2 || !this.engineFilter || !this.engineGain || !this.windGain || !this.windFilter) {
      return;
    }
    if (!this.active || this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const clamped = Math.max(0, Math.min(1.5, speedRatio));
    let baseFreq = 52 + clamped * 92 + (isBoosting ? 28 : 0) + (isAirborne ? 18 : 0);
    let filterFreq = 240 + clamped * 520 + (isBoosting ? 460 : 0);
    let engineVol = 0.11 + Math.min(0.11, clamped * 0.08) + (isBoosting ? 0.05 : 0);
    let windFreq = 340 + clamped * 760 + (isBoosting ? 420 : 0);
    let windVol = isAirborne ? 0.09 + clamped * 0.08 : 0.04 + clamped * 0.12 + (isBoosting ? 0.08 : 0);

    if (stuntMode === 'rev') {
      baseFreq = Math.max(baseFreq, 108 + revNormalized * 72);
      filterFreq = Math.max(filterFreq, 640 + revNormalized * 580);
      engineVol = Math.max(engineVol, 0.21 + revNormalized * 0.08);
    } else if (stuntMode === 'burnout') {
      baseFreq = Math.max(baseFreq, 92 + revNormalized * 54);
      filterFreq = Math.max(filterFreq, 540 + revNormalized * 420);
      engineVol = Math.max(engineVol, 0.19 + revNormalized * 0.06);
      // Add subtle tire-scrub hiss layer via wind channel during burnout
      windFreq = Math.max(windFreq, 1180 + revNormalized * 420);
      windVol = Math.max(windVol, 0.14);
    }

    if (blizzardBlend > 0.01) {
      windFreq = windFreq + (840 + clamped * 410 - windFreq) * blizzardBlend;
      windVol = windVol + (0.12 + clamped * 0.16 - windVol) * blizzardBlend;
      this.windFilter.Q.setTargetAtTime(0.8 + (2.8 - 0.8) * blizzardBlend, now, 0.08);
    } else {
      this.windFilter.Q.setTargetAtTime(0.8, now, 0.08);
    }

    this.engineOsc1.frequency.setTargetAtTime(baseFreq, now, 0.04);
    this.engineOsc2.frequency.setTargetAtTime(baseFreq * 1.98, now, 0.04);
    this.engineFilter.frequency.setTargetAtTime(filterFreq, now, 0.05);
    this.engineGain.gain.setTargetAtTime(engineVol, now, 0.045);

    this.windFilter.frequency.setTargetAtTime(windFreq, now, 0.07);
    this.windGain.gain.setTargetAtTime(windVol, now, 0.07);
  }

  public playBackfire(intensity = 1): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(0.46, 0.20 + intensity * 0.16);

    // Sharp exhaust crack / flame pop
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(760 + Math.random() * 480, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + 0.12);
    filter.Q.value = 1.5;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vol, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    src.connect(filter);
    filter.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.15);

    // Punchy low combustion thump
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140 + Math.random() * 35, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.11);
    og.gain.setValueAtTime(vol * 0.85, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(og);
    og.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  public playPickup(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(840, now + 0.14);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  public playHeal(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.065;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.2, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.24);
    }
  }

  public playBoost(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(260, now);
    filter.frequency.exponentialRampToValueAtTime(1600, now + 0.22);
    filter.frequency.exponentialRampToValueAtTime(520, now + 0.55);
    filter.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.42, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.6);
  }

  public playJump(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.16);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public playLand(intensity = 1): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(0.48, 0.18 + intensity * 0.22);

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.18);
    og.gain.setValueAtTime(vol, now);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(og);
    og.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.24);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 380;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.8, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    src.connect(filter);
    filter.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.22);
  }

  public playNearMiss(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(280, now + 0.22);
    filter.Q.value = 2.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.26);
  }

  public playCrash(heavy = true): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(heavy ? 1100 : 650, now);
    filter.frequency.exponentialRampToValueAtTime(120, now + (heavy ? 0.4 : 0.16));
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(heavy ? 0.52 : 0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (heavy ? 0.42 : 0.18));
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.45);

    if (heavy) {
      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(98, now);
      osc.frequency.exponentialRampToValueAtTime(32, now + 0.34);
      og.gain.setValueAtTime(0.32, now);
      og.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
      osc.connect(og);
      og.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.38);
    }
  }

  public playScrape(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1900 + Math.random() * 700, now);
    filter.frequency.exponentialRampToValueAtTime(3200, now + 0.08);
    filter.Q.value = 2.8;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.12);
  }

  public playBikePassBy(intensity = 0.65, pan = 0): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const dur = 0.72;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    const startFreq = 185 + Math.random() * 28;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(startFreq * 0.66, now + dur);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(640, now);
    filter.frequency.exponentialRampToValueAtTime(240, now + dur);
    filter.Q.value = 1.6;

    const gain = this.ctx.createGain();
    const peak = Math.max(0.02, Math.min(0.11, intensity * 0.085));
    gain.gain.setValueAtTime(0.0005, now);
    gain.gain.linearRampToValueAtTime(peak, now + dur * 0.28);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + dur);

    osc.connect(filter);
    filter.connect(gain);

    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-0.9, Math.min(0.9, pan)), now);
      panner.pan.linearRampToValueAtTime(Math.max(-0.9, Math.min(0.9, pan * 0.4)), now + dur);
      gain.connect(panner);
      panner.connect(this.masterGain);
    } else {
      gain.connect(this.masterGain);
    }

    if (this.noiseBuffer) {
      const wind = this.ctx.createBufferSource();
      wind.buffer = this.noiseBuffer;
      const wFilter = this.ctx.createBiquadFilter();
      wFilter.type = 'bandpass';
      wFilter.frequency.setValueAtTime(920, now);
      wFilter.frequency.exponentialRampToValueAtTime(380, now + dur);
      wFilter.Q.value = 1.1;
      const wGain = this.ctx.createGain();
      wGain.gain.setValueAtTime(0.0005, now);
      wGain.gain.linearRampToValueAtTime(peak * 0.55, now + dur * 0.26);
      wGain.gain.exponentialRampToValueAtTime(0.0005, now + dur);
      wind.connect(wFilter);
      wFilter.connect(wGain);
      wGain.connect(this.masterGain);
      wind.start(now);
      wind.stop(now + dur + 0.03);
    }

    osc.start(now);
    osc.stop(now + dur + 0.03);
  }

  public playClick(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.045);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public playBridgeRattle(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(220 + Math.random() * 80, now);
    filter.frequency.linearRampToValueAtTime(140, now + 0.09);
    filter.Q.value = 4.2;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.11);
  }

  public playWaterSplash(intensity = 1): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(550 + intensity * 250, now);
    filter.frequency.exponentialRampToValueAtTime(180, now + 0.18);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(Math.min(0.24, 0.08 + intensity * 0.12), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.22);
  }

  public dispose(): void {
    try {
      this.engineOsc1?.stop();
      this.engineOsc2?.stop();
      this.windSource?.stop();
      void this.ctx?.close();
    } catch {
      // ignore close errors
    }
    this.ctx = null;
  }
}

const RCUT_PREFS_KEY = 'rc_rcut_prefs_v1';

interface StoredRcutPrefs {
  volume?: number;
  djStyle?: DjStyle;
}

function loadStoredRcutPrefs(): StoredRcutPrefs {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(RCUT_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredRcutPrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveStoredRcutPrefs(prefs: StoredRcutPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RCUT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

type RadioListener = (snapshot: RadioStateSnapshot) => void;

/**
 * GTA-style RC User Tracks (RCUT) Car Radio controller.
 *  - Case A (User MP3s loaded): continuous sequential 1 -> 2 -> 3 -> 1 loop with
 *    FM static + chatter segment (or full chatter) / AI DJ banter every 2–4 songs.
 *  - Case B (No user MP3s): FM static + chatter + AI DJ line, then 5–6 min silent
 *    standby while keeping Radio ON, looping automatically. Zero synth music filler.
 */
export class RcutRadioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private activeStaticSource: AudioBufferSourceNode | null = null;
  private activeStaticGain: GainNode | null = null;
  private activeCarrierOsc: OscillatorNode | null = null;
  private activeDjBedSource: AudioBufferSourceNode | null = null;
  private activeDjBedGain: GainNode | null = null;

  private trackAudio: HTMLAudioElement | null = null;
  private chatterAudio: HTMLAudioElement | null = null;
  private chatterDurationSec = 0;
  private chatterAvailable = false;
  private chatterProbed = false;

  private tracks: RadioTrack[] = [];
  private failedTrackIds = new Set<string>();
  private currentIndex = 0;
  private songsSinceBreak = 0;
  private nextBreakTarget = 3;
  private djLineCursor: Record<DjStyle, number> = {
    outlaw: 0,
    'hype-fm': 0,
    'chill-cruise': 0,
  };

  private enabled = false;
  private phase: RadioPhase = 'off';
  private statusLabel = 'Radio Off';
  private volume = 0.72;
  private djStyle: DjStyle = 'outlaw';
  private muted = false;
  private standbyRemainingSec = 0;
  private scanFolderLabel = 'Local MP3s (RCUT)';
  private lastError: string | null = null;
  private platformScanned = false;

  private runToken = 0;
  private staticTimer: number | null = null;
  private segmentTimer: number | null = null;
  private djFallbackTimer: number | null = null;
  private standbyTimer: number | null = null;
  private standbyTickTimer: number | null = null;

  private listeners = new Set<RadioListener>();

  constructor() {
    const prefs = loadStoredRcutPrefs();
    if (typeof prefs.volume === 'number' && Number.isFinite(prefs.volume)) {
      this.volume = Math.max(0, Math.min(1, prefs.volume));
    }
    if (
      prefs.djStyle === 'outlaw' ||
      prefs.djStyle === 'hype-fm' ||
      prefs.djStyle === 'chill-cruise'
    ) {
      this.djStyle = prefs.djStyle;
    }
    this.nextBreakTarget = this.rollNextBreakTarget();
    if (typeof window !== 'undefined') {
      this.scanFolderLabel = detectRcutFolderLabel();
    }
  }

  private rollNextBreakTarget(): number {
    return 2 + Math.floor(Math.random() * 3); // 2, 3, or 4 songs
  }

  private effectiveVolume(): number {
    return this.muted ? 0 : this.volume;
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
      // 2.2s pink/white hybrid FM radio hiss buffer
      const len = Math.floor(this.ctx.sampleRate * 2.2);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.14 * white) / 1.14;
        data[i] = Math.max(-1, Math.min(1, last * 1.4 + white * 0.52));
      }
      this.noiseBuffer = buf;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private ensureTrackAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.trackAudio) {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.addEventListener('ended', () => {
        if (!this.enabled || this.phase !== 'track') return;
        this.handleTrackEnded();
      });
      audio.addEventListener('error', () => {
        if (!this.enabled || this.phase !== 'track') return;
        this.handleTrackError();
      });
      this.trackAudio = audio;
    }
    return this.trackAudio;
  }

  private ensurePreload(): void {
    if (this.chatterProbed) return;
    this.chatterProbed = true;
    this.chatterAudio = probeAndPreloadRadioChatter(
      (audio, durationSec) => {
        this.chatterAudio = audio;
        this.chatterDurationSec = durationSec;
        this.chatterAvailable = true;
        this.emit();
      },
      () => {
        this.chatterAvailable = false;
        this.chatterDurationSec = 0;
        this.emit();
      }
    );
  }

  public initPlatformScan(): void {
    this.ensurePreload();
    if (this.platformScanned || typeof window === 'undefined') return;
    this.platformScanned = true;
    this.scanFolderLabel = detectRcutFolderLabel();
    void scanPlatformRcutTracks().then((found) => {
      if (found.length === 0) return;
      const existingIds = new Set(this.tracks.map((t) => t.id));
      const added = found.filter((t) => !existingIds.has(t.id));
      if (added.length === 0) return;
      this.tracks = [...this.tracks, ...added];
      this.emit();
    });
  }

  public getSnapshot(): RadioStateSnapshot {
    return {
      enabled: this.enabled,
      phase: this.phase,
      statusLabel: this.statusLabel,
      tracks: this.tracks,
      currentIndex: this.currentIndex,
      volume: this.volume,
      djStyle: this.djStyle,
      chatterAvailable: this.chatterAvailable,
      standbyRemainingSec: this.standbyRemainingSec,
      muted: this.muted,
      scanFolderLabel: this.scanFolderLabel,
      lastError: this.lastError,
    };
  }

  public subscribe(listener: RadioListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) {
      fn(snap);
    }
  }

  public setMasterMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.applyVolumeLive();
    this.emit();
  }

  public setVolume(next: number): void {
    const clamped = Math.max(0, Math.min(1, next));
    this.volume = clamped;
    saveStoredRcutPrefs({ volume: this.volume, djStyle: this.djStyle });
    this.applyVolumeLive();
    this.emit();
  }

  public setDjStyle(style: DjStyle): void {
    if (this.djStyle === style) return;
    this.djStyle = style;
    saveStoredRcutPrefs({ volume: this.volume, djStyle: this.djStyle });
    if (this.enabled && this.phase === 'dj') {
      this.statusLabel = getDjProfile(style).stationName;
    }
    this.emit();
  }

  private applyVolumeLive(): void {
    const vol = this.effectiveVolume();
    if (this.trackAudio) this.trackAudio.volume = vol;
    if (this.chatterAudio) this.chatterAudio.volume = vol * 0.92;
    if (this.activeStaticGain && this.ctx) {
      this.activeStaticGain.gain.setTargetAtTime(vol * 0.24, this.ctx.currentTime, 0.04);
    }
    if (this.activeDjBedGain && this.ctx) {
      this.activeDjBedGain.gain.setTargetAtTime(vol * 0.045, this.ctx.currentTime, 0.04);
    }
  }

  public toggle(): void {
    if (this.enabled) {
      this.turnOff();
    } else {
      this.turnOn();
    }
  }

  public turnOn(): void {
    this.ensureAudioContext();
    this.ensurePreload();
    this.initPlatformScan();
    this.stopAllAudioAndTimers();
    this.enabled = true;
    this.lastError = null;
    this.songsSinceBreak = 0;
    this.nextBreakTarget = this.rollNextBreakTarget();
    const token = ++this.runToken;

    if (this.tracks.length > 0) {
      // Case A: User MP3s loaded — FM tuning sweep then sequential 1 -> 2 -> 3 loop
      this.playFmStaticSweep(0.65, token, () => {
        if (!this.isTokenActive(token)) return;
        this.playTrackAtIndex(this.currentIndex, token);
      });
    } else {
      // Case B: No user MP3s — FM static + chatter + AI DJ, then 5–6 min silent standby
      this.startCaseBBroadcastCycle(token);
    }
  }

  public turnOff(): void {
    this.runToken++;
    this.enabled = false;
    this.stopAllAudioAndTimers();
    this.phase = 'off';
    this.statusLabel = 'Radio Off';
    this.standbyRemainingSec = 0;
    this.emit();
  }

  public next(): void {
    if (!this.enabled) {
      this.turnOn();
      return;
    }
    this.ensureAudioContext();
    const token = ++this.runToken;
    this.stopAllAudioAndTimers();

    if (this.tracks.length > 0) {
      this.currentIndex = (this.currentIndex + 1) % this.tracks.length;
      this.songsSinceBreak = 0;
      this.playFmStaticSweep(0.32, token, () => {
        if (!this.isTokenActive(token)) return;
        this.playTrackAtIndex(this.currentIndex, token);
      });
    } else {
      this.startCaseBBroadcastCycle(token);
    }
  }

  public prev(): void {
    if (!this.enabled) {
      this.turnOn();
      return;
    }
    this.ensureAudioContext();
    const token = ++this.runToken;
    this.stopAllAudioAndTimers();

    if (this.tracks.length > 0) {
      this.currentIndex = (this.currentIndex - 1 + this.tracks.length) % this.tracks.length;
      this.songsSinceBreak = 0;
      this.playFmStaticSweep(0.32, token, () => {
        if (!this.isTokenActive(token)) return;
        this.playTrackAtIndex(this.currentIndex, token);
      });
    } else {
      this.startCaseBBroadcastCycle(token);
    }
  }

  public loadPickerFiles(fileList: FileList | File[]): number {
    const picked = filesToRadioTracks(fileList);
    if (picked.length === 0) {
      this.lastError = 'No .mp3 files found';
      this.emit();
      return 0;
    }

    // Merge uniquely by name + size, preserving sequential pick order
    const existingIds = new Set(this.tracks.map((t) => t.id));
    const newlyAdded: RadioTrack[] = [];
    for (const track of picked) {
      if (existingIds.has(track.id)) {
        revokeRadioTrackUrls([track]);
        continue;
      }
      existingIds.add(track.id);
      newlyAdded.push(track);
    }

    if (newlyAdded.length === 0) {
      this.lastError = null;
      this.emit();
      return 0;
    }

    const wasEmpty = this.tracks.length === 0;
    this.tracks = [...this.tracks, ...newlyAdded];
    this.failedTrackIds.clear();
    this.lastError = null;

    if (this.enabled && (wasEmpty || this.phase === 'standby')) {
      // Switch cleanly from Case B standby straight into sequential Track 1 -> 2 -> 3 loop
      this.currentIndex = wasEmpty ? 0 : this.currentIndex % this.tracks.length;
      this.songsSinceBreak = 0;
      this.nextBreakTarget = this.rollNextBreakTarget();
      const token = ++this.runToken;
      this.stopAllAudioAndTimers();
      this.playFmStaticSweep(0.55, token, () => {
        if (!this.isTokenActive(token)) return;
        this.playTrackAtIndex(this.currentIndex, token);
      });
    } else {
      this.emit();
    }

    return newlyAdded.length;
  }

  public clearTracks(): void {
    const old = this.tracks;
    this.tracks = [];
    this.failedTrackIds.clear();
    this.currentIndex = 0;
    this.songsSinceBreak = 0;
    revokeRadioTrackUrls(old);
    if (this.enabled) {
      const token = ++this.runToken;
      this.stopAllAudioAndTimers();
      this.startCaseBBroadcastCycle(token);
    } else {
      this.emit();
    }
  }

  private isTokenActive(token: number): boolean {
    return this.enabled && this.runToken === token;
  }

  private clearTimers(): void {
    if (this.staticTimer !== null) {
      window.clearTimeout(this.staticTimer);
      this.staticTimer = null;
    }
    if (this.segmentTimer !== null) {
      window.clearTimeout(this.segmentTimer);
      this.segmentTimer = null;
    }
    if (this.djFallbackTimer !== null) {
      window.clearTimeout(this.djFallbackTimer);
      this.djFallbackTimer = null;
    }
    if (this.standbyTimer !== null) {
      window.clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
    if (this.standbyTickTimer !== null) {
      window.clearInterval(this.standbyTickTimer);
      this.standbyTickTimer = null;
    }
  }

  private stopWebAudioFx(): void {
    try {
      this.activeStaticSource?.stop();
    } catch {
      // ignore
    }
    try {
      this.activeCarrierOsc?.stop();
    } catch {
      // ignore
    }
    try {
      this.activeDjBedSource?.stop();
    } catch {
      // ignore
    }
    this.activeStaticSource = null;
    this.activeStaticGain = null;
    this.activeCarrierOsc = null;
    this.activeDjBedSource = null;
    this.activeDjBedGain = null;
  }

  private stopAllAudioAndTimers(): void {
    this.clearTimers();
    this.stopWebAudioFx();
    this.standbyRemainingSec = 0;
    if (this.trackAudio) {
      try {
        this.trackAudio.pause();
      } catch {
        // ignore
      }
    }
    if (this.chatterAudio) {
      try {
        this.chatterAudio.pause();
      } catch {
        // ignore
      }
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  private playFmStaticSweep(durationSec: number, token: number, onDone: () => void): void {
    if (!this.isTokenActive(token)) return;
    this.phase = 'tuning';
    this.statusLabel = 'FM Tuning Static...';
    this.emit();

    const ctx = this.ensureAudioContext();
    const vol = this.effectiveVolume();

    if (ctx && this.noiseBuffer && vol > 0.001) {
      try {
        const now = ctx.currentTime;
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        src.loop = true;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(620, now);
        bp.frequency.exponentialRampToValueAtTime(2400, now + durationSec * 0.48);
        bp.frequency.exponentialRampToValueAtTime(1150, now + durationSec);
        bp.Q.value = 3.2;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(vol * 0.26, now + 0.05);
        gain.gain.setValueAtTime(vol * 0.22, now + Math.max(0.08, durationSec - 0.12));
        gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

        src.connect(bp);
        bp.connect(gain);
        gain.connect(ctx.destination);
        src.start(now);
        src.stop(now + durationSec + 0.04);

        this.activeStaticSource = src;
        this.activeStaticGain = gain;

        // Subtle analog tuning whistle sweep
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1420, now);
        osc.frequency.exponentialRampToValueAtTime(680, now + durationSec * 0.72);
        const oscGain = ctx.createGain();
        oscGain.gain.setValueAtTime(0.001, now);
        oscGain.gain.linearRampToValueAtTime(vol * 0.025, now + 0.06);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + durationSec * 0.85);
        osc.connect(oscGain);
        oscGain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + durationSec + 0.04);
        this.activeCarrierOsc = osc;
      } catch {
        // Ignore audio scheduling errors
      }
    }

    this.staticTimer = window.setTimeout(() => {
      this.staticTimer = null;
      this.stopWebAudioFx();
      if (!this.isTokenActive(token)) return;
      onDone();
    }, Math.round(durationSec * 1000));
  }

  private startDjRadioBed(style: DjStyle): void {
    const ctx = this.ensureAudioContext();
    const vol = this.effectiveVolume();
    if (!ctx || !this.noiseBuffer || vol <= 0.001) return;
    try {
      const profile = getDjProfile(style);
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = profile.filterFreq;
      bp.Q.value = profile.filterQ;

      const gain = ctx.createGain();
      gain.gain.value = vol * 0.045;

      src.connect(bp);
      bp.connect(gain);
      gain.connect(ctx.destination);
      src.start();
      this.activeDjBedSource = src;
      this.activeDjBedGain = gain;
    } catch {
      // ignore
    }
  }

  private playTrackAtIndex(index: number, token: number): void {
    if (!this.isTokenActive(token) || this.tracks.length === 0) return;
    const safeIdx = ((index % this.tracks.length) + this.tracks.length) % this.tracks.length;
    this.currentIndex = safeIdx;
    const track = this.tracks[safeIdx];
    const audio = this.ensureTrackAudio();
    if (!audio) {
      this.handleTrackError();
      return;
    }

    this.phase = 'track';
    this.statusLabel = `Track ${safeIdx + 1}/${this.tracks.length} · ${track.name}`;
    this.lastError = null;
    this.emit();

    try {
      if (audio.src !== track.url) {
        audio.src = track.url;
      } else {
        audio.currentTime = 0;
      }
      audio.volume = this.effectiveVolume();
      void audio.play().catch(() => {
        if (!this.isTokenActive(token) || this.phase !== 'track') return;
        this.handleTrackError();
      });
    } catch {
      this.handleTrackError();
    }
  }

  private handleTrackEnded(): void {
    const token = this.runToken;
    if (!this.isTokenActive(token)) return;
    if (this.tracks.length === 0) {
      this.startCaseBBroadcastCycle(token);
      return;
    }

    this.songsSinceBreak += 1;
    this.currentIndex = (this.currentIndex + 1) % this.tracks.length;

    // Every 2–4 songs, insert FM static + chatter segment (or full chatter) / AI DJ banter
    if (this.songsSinceBreak >= this.nextBreakTarget) {
      this.songsSinceBreak = 0;
      this.nextBreakTarget = this.rollNextBreakTarget();
      this.playCaseARadioBreak(token);
    } else {
      this.playTrackAtIndex(this.currentIndex, token);
    }
  }

  private handleTrackError(): void {
    const token = this.runToken;
    if (!this.isTokenActive(token) || this.tracks.length === 0) return;
    const bad = this.tracks[this.currentIndex];
    if (bad) this.failedTrackIds.add(bad.id);
    if (this.failedTrackIds.size >= this.tracks.length) {
      this.lastError = 'Unable to play selected MP3 files';
      this.startCaseBBroadcastCycle(token);
      return;
    }
    this.currentIndex = (this.currentIndex + 1) % this.tracks.length;
    this.playTrackAtIndex(this.currentIndex, token);
  }

  private playCaseARadioBreak(token: number): void {
    this.playFmStaticSweep(0.65, token, () => {
      if (!this.isTokenActive(token)) return;
      const resumeNextTrack = () => {
        if (!this.isTokenActive(token)) return;
        this.playFmStaticSweep(0.35, token, () => {
          if (!this.isTokenActive(token)) return;
          this.playTrackAtIndex(this.currentIndex, token);
        });
      };

      if (this.chatterAvailable) {
        const roll = Math.random();
        if (roll < 0.2) {
          // Occasional full /audio/radio_chatter.mp3 talk-radio break
          this.playChatterSegment(true, token, resumeNextTrack);
        } else if (roll < 0.7) {
          // 20–35s random chatter segment
          this.playChatterSegment(false, token, resumeNextTrack);
        } else {
          // Short AI DJ banter line
          this.playDjLine(token, resumeNextTrack);
        }
      } else {
        this.playDjLine(token, resumeNextTrack);
      }
    });
  }

  private startCaseBBroadcastCycle(token: number): void {
    this.playFmStaticSweep(0.82, token, () => {
      if (!this.isTokenActive(token)) return;
      const afterBroadcast = () => {
        if (!this.isTokenActive(token)) return;
        this.enterStandbySilence(token);
      };

      if (this.chatterAvailable) {
        this.playChatterSegment(false, token, () => {
          if (!this.isTokenActive(token)) return;
          this.playDjLine(token, afterBroadcast);
        });
      } else {
        this.playDjLine(token, afterBroadcast);
      }
    });
  }

  private playChatterSegment(forceFull: boolean, token: number, onDone: () => void): void {
    if (!this.isTokenActive(token) || !this.chatterAudio || !this.chatterAvailable) {
      onDone();
      return;
    }

    const seg = forceFull
      ? { startSec: 0, lengthSec: this.chatterDurationSec, isFull: true }
      : pickChatterSegment(this.chatterDurationSec);

    this.phase = 'chatter';
    this.statusLabel = seg.isFull
      ? 'Talk Radio · Canyon Chatter'
      : 'FM Broadcast · Radio Chatter';
    this.emit();

    const audio = this.chatterAudio;
    let doneCalled = false;
    const finish = () => {
      if (doneCalled) return;
      doneCalled = true;
      audio.removeEventListener('ended', finish);
      audio.removeEventListener('error', finish);
      if (this.segmentTimer !== null) {
        window.clearTimeout(this.segmentTimer);
        this.segmentTimer = null;
      }
      try {
        audio.pause();
      } catch {
        // ignore
      }
      if (!this.isTokenActive(token)) return;
      onDone();
    };

    audio.addEventListener('ended', finish);
    audio.addEventListener('error', finish);

    try {
      audio.volume = this.effectiveVolume() * 0.92;
      if (Number.isFinite(seg.startSec) && seg.startSec >= 0) {
        audio.currentTime = seg.startSec;
      }
      void audio.play().catch(finish);
    } catch {
      finish();
      return;
    }

    if (!seg.isFull && seg.lengthSec > 0) {
      this.segmentTimer = window.setTimeout(finish, Math.round(seg.lengthSec * 1000));
    }
  }

  private pickNextDjLine(style: DjStyle): string {
    const profile = getDjProfile(style);
    const idx = this.djLineCursor[style] % profile.lines.length;
    this.djLineCursor[style] = (idx + 1) % profile.lines.length;
    return profile.lines[idx];
  }

  private pickSpeechVoice(style: DjStyle): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    try {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return null;
      const profile = getDjProfile(style);
      const enVoices = voices.filter((v) => /^en/i.test(v.lang));
      const pool = enVoices.length > 0 ? enVoices : voices;
      for (const hint of profile.voiceHints) {
        const match = pool.find((v) => v.name.toLowerCase().includes(hint));
        if (match) return match;
      }
      return pool[0];
    } catch {
      return null;
    }
  }

  private playDjLine(token: number, onDone: () => void): void {
    if (!this.isTokenActive(token)) return;
    const style = this.djStyle;
    const profile = getDjProfile(style);
    const line = this.pickNextDjLine(style);

    this.phase = 'dj';
    this.statusLabel = `${profile.stationName} · On Air`;
    this.emit();

    this.startDjRadioBed(style);

    let doneCalled = false;
    const finish = () => {
      if (doneCalled) return;
      doneCalled = true;
      if (this.djFallbackTimer !== null) {
        window.clearTimeout(this.djFallbackTimer);
        this.djFallbackTimer = null;
      }
      this.stopWebAudioFx();
      if (!this.isTokenActive(token)) return;
      onDone();
    };

    const synth =
      typeof window !== 'undefined' && 'speechSynthesis' in window
        ? window.speechSynthesis
        : null;

    if (!synth || this.muted || this.volume <= 0.01) {
      // Graceful fallback timer when Speech Synthesis is unavailable or muted
      this.djFallbackTimer = window.setTimeout(finish, 2600);
      return;
    }

    try {
      synth.cancel();
      const utter = new SpeechSynthesisUtterance(line);
      utter.rate = profile.rate;
      utter.pitch = profile.pitch;
      utter.volume = Math.max(0.05, Math.min(1, this.effectiveVolume()));
      const voice = this.pickSpeechVoice(style);
      if (voice) utter.voice = voice;
      utter.onend = finish;
      utter.onerror = finish;
      synth.speak(utter);
      // Safety ceiling so browsers that drop onend never stall the radio loop
      this.djFallbackTimer = window.setTimeout(finish, 12000);
    } catch {
      this.djFallbackTimer = window.setTimeout(finish, 2600);
    }
  }

  private enterStandbySilence(token: number): void {
    if (!this.isTokenActive(token)) return;
    // 5 to 6 minutes (300–360s) of radio silence while Radio stays ON
    const waitSec = 300 + Math.floor(Math.random() * 61);
    this.phase = 'standby';
    this.standbyRemainingSec = waitSec;
    this.statusLabel = `Standby · Next broadcast ${formatStandbyClock(waitSec)}`;
    this.emit();

    this.standbyTickTimer = window.setInterval(() => {
      if (!this.isTokenActive(token)) return;
      this.standbyRemainingSec = Math.max(0, this.standbyRemainingSec - 1);
      this.statusLabel = `Standby · Next broadcast ${formatStandbyClock(this.standbyRemainingSec)}`;
      this.emit();
    }, 1000);

    this.standbyTimer = window.setTimeout(() => {
      if (this.standbyTickTimer !== null) {
        window.clearInterval(this.standbyTickTimer);
        this.standbyTickTimer = null;
      }
      this.standbyTimer = null;
      if (!this.isTokenActive(token)) return;
      this.startCaseBBroadcastCycle(token);
    }, waitSec * 1000);
  }

  public getTrackTitleForDisplay(): string {
    return this.tracks[this.currentIndex]
      ? cleanTrackTitle(this.tracks[this.currentIndex].name)
      : '';
  }
}

export const rcutRadio = new RcutRadioEngine();

