import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Minus,
  ArrowLeftRight,
  Undo2,
  Settings2,
  ListOrdered,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  Eye,
  EyeOff,
  Play,
  Pause,
  RotateCcw,
  Timer,
  ShieldCheck,
} from 'lucide-react';
import { CaromBall } from './components/CaromBall';
import { ClubEmblem } from './components/ClubEmblem';
import { InningStrip } from './components/InningStrip';
import { MatchSetupModal } from './components/MatchSetupModal';
import { InningHistoryModal } from './components/InningHistoryModal';
import { WinnerModal } from './components/WinnerModal';
import { ResetConfirmModal } from './components/ResetConfirmModal';
import { AdminPanel } from './components/AdminPanel';
import {
  computePlayerStats,
  createFreshMatchState,
  createShowcaseState,
  endTurn,
  getSavedTableId,
  loadMatchState,
  normalizeTableId,
  resetMatchWithDefaultNames,
  saveActiveTableId,
  saveMatchState,
  scorePoint,
  subtractActivePoint,
  undoLastAction,
  undoOneTurn,
} from './utils/billiardsEngine';
import {
  playClockWarningSound,
  playScoreSound,
  playTurnSound,
  playWinSound,
} from './utils/soundFx';
import { subscribeToTableConfig } from './utils/tableSync';
import { FirestoreTableDoc, MatchConfig, MatchState } from './types/scoreboard';

function getInitialRoute(): { mode: 'scoreboard' | 'admin'; tableId: string } {
  if (typeof window === 'undefined') {
    return { mode: 'scoreboard', tableId: 'MASA-1' };
  }
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') === 'admin' ? 'admin' : 'scoreboard';
  const paramTable = params.get('masa') || params.get('table');
  const tableId = paramTable ? normalizeTableId(paramTable) : getSavedTableId();
  saveActiveTableId(tableId);
  return { mode, tableId };
}

