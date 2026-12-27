import { Home, RotateCcw } from 'lucide-react';
import type { RunSummary } from '../game/types';

interface GameOverModalProps {
  summary: RunSummary;
  onRestart: () => void;
  onQuitToTitle: () => void;
}

export function GameOverModal({ summary, onRestart, onQuitToTitle }: GameOverModalProps) {
  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(12, 8, 5, 0.68)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="gameover-title"
    >
      <div
        className="w-full max-w-md rounded-2xl border p-6 shadow-2xl"
        style={{
          backgroundColor: 'rgba(24, 17, 12, 0.95)',
          borderColor: 'rgba(255, 224, 184, 0.22)',
        }}
      >
        <div className="border-b border-amber-100/12 pb-4">
          <div className="text-xs font-medium text-amber-300">
            {summary.isNewBest ? 'New Personal Best' : 'Run Complete'}
          </div>
          <h2 id="gameover-title" className="font-display mt-1 text-3xl font-bold tracking-tight text-amber-50">
            Out of Armor
          </h2>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-4">
          <div>
            <div className="text-xs text-amber-100/65">Distance</div>
            <div className="font-display tabular-nums text-2xl font-bold text-amber-50">
              {summary.distance.toLocaleString()} m
            </div>
            <div className="text-[11px] tabular-nums text-amber-200/55">
              Best {summary.bestDistance.toLocaleString()} m
            </div>
          </div>
          <div>
            <div className="text-xs text-amber-100/65">Score</div>
            <div className="font-display tabular-nums text-2xl font-bold text-amber-400">
              {summary.score.toLocaleString()}
            </div>
            <div className="text-[11px] tabular-nums text-amber-200/55">
              Best {summary.bestScore.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-xs text-amber-100/65">Top Speed</div>
            <div className="font-display tabular-nums text-xl font-semibold text-amber-50">
              {summary.topSpeedKmh} km/h
            </div>
          </div>
          <div>
            <div className="text-xs text-amber-100/65">Overtakes · Air</div>
            <div className="font-display tabular-nums text-xl font-semibold text-amber-50">
              {summary.overtakes} · {summary.airTime}s
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={onRestart}
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-amber-500 font-display text-base font-bold tracking-wide text-stone-950 transition-colors hover:bg-amber-400 active:scale-[0.98]"
          >
            <RotateCcw className="h-4 w-4" />
            <span>Race Again</span>
          </button>
          <button
            type="button"
            onClick={onQuitToTitle}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border text-sm font-semibold text-amber-50 transition-colors hover:border-amber-300/60 hover:bg-white/10"
            style={{
              backgroundColor: 'rgba(255, 255, 255, 0.05)',
              borderColor: 'rgba(255, 224, 184, 0.18)',
            }}
          >
            <Home className="h-4 w-4" />
            <span>Title Screen</span>
          </button>
        </div>
      </div>
    </div>
  );
}
