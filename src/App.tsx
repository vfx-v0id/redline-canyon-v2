import { useCallback, useEffect, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { GameOverModal } from './components/GameOverModal';
import { HudOverlay } from './components/HudOverlay';
import { PauseModal } from './components/PauseModal';
import { TitleOverlay } from './components/TitleOverlay';
import { applyMutualExclusivity } from './game/cinema';
import { DEFAULT_CUSTOM_PAINT_HEX, normalizeHexColor } from './game/color';
import { CanyonGameEngine } from './game/engine';
import type { GpuInfo } from './game/gpu';
import { MultiplayerManager, type MultiplayerInfo } from './game/multiplayer';
import {
  buildGraphicsPresetPatch,
  detectBrowserPlatform,
  resolveRenderProfile,
  type DesktopEffectsSnapshot,
} from './game/platform';
import {
  CUSTOM_LIVERY_ID,
  PLAYER_LIVERIES,
  type GameMode,
  type GameSettings,
  type HudSnapshot,
  type MobileTier,
  type PlatformInfo,
  type RenderProfile,
  type RunSummary,
} from './game/types';
import { freeRoamGroundHeight } from './game/freeRoamWorld';
import { mountainPassGroundHeight } from './game/mountainPassWorld';
import { groundHeightAt } from './game/world';

const STORAGE_SETTINGS = 'redline_canyon_settings_v1';
const STORAGE_CUSTOM_COLOR = 'redline_canyon_custom_paint_v1';
const STORAGE_DESKTOP_BACKUP = 'redline_canyon_desktop_effects_backup_v1';

function loadSavedDesktopBackup(): DesktopEffectsSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_DESKTOP_BACKUP);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Partial<DesktopEffectsSnapshot>;
    return {
      betterReflections: Boolean(obj.betterReflections),
      foliage3d: Boolean(obj.foliage3d),
      hybridRtPipeline: Boolean(obj.hybridRtPipeline),
    };
  } catch {
    return null;
  }
}

function loadSavedCustomColor(): string {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_COLOR);
    if (raw) return normalizeHexColor(raw);
  } catch {
    // ignore storage errors
  }
  return DEFAULT_CUSTOM_PAINT_HEX;
}

