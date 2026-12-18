import { AudioLines, Cpu, Moon, Sun, Trash2 } from "lucide-react";
import type { StatusResponse, TabId } from "../types/studio";
import { TabNav } from "./TabNav";

interface TopbarProps {
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onUnloadModels: () => void;
  status: StatusResponse | null;
  anyDownloading: boolean;
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
}

export function Topbar({
  theme,
  onToggleTheme,
  onUnloadModels,
  status,
  anyDownloading,
  activeTab,
  onSelectTab,
}: TopbarProps) {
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
    ? "Downloading..."
    : status?.stage && status.stage !== "Idle"
      ? status.stage
      : loadedNames.length
        ? loadedNames.join(" + ")
        : "Standby";

  const deviceLabel = status ? status.device.toUpperCase() : "...";

  return (
    <header className="sticky top-0 z-40 w-full bg-[var(--studio-panel)]/95 backdrop-blur-md border-b border-[var(--studio-border)]">
      <div className="flex items-center justify-between gap-3 h-13 px-3 md:px-4">
        {/* Left: Brand */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <AudioLines className="w-4 h-4" />
          </div>
          <div className="flex items-center gap-2">
            <h1 className="text-[15px] font-bold tracking-tight leading-none whitespace-nowrap">SonicLab Studio</h1>
            <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-blue-500/12 text-blue-500 border border-blue-500/25">
              Local AI
            </span>
          </div>
        </div>

        {/* Center: Desktop Inline Tabs */}
        <div className="hidden xl:flex items-center justify-center flex-1 min-w-0">
          <TabNav activeTab={activeTab} onSelect={onSelectTab} compact />
        </div>

        {/* Right: Status & Utility Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div
            title={`Compute Device: ${deviceLabel} • Engine State: ${modelLabel}`}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-mono text-[11px] font-semibold border ${
              isBusy
                ? "bg-amber-500/12 border-amber-500/35 text-amber-500"
                : loadedNames.length > 0
                  ? "bg-emerald-500/12 border-emerald-500/35 text-emerald-500"
                  : "bg-[var(--studio-panel-2)] border-[var(--studio-border)] text-[var(--studio-muted)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                isBusy ? "bg-amber-500 animate-pulse" : loadedNames.length > 0 ? "bg-emerald-500" : "bg-slate-400"
              }`}
            />
            <Cpu className="w-3 h-3 hidden sm:inline opacity-80" />
            <span>{deviceLabel}</span>
            <span className="opacity-40">•</span>
            <span className="max-w-[140px] truncate">{modelLabel}</span>
          </div>

          <button
            type="button"
            onClick={onUnloadModels}
            title="Unload loaded AI models to free GPU/RAM"
            aria-label="Free GPU/RAM"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] text-[var(--studio-text)] transition cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 text-[var(--studio-muted)]" />
            <span className="hidden md:inline">Free GPU/RAM</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === "dark" ? "Switch to Light mode" : "Switch to Dark mode"}
            aria-label={theme === "dark" ? "Switch to Light mode" : "Switch to Dark mode"}
            className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
          >
            {theme === "dark" ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-blue-600" />}
          </button>
        </div>
      </div>

      {/* Tablet / Mobile Horizontal Scrollable Tabs */}
      <div className="xl:hidden border-t border-[var(--studio-border)] px-2 overflow-x-auto">
        <TabNav activeTab={activeTab} onSelect={onSelectTab} />
      </div>
    </header>
  );
}