export default function App() {
  const initialRoute = useMemo(() => getInitialRoute(), []);
  const [viewMode, setViewMode] = useState<'scoreboard' | 'admin'>(initialRoute.mode);
  const [state, setState] = useState<MatchState>(() =>
    loadMatchState(initialRoute.tableId)
  );
  const [showSetup, setShowSetup] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [remoteToast, setRemoteToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const controlsBarRef = useRef<HTMLElement | null>(null);

  // Shot clock state
  const [clockSeconds, setClockSeconds] = useState<number>(
    state.config.shotClockSeconds
  );
  const [clockRunning, setClockRunning] = useState<boolean>(false);

  const showToast = useCallback((message: string) => {
    setRemoteToast(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setRemoteToast(null);
    }, 2800);
  }, []);

  useEffect(() => {
    saveMatchState(state);
  }, [state]);

  // Browser back/forward navigation support
  useEffect(() => {
    const onPopState = () => {
      const next = getInitialRoute();
      setViewMode(next.mode);
      setState((prev) =>
        prev.tableId === next.tableId ? prev : loadMatchState(next.tableId)
      );
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const configUpdatedAtRef = useRef<number | undefined>(state.configUpdatedAt);
  const lastResetNonceRef = useRef<number | undefined>(state.lastResetNonce);
  useEffect(() => {
    configUpdatedAtRef.current = state.configUpdatedAt;
    lastResetNonceRef.current = state.lastResetNonce;
  }, [state.configUpdatedAt, state.lastResetNonce]);

  // Real-time Firebase Firestore subscription for TV Stick APK & web remote updates
  useEffect(() => {
    if (viewMode !== 'scoreboard') return;

    const unsubscribe = subscribeToTableConfig(
      state.tableId,
      (docData: FirestoreTableDoc) => {
        const {
          tableId: _tid,
          ownerUid: _owner,
          updatedBy: _upd,
          resetNonce,
          createdAtMs: _created,
          updatedAtMs,
          ...remoteConfig
        } = docData;

        const prevResetNonce = lastResetNonceRef.current ?? 0;
        if (resetNonce > prevResetNonce) {
          lastResetNonceRef.current = resetNonce;
          configUpdatedAtRef.current = updatedAtMs;
          setState((prev) => ({
            ...createFreshMatchState(
              remoteConfig,
              state.tableId,
              prev.soundEnabled,
              prev.controlsHidden,
              updatedAtMs
            ),
            lastResetNonce: resetNonce,
          }));
          setClockSeconds(remoteConfig.shotClockSeconds);
          setClockRunning(false);
          showToast('Masa uzaktan sıfırlandı (0-0)');
          return;
        }

        const localTs = configUpdatedAtRef.current ?? 0;
        if (updatedAtMs > localTs) {
          const isInitialLoad = localTs === 0;
          configUpdatedAtRef.current = updatedAtMs;
          lastResetNonceRef.current = resetNonce;
          setState((prev) => ({
            ...prev,
            config: remoteConfig,
            configUpdatedAt: updatedAtMs,
            lastResetNonce: resetNonce,
            winner: remoteConfig.targetScore === null ? null : prev.winner,
          }));
          setClockSeconds(remoteConfig.shotClockSeconds);
          if (!isInitialLoad) {
            showToast('İsim ve ayarlar uzaktan güncellendi');
          }
        }
      },
      (err) => {
        console.error('Firestore masa eşitleme hatası:', err);
      }
    );

    return () => unsubscribe();
  }, [state.tableId, viewMode, showToast]);

  // Sync fullscreen change events
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Shot clock countdown timer
  useEffect(() => {
    if (!state.config.shotClockEnabled || !clockRunning || state.winner) return;
    const timer = window.setInterval(() => {
      setClockSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state.config.shotClockEnabled, clockRunning, state.winner]);

  // Shot clock warning & expiration side effects (cleanly outside state updater)
  useEffect(() => {
    if (!state.config.shotClockEnabled || !clockRunning) return;
    if (clockSeconds <= 0) {
      setClockRunning(false);
      playClockWarningSound(state.soundEnabled);
    } else if (clockSeconds === 10 || clockSeconds <= 5) {
      playClockWarningSound(state.soundEnabled);
    }
  }, [
    clockSeconds,
    clockRunning,
    state.config.shotClockEnabled,
    state.soundEnabled,
  ]);

  const p1Stats = useMemo(() => computePlayerStats(state, 1), [state]);
  const p2Stats = useMemo(() => computePlayerStats(state, 2), [state]);

  const navigateTo = useCallback((mode: 'scoreboard' | 'admin', tableId: string) => {
    const safeId = normalizeTableId(tableId);
    saveActiveTableId(safeId);
    const params = new URLSearchParams();
    params.set('masa', safeId);
    if (mode === 'admin') {
      params.set('mode', 'admin');
    }
    const nextUrl = `${window.location.pathname}?${params.toString()}`;
    window.history.pushState({}, '', nextUrl);
    setViewMode(mode);
    setState((prev) => (prev.tableId === safeId ? prev : loadMatchState(safeId)));
  }, []);

  const resetShotClock = useCallback(
    (autoStart = false) => {
      setClockSeconds(state.config.shotClockSeconds);
      setClockRunning(autoStart && state.config.shotClockEnabled);
    },
    [state.config.shotClockSeconds, state.config.shotClockEnabled]
  );

  // + (Plus / VolumeUp): Atış sırası olan top için Sayı +1
  const handleScore = useCallback(() => {
    setState((prev) => {
      const next = scorePoint(prev);
      if (next !== prev) {
        if (next.winner) {
          playWinSound(prev.soundEnabled);
        } else {
          playScoreSound(prev.soundEnabled);
        }
      }
      return next;
    });
    resetShotClock(clockRunning);
  }, [clockRunning, resetShotClock]);

  // - (Minus / VolumeDown): Atış sırası olan top için Sayı -1
  const handleSubtract = useCallback(() => {
    setState((prev) => subtractActivePoint(prev));
  }, []);

  // OK (Enter): Istaka değiştirme (Sıra Geç)
  const handleEndTurn = useCallback(() => {
    setState((prev) => {
      const next = endTurn(prev);
      if (next !== prev) {
        if (next.winner) {
          playWinSound(prev.soundEnabled);
        } else {
          playTurnSound(prev.soundEnabled);
        }
      }
      return next;
    });
    resetShotClock(clockRunning);
  }, [clockRunning, resetShotClock]);

  // ▼ (ArrowDown): Bir el geri al
  const handleUndoOneTurn = useCallback(() => {
    setState((prev) => undoOneTurn(prev));
    resetShotClock(false);
  }, [resetShotClock]);

  // ▲ (ArrowUp): Atış sayacı Göster/Gizle
  const handleToggleShotClockVisibility = useCallback(() => {
    setState((prev) => {
      const nextEnabled = !prev.config.shotClockEnabled;
      return {
        ...prev,
        config: {
          ...prev.config,
          shotClockEnabled: nextEnabled,
        },
      };
    });
    setClockSeconds(state.config.shotClockSeconds);
    if (state.config.shotClockEnabled) {
      setClockRunning(false);
    }
  }, [state.config.shotClockEnabled, state.config.shotClockSeconds]);

  // B: Atış sayacı Başlat/Durdur
  const handleToggleShotClockRunning = useCallback(() => {
    if (!state.config.shotClockEnabled) {
      setState((prev) => ({
        ...prev,
        config: { ...prev.config, shotClockEnabled: true },
      }));
      if (clockSeconds <= 0) {
        setClockSeconds(state.config.shotClockSeconds);
      }
      setClockRunning(true);
    } else {
      if (!clockRunning && clockSeconds <= 0) {
        setClockSeconds(state.config.shotClockSeconds);
      }
      setClockRunning((running) => !running);
    }
  }, [state.config.shotClockEnabled, state.config.shotClockSeconds, clockSeconds, clockRunning]);

  // 1: Time out hakkı ver (+shotClockSeconds)
  const handleUseTimeout = useCallback(() => {
    const used =
      state.activePlayer === 1
        ? state.player1TimeoutsUsed
        : state.player2TimeoutsUsed;
    if (used >= 2) {
      showToast('Kalan mola hakkı yok');
      return;
    }

    setState((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        shotClockEnabled: true,
      },
      player1TimeoutsUsed:
        prev.activePlayer === 1
          ? prev.player1TimeoutsUsed + 1
          : prev.player1TimeoutsUsed,
      player2TimeoutsUsed:
        prev.activePlayer === 2
          ? prev.player2TimeoutsUsed + 1
          : prev.player2TimeoutsUsed,
    }));
    setClockSeconds((prev) => prev + state.config.shotClockSeconds);
    showToast(`Time out hakkı verildi (+${state.config.shotClockSeconds} sn)`);
  }, [
    state.activePlayer,
    state.config.shotClockSeconds,
    state.player1TimeoutsUsed,
    state.player2TimeoutsUsed,
    showToast,
  ]);

  // 2: Time out hakkı geri al
  const handleRevertTimeout = useCallback(() => {
    const used =
      state.activePlayer === 1
        ? state.player1TimeoutsUsed
        : state.player2TimeoutsUsed;
    if (used <= 0) {
      showToast('Geri alınacak mola yok');
      return;
    }

    setState((prev) => ({
      ...prev,
      player1TimeoutsUsed:
        prev.activePlayer === 1
          ? Math.max(0, prev.player1TimeoutsUsed - 1)
          : prev.player1TimeoutsUsed,
      player2TimeoutsUsed:
        prev.activePlayer === 2
          ? Math.max(0, prev.player2TimeoutsUsed - 1)
          : prev.player2TimeoutsUsed,
    }));
    setClockSeconds((prev) =>
      Math.max(1, prev - state.config.shotClockSeconds)
    );
    showToast('Time out hakkı geri alındı');
  }, [
    state.activePlayer,
    state.config.shotClockSeconds,
    state.player1TimeoutsUsed,
    state.player2TimeoutsUsed,
    showToast,
  ]);

  const handleUndo = useCallback(() => {
    setState((prev) => undoLastAction(prev));
  }, []);

  const handleConfirmReset = useCallback(() => {
    setState((prev) => resetMatchWithDefaultNames(prev));
    setClockSeconds(state.config.shotClockSeconds);
    setClockRunning(false);
    setShowResetConfirm(false);
    showToast('Maç sıfırlandı (OYUNCU 1 / OYUNCU 2)');
  }, [state.config.shotClockSeconds, showToast]);

  // TV Stick Remote & Keyboard shortcuts matching BUTON FONKSİYONLARI
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (viewMode !== 'scoreboard') return;

      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) {
        return;
      }

      const legacyKeyCode = (e as unknown as { keyCode?: number }).keyCode;

      const isBackKey =
        e.key === 'Escape' ||
        e.key === 'Backspace' ||
        e.key === 'BrowserBack' ||
        e.key === 'GoBack' ||
        legacyKeyCode === 4;

      if (isBackKey) {
        e.preventDefault();
        if (showResetConfirm) {
          setShowResetConfirm(false);
        } else if (showSetup) {
          setShowSetup(false);
        } else if (showHistory) {
          setShowHistory(false);
        } else if (
          controlsBarRef.current &&
          document.activeElement &&
          controlsBarRef.current.contains(document.activeElement)
        ) {
          (document.activeElement as HTMLElement).blur();
        } else {
          setShowResetConfirm(true);
        }
        return;
      }

      // Home or Menu/Settings -> Maç ayarları (toggle MatchSetupModal)
      if (
        e.key === 'Home' ||
        e.key === 'ContextMenu' ||
        legacyKeyCode === 82
      ) {
        e.preventDefault();
        setShowHistory(false);
        setShowResetConfirm(false);
        setShowSetup((open) => !open);
        return;
      }

      // When any modal is open, let modal buttons handle arrows / Enter
      if (showSetup || showHistory || showResetConfirm) {
        return;
      }

      // + / V+ : Atış sırası olan top için Sayı +1
      const isPlus =
        e.key === '+' ||
        e.key === '=' ||
        e.key === 'AudioVolumeUp' ||
        e.key === 'VolumeUp' ||
        e.key === 'PageUp' ||
        e.code === 'NumpadAdd' ||
        legacyKeyCode === 24 ||
        legacyKeyCode === 175;
      if (isPlus) {
        e.preventDefault();
        handleScore();
        return;
      }

      // - / V- : Atış sırası olan top için Sayı -1
      const isMinus =
        e.key === '-' ||
        e.key === '_' ||
        e.key === 'AudioVolumeDown' ||
        e.key === 'VolumeDown' ||
        e.key === 'PageDown' ||
        e.code === 'NumpadSubtract' ||
        legacyKeyCode === 25 ||
        legacyKeyCode === 174;
      if (isMinus) {
        e.preventDefault();
        handleSubtract();
        return;
      }

      // 1 : Time out hakkı ver
      if (e.key === '1' || e.code === 'Numpad1') {
        e.preventDefault();
        handleUseTimeout();
        return;
      }

      // 2 : Time out hakkı geri al
      if (e.key === '2' || e.code === 'Numpad2') {
        e.preventDefault();
        handleRevertTimeout();
        return;
      }

      // B : Atış sayacı Başlat/Durdur
      if (
        e.key === 'b' ||
        e.key === 'B' ||
        e.key === 'MediaPlayPause'
      ) {
        e.preventDefault();
        handleToggleShotClockRunning();
        return;
      }

      // ▲ : Atış sayacı Göster/Gizle
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleToggleShotClockVisibility();
        return;
      }

      // ▼ : Bir el geri al
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleUndoOneTurn();
        return;
      }

      // If focused inside bottom control bar, allow Left/Right navigation and Enter click
      const inControlsBar =
        Boolean(controlsBarRef.current) &&
        Boolean(document.activeElement) &&
        controlsBarRef.current!.contains(document.activeElement);

      if (inControlsBar) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const buttons = Array.from(
            controlsBarRef.current!.querySelectorAll<HTMLButtonElement>(
              'button:not(:disabled)'
            )
          );
          const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (idx !== -1 && buttons.length > 0) {
            const nextIdx =
              e.key === 'ArrowRight'
                ? (idx + 1) % buttons.length
                : (idx - 1 + buttons.length) % buttons.length;
            buttons[nextIdx]?.focus();
          }
          return;
        }
        if (e.key === 'Enter' || e.key === 'NumpadEnter' || e.key === 'Select') {
          return;
        }
      }

      // OK (Enter / Select) : Istaka değiştirme (Sıra Geç)
      if (
        e.key === 'Enter' ||
        e.key === 'NumpadEnter' ||
        e.key === 'Select' ||
        legacyKeyCode === 23
      ) {
        e.preventDefault();
        handleEndTurn();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewMode,
    showSetup,
    showHistory,
    showResetConfirm,
    handleScore,
    handleSubtract,
    handleEndTurn,
    handleUndoOneTurn,
    handleToggleShotClockVisibility,
    handleToggleShotClockRunning,
    handleUseTimeout,
    handleRevertTimeout,
    handleUndo,
  ]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const handleChangeTableId = (newTableId: string) => {
    const safeId = normalizeTableId(newTableId);
    navigateTo('scoreboard', safeId);
  };

  const handleApplySettingsOnly = (newConfig: MatchConfig) => {
    setState((prev) => ({
      ...prev,
      config: newConfig,
      winner: newConfig.targetScore === null ? null : prev.winner,
    }));
    setClockSeconds(newConfig.shotClockSeconds);
    setClockRunning(false);
  };

  const handleStartNewMatch = (newConfig: MatchConfig) => {
    setState((prev) => ({
      ...createFreshMatchState(
        newConfig,
        prev.tableId,
        prev.soundEnabled,
        prev.controlsHidden,
        prev.configUpdatedAt
      ),
      lastResetNonce: prev.lastResetNonce,
    }));
    setClockSeconds(newConfig.shotClockSeconds);
    setClockRunning(false);
  };

  const handleLoadShowcase = () => {
    setState((prev) => ({
      ...createShowcaseState(prev.tableId),
      soundEnabled: prev.soundEnabled,
      controlsHidden: prev.controlsHidden,
    }));
    setClockRunning(false);
  };

  if (viewMode === 'admin') {
    return (
      <AdminPanel
        initialTableId={state.tableId}
        onExitToScoreboard={(tid) => navigateTo('scoreboard', tid)}
      />
    );
  }

  const activeTimeoutsUsed =
    state.activePlayer === 1
      ? state.player1TimeoutsUsed
      : state.player2TimeoutsUsed;
  const activeTimeoutsLeft = 2 - activeTimeoutsUsed;

  return (
    <div className="min-h-screen w-full scoreboard-canvas flex flex-col justify-between overflow-x-hidden select-none">
      {/* Subtle non-intrusive toast for remote updates & timeout feedback */}
      {remoteToast && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-lg bg-[#031946]/95 border border-amber-300/60 text-amber-200 text-xs sm:text-sm font-semibold shadow-xl backdrop-blur-sm">
          {remoteToast}
        </div>
      )}

      {/* Top Split Player Name Header */}
      <header className="w-full grid grid-cols-2 shrink-0 border-b border-white/25">
        <button
          type="button"
          onClick={(e) => {
            e.currentTarget.blur();
            setShowSetup(true);
          }}
          title="Oyuncu ve maç ayarlarını düzenle"
          className="banner-silver h-14 sm:h-16 md:h-[72px] flex items-center justify-center px-3 sm:px-6 border-r border-slate-500/70 hover:brightness-105 transition-[filter] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-900"
        >
          <span className="font-display font-extrabold text-[#0b0e14] text-xl sm:text-3xl md:text-[2.15rem] tracking-tight truncate">
            {state.config.player1Name || 'OYUNCU 1'}
          </span>
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.currentTarget.blur();
            setShowSetup(true);
          }}
          title="Oyuncu ve maç ayarlarını düzenle"
          className="banner-gold h-14 sm:h-16 md:h-[72px] flex items-center justify-center px-3 sm:px-6 hover:brightness-105 transition-[filter] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-slate-900"
        >
          <span className="font-display font-extrabold text-[#0b0e14] text-xl sm:text-3xl md:text-[2.15rem] tracking-tight truncate">
            {state.config.player2Name || 'OYUNCU 2'}
          </span>
        </button>
      </header>

      {/* Main 3-Column Scoreboard + Bottom Inning Strips */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-5 flex flex-col justify-center gap-4 sm:gap-5">
        {/* Main Cards Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-[1.68fr_1fr_1.68fr] gap-4 sm:gap-5 lg:gap-6 items-stretch">
          {/* LEFT COLUMN: PLAYER 1 (WHITE BALL) */}
          <div className="flex flex-col gap-3 sm:gap-4">
            <div className="relative flex-1">
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (state.activePlayer === 1) handleScore();
                }}
                disabled={state.activePlayer !== 1 || Boolean(state.winner)}
                aria-label={`${state.config.player1Name} skor: ${p1Stats.score}. Sayı eklemek için tıklayın.`}
                className={`gloss-panel w-full h-full min-h-[210px] sm:min-h-[270px] lg:min-h-[330px] rounded-[22px] flex items-center justify-center px-4 transition-transform duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                  state.activePlayer === 1 && !state.winner
                    ? 'cursor-pointer active:scale-[0.985]'
                    : 'cursor-default opacity-95'
                }`}
              >
                <span className="font-score font-bold text-white text-[6.25rem] sm:text-[9.5rem] lg:text-[12.25rem] leading-none tracking-tight drop-shadow-[0_4px_10px_rgba(0,0,0,0.4)]">
                  {p1Stats.score}
                </span>
              </button>

              {state.activePlayer === 1 && (
                <CaromBall
                  player={1}
                  className="absolute -top-4 -right-2 sm:-top-6 sm:-right-4 w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 z-10 transition-transform duration-200"
                />
              )}
            </div>

            {/* Player 1 Stats Sub-panel: HR1 | HR2 | AVG */}
            <div className="gloss-subpanel rounded-[20px] px-5 sm:px-7 py-3 sm:py-3.5">
              <div className="grid grid-cols-[1fr_1fr_1.5fr] items-end gap-2">
                <div className="flex flex-col items-start">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wider text-white/90">
                    HR1
                  </span>
                  <span className="font-score font-semibold text-white text-3xl sm:text-4xl lg:text-[2.65rem] leading-none mt-1">
                    {p1Stats.hr1}
                  </span>
                </div>
                <div className="flex flex-col items-start">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wider text-white/90">
                    HR2
                  </span>
                  <span className="font-score font-semibold text-white text-3xl sm:text-4xl lg:text-[2.65rem] leading-none mt-1">
                    {p1Stats.hr2}
                  </span>
                </div>
                <div className="flex flex-col items-end">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wider text-white/90">
                    AVG
                  </span>
                  <span className="font-score font-semibold text-white text-3xl sm:text-4xl lg:text-[2.65rem] leading-none mt-1">
                    {p1Stats.averageFormatted}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* CENTER COLUMN: RUN | STUDIO 54 BİLARDO | INNING */}
          <div className="gloss-panel rounded-[24px] px-5 py-4 sm:py-5 flex flex-col justify-between min-h-[290px] lg:min-h-full">
            {/* RUN Section */}
            <div className="flex flex-col">
              <span className="text-xs sm:text-sm font-semibold tracking-wider text-white/95 self-start">
                RUN
              </span>
              <div className="flex items-center justify-center py-1 sm:py-2">
                <span className="font-score font-bold text-white text-6xl sm:text-7xl lg:text-[5.75rem] leading-none drop-shadow-[0_3px_8px_rgba(0,0,0,0.4)]">
                  {state.currentRun}
                </span>
              </div>
            </div>

            <div className="silver-divider my-1.5" />

            {/* Club Emblem Section */}
            <div className="flex flex-col items-center justify-center py-1">
              <ClubEmblem
                prefix={state.config.clubPrefix}
                number={state.config.clubNumber}
                suffix={state.config.clubSuffix}
              />
              {state.equalizingPendingFor && (
                <span className="mt-1 text-xs font-bold tracking-wide text-amber-300 text-center">
                  Eşitleme Istakası ·{' '}
                  {state.equalizingPendingFor === 1
                    ? state.config.player1Name
                    : state.config.player2Name}
                </span>
              )}
            </div>

            <div className="silver-divider my-1.5" />

            {/* INNING Section */}
            <div className="flex flex-col">
              <div className="flex items-center justify-between">
                <span className="text-xs sm:text-sm font-semibold tracking-wider text-white/95">
                  INNING
                </span>
                {state.config.targetScore !== null && (
                  <span className="text-[11px] font-tabular text-white/60">
                    Hedef {state.config.targetScore}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-center py-1 sm:py-2">
                <span className="font-score font-bold text-[#24d8d3] text-6xl sm:text-7xl lg:text-[5.5rem] leading-none drop-shadow-[0_3px_8px_rgba(0,0,0,0.4)]">
                  {state.currentInning}
                </span>
              </div>

              {state.config.shotClockEnabled && (
                <div className="mt-2 pt-2 border-t border-white/15 flex items-center justify-between text-xs font-tabular">
                  <span className="inline-flex items-center gap-1.5 text-blue-200">
                    <Timer className="w-3.5 h-3.5" />
                    <span>{clockRunning ? 'Sayaç' : 'Duraklatıldı'}</span>
                    <span className="text-white/60">· Mola {activeTimeoutsLeft}/2</span>
                  </span>
                  <span
                    className={`text-lg font-bold ${
                      clockSeconds <= 10 ? 'text-rose-400' : 'text-cyan-300'
                    }`}
                  >
                    {clockSeconds} sn
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: PLAYER 2 (YELLOW BALL) */}
          <div className="flex flex-col gap-3 sm:gap-4">
            <div className="relative flex-1">
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (state.activePlayer === 2) handleScore();
                }}
                disabled={state.activePlayer !== 2 || Boolean(state.winner)}
                aria-label={`${state.config.player2Name} skor: ${p2Stats.score}. Sayı eklemek için tıklayın.`}
                className={`gloss-panel w-full h-full min-h-[210px] sm:min-h-[270px] lg:min-h-[330px] rounded-[22px] flex items-center justify-center px-4 transition-transform duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 ${
                  state.activePlayer === 2 && !state.winner
                    ? 'cursor-pointer active:scale-[0.985]'
                    : 'cursor-default opacity-95'
                }`}
              >
                <span className="font-score font-bold text-[#ffd000] text-[6.25rem] sm:text-[9.5rem] lg:text-[12.25rem] leading-none tracking-tight drop-shadow-[0_4px_10px_rgba(0,0,0,0.4)]">
                  {p2Stats.score}
                </span>
              </button>

              {state.activePlayer === 2 && (
                <CaromBall
                  player={2}
                  className="absolute -top-4 -left-2 sm:-top-6 sm:-left-4 w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 z-10 transition-transform duration-200"
                />
              )}
            </div>

            {/* Player 2 Stats Sub-panel (mirrored): AVG | HR1 | HR2 */}
            <div className="gloss-subpanel rounded-[20px] px-5 sm:px-7 py-3 sm:py-3.5">
              <div className="grid grid-cols-[1.5fr_1fr_1fr] items-end gap-2">
                <div className="flex flex-col items-start">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wider text-white/90">
                    AVG
                  </span>
                  <span className="font-score font-semibold text-[#ffd000] text-3xl sm:text-4xl lg:text-[2.65rem] leading-none mt-1">
                    {p2Stats.averageFormatted}
                  </span>
                </div>
                <div className="flex flex-col items-end">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wider text-white/90">
                    HR1
                  </span>
                  <span className="font-score font-semibold text-[#ffd000] text-3xl sm:text-4xl lg:text-[2.65rem] leading-none mt-1">
                    {p2Stats.hr1}
                  </span>
                </div>
                <div className="flex flex-col items-end">
                  <span className="text-[11px] sm:text-xs font-semibold tracking-wider text-white/90">
                    HR2
                  </span>
                  <span className="font-score font-semibold text-[#ffd000] text-3xl sm:text-4xl lg:text-[2.65rem] leading-none mt-1">
                    {p2Stats.hr2}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Inning-by-Inning Strips */}
        <div className="grid grid-cols-1 lg:grid-cols-[1.68fr_1fr_1.68fr] gap-4 lg:gap-6 items-center pt-1">
          <InningStrip
            player={1}
            innings={state.player1Innings}
            currentInning={state.currentInning}
            isActivePlayer={state.activePlayer === 1}
            onOpenFullHistory={() => setShowHistory(true)}
          />

          <div className="hidden lg:flex items-center justify-center">
            {!state.controlsHidden && (
              <span className="text-[11px] text-white/50 font-medium text-center">
                {state.tableId} · +/-: Sayı · OK: Sıra · ▼: El Geri · ▲: Sayaç · Home: Ayarlar
              </span>
            )}
          </div>

          <InningStrip
            player={2}
            innings={state.player2Innings}
            currentInning={state.currentInning}
            isActivePlayer={state.activePlayer === 2}
            onOpenFullHistory={() => setShowHistory(true)}
          />
        </div>
      </main>

      {/* Bottom Interactive Control Bar */}
      {!state.controlsHidden ? (
        <footer
          ref={controlsBarRef}
          className="w-full bg-[#031946]/90 border-t border-white/15 backdrop-blur-md px-3 sm:px-6 py-2.5 shrink-0"
        >
          <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
            {/* Primary Match Scoring Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleScore}
                disabled={Boolean(state.winner)}
                className={`inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-bold transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 ${
                  state.activePlayer === 1
                    ? 'bg-white text-slate-950 hover:bg-blue-50'
                    : 'bg-[#ffd000] text-slate-950 hover:bg-amber-300'
                } disabled:opacity-40`}
              >
                <Plus className="w-4 h-4 stroke-[2.75]" />
                <span>+1 Sayı</span>
              </button>

              <button
                type="button"
                onClick={handleSubtract}
                disabled={
                  state.currentRun <= 0 &&
                  (state.activePlayer === 1
                    ? (state.player1Innings[state.currentInning - 1] ?? 0) <= 0
                    : (state.player2Innings[state.currentInning - 1] ?? 0) <= 0)
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-sm font-semibold bg-white/10 hover:bg-white/20 text-white transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40"
              >
                <Minus className="w-4 h-4" />
                <span>-1</span>
              </button>

              <button
                type="button"
                onClick={handleEndTurn}
                disabled={Boolean(state.winner)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-bold bg-[#19b5b0] hover:bg-[#22d3cd] text-slate-950 transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40"
              >
                <ArrowLeftRight className="w-4 h-4" />
                <span>Sıra Geç</span>
              </button>

              <button
                type="button"
                onClick={handleUndoOneTurn}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-sm font-semibold bg-white/10 hover:bg-white/20 text-white transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Undo2 className="w-4 h-4" />
                <span>Bir El Geri Al</span>
              </button>

              {/* Shot Clock & Time Out Controls */}
              <div className="flex flex-wrap items-center gap-1.5 pl-2 ml-1 border-l border-white/15">
                <button
                  type="button"
                  onClick={handleToggleShotClockVisibility}
                  className={`inline-flex items-center gap-1 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                    state.config.shotClockEnabled
                      ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-300/40'
                      : 'bg-white/10 hover:bg-white/20 text-white'
                  }`}
                >
                  <Timer className="w-3.5 h-3.5" />
                  <span>{state.config.shotClockEnabled ? 'Sayaç Gizle' : 'Sayaç Göster'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleShotClockRunning}
                  className="inline-flex items-center gap-1 px-3 py-2.5 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/20 text-cyan-200 transition-colors whitespace-nowrap min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  {clockRunning ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>{clockRunning ? 'Durdur' : 'Başlat'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleUseTimeout}
                  disabled={activeTimeoutsLeft <= 0}
                  className="px-3 py-2.5 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/20 text-amber-300 transition-colors whitespace-nowrap min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40"
                >
                  Time Out + ({activeTimeoutsLeft})
                </button>

                <button
                  type="button"
                  onClick={handleRevertTimeout}
                  disabled={activeTimeoutsUsed <= 0}
                  className="px-3 py-2.5 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/20 text-white/85 transition-colors whitespace-nowrap min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40"
                >
                  Time Out -
                </button>
              </div>
            </div>

            {/* Secondary Utilities */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowResetConfirm(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs sm:text-sm font-semibold bg-white/10 hover:bg-white/20 text-white transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Sıfırla</span>
              </button>

              <button
                type="button"
                onClick={() => setShowHistory(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs sm:text-sm font-semibold bg-white/10 hover:bg-white/20 text-white transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <ListOrdered className="w-4 h-4" />
                <span>Istakalar</span>
              </button>

              <button
                type="button"
                onClick={() => setShowSetup(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs sm:text-sm font-semibold bg-white/10 hover:bg-white/20 text-white transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Settings2 className="w-4 h-4" />
                <span>Maç / Ayarlar</span>
              </button>

              <button
                type="button"
                onClick={() => navigateTo('admin', state.tableId)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs sm:text-sm font-semibold bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/40 text-amber-200 transition-colors whitespace-nowrap shrink-0 min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>Yönetim</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setState((prev) => ({
                    ...prev,
                    soundEnabled: !prev.soundEnabled,
                  }))
                }
                title={state.soundEnabled ? 'Sesi kapat' : 'Sesi aç'}
                aria-label={state.soundEnabled ? 'Sesi kapat' : 'Sesi aç'}
                className="p-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                {state.soundEnabled ? (
                  <Volume2 className="w-4 h-4" />
                ) : (
                  <VolumeX className="w-4 h-4 text-white/50" />
                )}
              </button>

              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
                aria-label={isFullscreen ? 'Tam ekrandan çık' : 'Tam ekran'}
                className="p-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-4 h-4" />
                ) : (
                  <Maximize2 className="w-4 h-4" />
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  setState((prev) => ({ ...prev, controlsHidden: true }))
                }
                title="Temiz ekran modu (kontrolleri gizle)"
                aria-label="Kontrolleri gizle"
                className="p-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors min-h-[42px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <EyeOff className="w-4 h-4" />
              </button>
            </div>
          </div>
        </footer>
      ) : (
        <button
          type="button"
          onClick={() =>
            setState((prev) => ({ ...prev, controlsHidden: false }))
          }
          title="Kontrolleri göster"
          aria-label="Kontrolleri göster"
          className="fixed bottom-3 right-3 z-30 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#031946]/75 hover:bg-[#031946] border border-white/20 text-xs font-medium text-white/75 hover:text-white backdrop-blur-sm transition-colors"
        >
          <Eye className="w-3.5 h-3.5" />
          <span>Kontroller</span>
        </button>
      )}

      {/* Modals */}
      {showResetConfirm && (
        <ResetConfirmModal
          onConfirm={handleConfirmReset}
          onCancel={() => setShowResetConfirm(false)}
        />
      )}

      {showSetup && (
        <MatchSetupModal
          tableId={state.tableId}
          config={state.config}
          onClose={() => setShowSetup(false)}
          onChangeTableId={handleChangeTableId}
          onApplySettingsOnly={handleApplySettingsOnly}
          onStartNewMatch={handleStartNewMatch}
          onLoadShowcase={handleLoadShowcase}
        />
      )}

      {showHistory && (
        <InningHistoryModal
          state={state}
          p1Stats={p1Stats}
          p2Stats={p2Stats}
          onClose={() => setShowHistory(false)}
        />
      )}

      <WinnerModal
        state={state}
        p1Stats={p1Stats}
        p2Stats={p2Stats}
        onRematch={handleConfirmReset}
        onUndoLast={handleUndo}
        onContinueEndless={() =>
          setState((prev) => ({
            ...prev,
            config: { ...prev.config, targetScore: null },
            winner: null,
            equalizingPendingFor: null,
          }))
        }
      />
    </div>
  );
}
