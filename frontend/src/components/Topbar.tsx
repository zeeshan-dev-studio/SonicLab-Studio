import { Cpu, Moon, Sun, Trash2 } from "lucide-react";
import type { StatusResponse } from "../types/studio";

interface TopbarProps {
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onUnloadModels: () => void;
  status: StatusResponse | null;
  anyDownloading: boolean;
}

export function Topbar({ theme, onToggleTheme, onUnloadModels, status, anyDownloading }: TopbarProps) {
  const loadedNames = status
    ? [
        status.f5_loaded ? "F5-TTS" : null,
        status.qwen3_loaded ? "Qwen3-0.6B" : null,
        status.qwen3_17b_loaded ? "Qwen3-1.7B" : null,
        status.qwen3_vd_loaded ? "Qwen3-VoiceDesign" : null,
      ].filter(Boolean)
    : [];

  const isBusy = anyDownloading || (status?.stage && status.stage !== "Idle");
  const modelLabel = anyDownloading
    ? "Downloading AI Model..."
    : status?.stage && status.stage !== "Idle"
      ? status.stage
      : loadedNames.length
        ? `Loaded: ${loadedNames.join(" + ")}`
        : "Model: Standby";

  return (
    <header className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-3 px-4 md:px-7 py-3 bg-[var(--studio-panel)]/90 backdrop-blur-md border-b border-[var(--studio-border)]">
      <div className="flex items-center gap-3">
        <div className="w-8.5 h-8.5 rounded-lg bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
            <line x1="4" y1="10" x2="4" y2="14" />
            <line x1="8" y1="6" x2="8" y2="18" />
            <line x1="12" y1="3" x2="12" y2="21" />
            <line x1="16" y1="7" x2="16" y2="17" />
            <line x1="20" y1="10" x2="20" y2="14" />
          </svg>
        </div>
        <div>
          <h1 className="text-[17px] font-bold tracking-tight leading-tight">SonicLab Studio</h1>
          <p className="text-xs text-[var(--studio-hint)] font-medium">
            Multi-Engine Local Audio &amp; Voice AI Suite (F5-TTS &amp; Qwen3-TTS)
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onToggleTheme}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
        >
          {theme === "dark" ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-blue-600" />}
          {theme === "dark" ? "Light" : "Dark"}
        </button>
        <button
          type="button"
          onClick={onUnloadModels}
          title="Unload loaded AI models to free GPU/RAM"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5 text-[var(--studio-muted)]" />
          Free GPU/RAM
        </button>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-mono text-[11px] font-medium bg-[var(--studio-panel-2)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
          <Cpu className="w-3 h-3" />
          Device: {status ? status.device.toUpperCase() : "..."}
        </span>
        <span
          className={`inline-flex items-center px-2.5 py-1 rounded-md font-mono text-[11px] font-medium border ${
            isBusy
              ? "bg-amber-500/10 border-amber-500/30 text-amber-500"
              : loadedNames.length > 0
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500"
                : "bg-[var(--studio-panel-2)] border-[var(--studio-border)] text-[var(--studio-muted)]"
          }`}
        >
          {modelLabel}
        </span>
      </div>
    </header>
  );
}