const DEFAULT_SETTINGS: GameSettings = {
  cameraMode: 'chase',
  muted: false,
  sensitivity: 1.0,
  liveryId: PLAYER_LIVERIES[Math.floor(Math.random() * PLAYER_LIVERIES.length)].id,
  customColor: DEFAULT_CUSTOM_PAINT_HEX,
  modelTier: 'low',
  vehicleType: 'buggy',
  noCollision: false,
  unlimitedNitro: false,
  sandstorm: false,
  speedCap65: false,
  autoSteer: false,
  betterReflections: false,
  removeWaterPuddles: false,
  foliage3d: false,
  motionBlur: false,
  bloom: true,
  toneMappingEnabled: false,
  toneMappingMode: 'aces',
  useCinemaPreset: false,
  cinemaPreset: 'mad-max',
  timeOfDay: 'day',
  useDedicatedGpu: false,
  hybridRtPipeline: false,
  mobile60fps: false,
  mobileQualityOverride: 'auto',
  showFps: false,
};

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  distance: 0,
  bestDistance: 0,
  score: 0,
  bestScore: 0,
  speedKmh: 0,
  maxSpeedKmh: 0,
  nitro: 75,
  unlimitedNitro: false,
  isBoosting: false,
  isHandbraking: false,
  integrity: 3,
  maxIntegrity: 3,
  combo: 1,
  comboTimer: 0,
  overtakes: 0,
  airTime: 0,
  isAirborne: false,
  callout: null,
  elapsedTime: 0,
  cameraMode: 'chase',
  muted: false,
  webglError: null,
  gameMode: 'normal',
  autoSteer: false,
  playerWorldX: 0,
  playerWorldZ: 0,
  playerYaw: 0,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<CanyonGameEngine | null>(null);
  const multiplayerRef = useRef<MultiplayerManager | null>(null);
  const currentUsernameRef = useRef<string>('Player1');
  const fpsSpanRef = useRef<HTMLSpanElement | null>(null);

  const [settings, setSettings] = useState<GameSettings>(() => {
    const savedCustom = loadSavedCustomColor();
    const bootPlatform = detectBrowserPlatform();
    const mobileDefaults = bootPlatform.isMobile ? buildGraphicsPresetPatch('mobile-60fps') : {};
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS);
      if (raw) {
        const rawObj = JSON.parse(raw) as Partial<GameSettings>;
        const parsed: GameSettings = {
          ...DEFAULT_SETTINGS,
          ...mobileDefaults,
          customColor: savedCustom,
          ...rawObj,
        };
        if (typeof rawObj.mobile60fps !== 'boolean' && bootPlatform.isMobile) {
          Object.assign(parsed, buildGraphicsPresetPatch('mobile-60fps'));
        }
        parsed.customColor = normalizeHexColor(parsed.customColor, savedCustom);
        if (
          parsed.vehicleType !== 'buggy' &&
          parsed.vehicleType !== 'trophy-truck' &&
          parsed.vehicleType !== 'expedition-van' &&
          parsed.vehicleType !== 'desert-bike'
        ) {
          parsed.vehicleType = 'buggy';
        }
        if (parsed.useCinemaPreset && parsed.toneMappingEnabled) {
          parsed.toneMappingEnabled = false;
        }
        return parsed;
      }
    } catch {
      // ignore invalid saved settings
    }
    return { ...DEFAULT_SETTINGS, ...mobileDefaults, customColor: savedCustom };
  });

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [titleFade, setTitleFade] = useState(0);
  const [startFade, setStartFade] = useState(0);
  const [fadeActive, setFadeActive] = useState(false);
  const [multiplayerInfo, setMultiplayerInfo] = useState<MultiplayerInfo | null>(null);
  const [multiplayerStatus, setMultiplayerStatus] = useState<string | null>(null);
  const [multiplayerError, setMultiplayerError] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [gpuInfo, setGpuInfo] = useState<GpuInfo | null>(null);
  const [platformState, setPlatformState] = useState<{
    platform: PlatformInfo;
    autoTier: MobileTier;
    effectiveTier: MobileTier;
    profile: RenderProfile;
  }>(() => {
    const platform = detectBrowserPlatform();
    const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const height = typeof window !== 'undefined' ? window.innerHeight : 720;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const autoTier: MobileTier = platform.isMobile ? 'low' : 'high';
    return {
      platform,
      autoTier,
      effectiveTier: autoTier,
      profile: resolveRenderProfile({
        platform,
        mobileTier: autoTier,
        containerWidth: width,
        containerHeight: height,
        devicePixelRatio: dpr,
        isSoftwareGl: false,
        mobile60fps: platform.isMobile,
      }),
    };
  });
  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false
  );

  const startTransitioningRef = useRef(false);
  const transitionTimersRef = useRef<number[]>([]);
  const initialSettingsRef = useRef(settings);
  const desktopEffectsBackupRef = useRef<DesktopEffectsSnapshot | null>(loadSavedDesktopBackup());

  useEffect(() => {
    const updateOrientation = () => {
      const portrait = window.innerHeight > window.innerWidth;
      setIsPortrait(portrait);
      if (platformState.platform.isMobile && portrait) {
        engineRef.current?.pauseGame();
      }
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    screen.orientation?.addEventListener?.('change', updateOrientation);
    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
      screen.orientation?.removeEventListener?.('change', updateOrientation);
    };
  }, [platformState.platform.isMobile]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const engine = new CanyonGameEngine(container, initialSettingsRef.current, {
      onHudUpdate: (snapshot) => setHud(snapshot),
      onGameOver: (runSummary) => setSummary(runSummary),
      onTitleFade: (opacity) => setTitleFade(opacity),
      onFpsUpdate: (fps) => {
        if (fpsSpanRef.current) {
          fpsSpanRef.current.textContent = `${fps} FPS`;
        }
      },
      onGpuInfoUpdate: (info) => {
        setGpuInfo(info);
      },
      onPlatformUpdate: (info) => {
        setPlatformState(info);
      },
    });
    engineRef.current = engine;

    const mp = new MultiplayerManager({
      onRemotePlayerUpdate: (player) => {
        engineRef.current?.updateRemotePlayer(player);
      },
      onRemotePlayerLeave: (id) => {
        engineRef.current?.removeRemotePlayer(id);
      },
      onPlayerCountChange: (count) => {
        setMultiplayerInfo((prev) => (prev ? { ...prev, playerCount: count } : null));
      },
      onError: (msg) => {
        setMultiplayerError(msg);
        setIsConnecting(false);
        setMultiplayerStatus(null);
      },
    });

    mp.setLocalTransformGetter(() => {
      return (
        engineRef.current?.getLocalTransform(currentUsernameRef.current) ?? {
          id: 'local',
          username: currentUsernameRef.current,
          modelTier: 'low',
          vehicleType: 'buggy',
          liveryId: 'amber',
          x: 0,
          y: 0,
          z: 0,
          yaw: 0,
          pitch: 0,
          roll: 0,
          speed: 0,
          steerAngle: 0,
          bounce: 0,
          groundClearance: 0,
          isBoosting: false,
          isBraking: false,
        }
      );
    });

    multiplayerRef.current = mp;

    return () => {
      transitionTimersRef.current.forEach((id) => window.clearTimeout(id));
      transitionTimersRef.current = [];
      mp.leave();
      multiplayerRef.current = null;
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const updateSettings = useCallback((partial: Partial<GameSettings>) => {
    setSettings((prev) => {
      let preparedPartial = partial;
      if (partial.mobile60fps === true && !prev.mobile60fps) {
        const snapshot: DesktopEffectsSnapshot = {
          betterReflections: Boolean(prev.betterReflections),
          foliage3d: Boolean(prev.foliage3d),
          hybridRtPipeline: Boolean(prev.hybridRtPipeline),
        };
        desktopEffectsBackupRef.current = snapshot;
        try {
          localStorage.setItem(STORAGE_DESKTOP_BACKUP, JSON.stringify(snapshot));
        } catch {
          // ignore storage restrictions
        }
      } else if (partial.mobile60fps === false && prev.mobile60fps) {
        const backup = desktopEffectsBackupRef.current;
        preparedPartial = {
          ...partial,
          betterReflections:
            partial.betterReflections !== undefined
              ? partial.betterReflections
              : (backup?.betterReflections ?? true),
          foliage3d:
            partial.foliage3d !== undefined
              ? partial.foliage3d
              : (backup?.foliage3d ?? true),
          hybridRtPipeline:
            partial.hybridRtPipeline !== undefined
              ? partial.hybridRtPipeline
              : (backup?.hybridRtPipeline ?? Boolean(prev.hybridRtPipeline)),
        };
      }
      const exclusivePatch = applyMutualExclusivity(prev, preparedPartial);
      if (exclusivePatch.customColor !== undefined) {
        exclusivePatch.customColor = normalizeHexColor(exclusivePatch.customColor, prev.customColor);
      }
      const next = { ...prev, ...exclusivePatch };
      if (!next.mobile60fps) {
        const snapshot: DesktopEffectsSnapshot = {
          betterReflections: Boolean(next.betterReflections),
          foliage3d: Boolean(next.foliage3d),
          hybridRtPipeline: Boolean(next.hybridRtPipeline),
        };
        desktopEffectsBackupRef.current = snapshot;
        try {
          localStorage.setItem(STORAGE_DESKTOP_BACKUP, JSON.stringify(snapshot));
        } catch {
          // ignore storage restrictions
        }
      }
      try {
        localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(next));
        if (exclusivePatch.customColor !== undefined) {
          localStorage.setItem(STORAGE_CUSTOM_COLOR, next.customColor);
        }
      } catch {
        // ignore storage restrictions
      }
      engineRef.current?.updateSettings(exclusivePatch);
      return next;
    });
  }, []);

  const handleStart = useCallback(() => {
    setSummary(null);
    engineRef.current?.startGame(undefined, hud.gameMode);
  }, [hud.gameMode]);

  const handleStartFromTitle = useCallback(
    (mode: GameMode) => {
      if (startTransitioningRef.current) return;
      startTransitioningRef.current = true;

      const modeSettings: Partial<GameSettings> =
        mode === 'no-collision'
          ? { noCollision: true, unlimitedNitro: false, sandstorm: false }
          : mode === 'rush-hour'
            ? { noCollision: true, unlimitedNitro: true, sandstorm: false }
            : mode === 'weather-hazard'
              ? { noCollision: true, unlimitedNitro: false, sandstorm: true }
              : { noCollision: false, unlimitedNitro: false, sandstorm: false };
      updateSettings(modeSettings);

      setFadeActive(true);
      setStartFade(1);

      const swapTimer = window.setTimeout(() => {
        setSummary(null);
        setTitleFade(0);
        engineRef.current?.startGame(undefined, mode);

        const revealTimer = window.setTimeout(() => {
          setStartFade(0);
          const doneTimer = window.setTimeout(() => {
            setFadeActive(false);
            startTransitioningRef.current = false;
          }, 580);
          transitionTimersRef.current.push(doneTimer);
        }, 110);
        transitionTimersRef.current.push(revealTimer);
      }, 460);
      transitionTimersRef.current.push(swapTimer);
    },
    [updateSettings]
  );

  const handlePause = useCallback(() => {
    engineRef.current?.pauseGame();
  }, []);

  const handleResume = useCallback(() => {
    engineRef.current?.resumeGame();
  }, []);

  const handleQuitToTitle = useCallback(() => {
    setSummary(null);
    multiplayerRef.current?.leave();
    setMultiplayerInfo(null);
    setMultiplayerStatus(null);
    setMultiplayerError(null);
    setIsConnecting(false);
    engineRef.current?.quitToTitle();
  }, []);

  const handleCreateRoom = useCallback(
    (username: string, mode: 'endless' | 'free-roam' | 'mountain-pass' = 'endless') => {
      currentUsernameRef.current = username;
      setIsConnecting(true);
      setMultiplayerStatus('Initializing room on PeerJS cloud...');
      setMultiplayerError(null);

      multiplayerRef.current
        ?.createRoom(username, mode)
        .then((roomCode) => {
          setMultiplayerInfo({
            isHost: true,
            roomCode,
            playerCount: 1,
            gameMode: mode,
          });
          setIsConnecting(false);
          setMultiplayerStatus(null);

          // Spawn host into game world
          setSummary(null);
          setTitleFade(0);
          const targetMode: GameMode =
            mode === 'free-roam'
              ? 'free-roam'
              : mode === 'mountain-pass'
                ? 'mountain-pass'
                : 'normal';
          engineRef.current?.startGame(undefined, targetMode);
        })
        .catch((err: any) => {
          setIsConnecting(false);
          setMultiplayerStatus(null);
          setMultiplayerError(err.message || 'Failed to create room. Please try again.');
        });
    },
    []
  );

  const handleJoinRoom = useCallback(
    (username: string, code: string) => {
      currentUsernameRef.current = username;
      setIsConnecting(true);
      setMultiplayerStatus(`Connecting to room ${code}...`);
      setMultiplayerError(null);

      multiplayerRef.current
        ?.joinRoom(
          username,
          code,
          settings.modelTier,
          settings.liveryId,
          settings.liveryId === CUSTOM_LIVERY_ID ? settings.customColor : undefined,
          settings.vehicleType
        )
        .then((result) => {
          const hostData = result.hostData;
          const isFreeRoam = result.gameMode === 'free-roam';
          const isMountainPass = result.gameMode === 'mountain-pass';
          const targetMode: GameMode = isFreeRoam
            ? 'free-roam'
            : isMountainPass
              ? 'mountain-pass'
              : 'normal';
          setMultiplayerInfo({
            isHost: false,
            roomCode: code,
            playerCount: 2 + result.otherPlayers.length,
            gameMode: result.gameMode,
          });
          setIsConnecting(false);
          setMultiplayerStatus(null);

          // Spawn joining player right next to the host with safe offset
          const offsetSide = (Math.random() > 0.5 ? 1 : -1) * 3.8;
          const spawnX = hostData.x + offsetSide;
          const spawnZ = hostData.z - 3.2;
          const groundY = isFreeRoam
            ? freeRoamGroundHeight(spawnX, spawnZ)
            : isMountainPass
              ? mountainPassGroundHeight(spawnX, spawnZ)
              : groundHeightAt(spawnX, spawnZ);
          const spawnY = Math.max(hostData.y, groundY);

          setSummary(null);
          setTitleFade(0);
          engineRef.current?.startGame(
            {
              x: spawnX,
              y: spawnY,
              z: spawnZ,
              speed: hostData.speed,
              distance: Math.abs(spawnZ),
            },
            targetMode
          );
        })
        .catch((err: any) => {
          setIsConnecting(false);
          setMultiplayerStatus(null);
          setMultiplayerError(err.message || 'Connection failed. Room not found or host unreachable.');
        });
    },
    [settings.modelTier, settings.vehicleType, settings.liveryId, settings.customColor]
  );

  const handleCycleCamera = useCallback(() => {
    const mode = engineRef.current?.cycleCamera();
    if (mode) {
      setSettings((prev) => {
        const next = { ...prev, cameraMode: mode };
        try {
          localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    }
  }, []);

  const handleToggleMute = useCallback(() => {
    updateSettings({ muted: !settings.muted });
  }, [settings.muted, updateSettings]);

  const handleToggleAutoSteer = useCallback(() => {
    updateSettings({ autoSteer: !settings.autoSteer });
  }, [settings.autoSteer, updateSettings]);

  const handleTouchControl = useCallback(
    (steer: number, boost: boolean, accelerate = false, brake = false) => {
      engineRef.current?.setTouchControls(steer, boost, accelerate, brake);
    },
    []
  );

  return (
    <main className="relative h-[100dvh] w-screen overflow-hidden bg-[#c98c57]">
      {/* Dedicated isolated WebGL canvas container */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full" />

      {/* Graceful fallback if WebGL fails */}
      {hud.webglError && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#23160d] p-6 text-center">
          <div className="max-w-sm rounded-2xl border border-amber-200/20 bg-black/50 p-6">
            <h1 className="font-display text-2xl font-bold text-amber-50">Redline Canyon</h1>
            <p className="mt-2 text-sm text-amber-100/80">{hud.webglError}</p>
          </div>
        </div>
      )}

      {!hud.webglError && hud.phase === 'title' && (
        <TitleOverlay
          bestDistance={hud.bestDistance}
          bestScore={hud.bestScore}
          liveryId={settings.liveryId}
          customColor={settings.customColor}
          modelTier={settings.modelTier}
          vehicleType={settings.vehicleType}
          muted={settings.muted}
          settings={settings}
          platform={platformState.platform}
          gpuInfo={gpuInfo}
          mobileAutoTier={platformState.autoTier}
          onStartMode={(mode) => {
            engineRef.current?.setShowroomMode(false);
            handleStartFromTitle(mode);
          }}
          onSelectLivery={(liveryId) => updateSettings({ liveryId })}
          onSelectCustomColor={(customColor) =>
            updateSettings({ liveryId: CUSTOM_LIVERY_ID, customColor })
          }
          onSelectModelTier={(modelTier) => updateSettings({ modelTier })}
          onSelectVehicle={(vehicleType, modelTier) => updateSettings({ vehicleType, modelTier })}
          onSetShowroomMode={(active) => engineRef.current?.setShowroomMode(active)}
          onSetShowroomAutoSpin={(active) => engineRef.current?.setShowroomAutoSpin(active)}
          onResetShowroomCamera={() => engineRef.current?.resetShowroomCamera()}
          onToggleMute={handleToggleMute}
          onUpdateSettings={updateSettings}
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          multiplayerStatus={multiplayerStatus}
          multiplayerError={multiplayerError}
          isConnecting={isConnecting}
        />
      )}

      {!hud.webglError && (hud.phase === 'playing' || hud.phase === 'paused') && (
        <HudOverlay
          hud={hud}
          isMobile={platformState.platform.isMobile}
          multiplayerInfo={multiplayerInfo}
          otherPlayers={multiplayerRef.current?.getKnownPlayers() ?? []}
          onPause={handlePause}
          onToggleMute={handleToggleMute}
          onCycleCamera={handleCycleCamera}
          onToggleAutoSteer={handleToggleAutoSteer}
          onTouchControl={handleTouchControl}
        />
      )}

      {!hud.webglError && hud.phase === 'paused' && (
        <PauseModal
          distance={hud.distance}
          score={hud.score}
          overtakes={hud.overtakes}
          settings={settings}
          platform={platformState.platform}
          gpuInfo={gpuInfo}
          mobileAutoTier={platformState.autoTier}
          gameMode={hud.gameMode}
          onResume={handleResume}
          onRestart={handleStart}
          onQuitToTitle={handleQuitToTitle}
          onUpdateSettings={updateSettings}
        />
      )}

      {!hud.webglError && hud.phase === 'gameover' && summary && (
        <GameOverModal
          summary={summary}
          onRestart={handleStart}
          onQuitToTitle={handleQuitToTitle}
        />
      )}

      {!hud.webglError && settings.showFps && (
        <div
          data-testid="fps-counter"
          aria-label="Frames per second, platform, and GPU info"
          className={`pointer-events-none fixed z-[60] max-w-[300px] rounded-lg border px-2.5 py-1.5 text-right shadow-[0_4px_14px_rgba(0,0,0,0.45)] ${
            hud.phase === 'title'
              ? 'top-[76px] right-6 sm:top-[92px] sm:right-10'
              : hud.phase === 'gameover'
                ? 'top-4 right-4 sm:top-5 sm:right-5'
                : 'top-[68px] right-4 sm:top-[72px] sm:right-5'
          }`}
          style={{
            backgroundColor: 'rgba(18, 12, 8, 0.82)',
            borderColor: 'rgba(255, 224, 184, 0.22)',
          }}
        >
          <div className="flex items-center justify-end gap-2 font-display text-xs font-bold tracking-wide text-amber-200 tabular-nums">
            <span ref={fpsSpanRef}>-- FPS</span>
            {platformState.profile.mobile60fps ? (
              <span
                data-testid="fps-mobile-tier"
                className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-wider text-emerald-300"
              >
                60 FPS Mobile
              </span>
            ) : platformState.platform.isMobile ? (
              <span
                data-testid="fps-mobile-tier"
                className="rounded bg-amber-500/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-wider text-amber-300/95"
              >
                {platformState.effectiveTier === 'low' ? 'Low-End 720p' : 'High-End 1080p'}
              </span>
            ) : (
              gpuInfo && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-wider text-amber-300/90">
                  {gpuInfo.powerPreference === 'high-performance' ? 'dGPU' : 'iGPU'}
                </span>
              )
            )}
          </div>
          <div
            data-testid="fps-platform-label"
            className="mt-0.5 font-sans text-[10px] font-semibold leading-tight text-amber-200/85"
          >
            {platformState.platform.label}
            {platformState.platform.isMobile
              ? ` · ${platformState.profile.width}×${platformState.profile.height}`
              : ''}
          </div>
          {gpuInfo && (
            <div
              data-testid="fps-gpu-name"
              title={gpuInfo.rendererName}
              className="mt-0.5 truncate font-sans text-[10px] font-medium leading-tight text-amber-100/75"
            >
              {gpuInfo.rendererName}
              {gpuInfo.isFallback ? ' (Fallback)' : ''}
            </div>
          )}
        </div>
      )}

      {/* Mobile Landscape Enforcement Overlay */}
      {platformState.platform.isMobile && isPortrait && (
        <div
          data-testid="rotate-landscape-overlay"
          role="alert"
          aria-live="assertive"
          className="fixed inset-0 z-[70] flex flex-col items-center justify-center bg-[#120c08]/95 p-6 text-center backdrop-blur-md"
        >
          <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-amber-400/35 bg-amber-500/15 shadow-[0_0_32px_rgba(245,158,11,0.22)]">
            <Smartphone className="h-10 w-10 rotate-90 text-amber-300 animate-pulse" />
          </div>
          <h2 className="mt-5 font-display text-2xl font-bold tracking-wide text-amber-50">
            Please Rotate Your Device to Landscape
          </h2>
          <p className="mt-2 max-w-xs text-sm text-amber-100/75">
            Turn your phone sideways to unlock horizontal controls and widescreen racing.
          </p>
        </div>
      )}

      {/* Smooth black cinema curtain for title cutscene loop & Start Race fade transition */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-50 bg-black"
        style={{
          opacity: Math.max(startFade, hud.phase === 'title' ? titleFade : 0),
          transition: fadeActive
            ? startFade > 0
              ? 'opacity 440ms ease-in'
              : 'opacity 560ms ease-out'
            : 'opacity 120ms linear',
        }}
      />
    </main>
  );
}
