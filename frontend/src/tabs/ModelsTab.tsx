import { useState } from "react";
import { AlertCircle, Boxes, CheckCircle2, Download, HardDrive, Loader2, PowerOff, RefreshCw, Trash2, XCircle, Zap } from "lucide-react";
import { api, formatBytes, formatDuration, formatSpeed } from "../lib/api";
import type { ModelInfo } from "../types/studio";

interface ModelsTabProps {
  models: ModelInfo[];
  totalDiskBytes: number;
  onRefreshModels: () => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
  confirmAction: (msg: string, opts?: { title?: string; confirmText?: string; danger?: boolean }) => Promise<boolean>;
}

export function ModelsTab({
  models,
  totalDiskBytes,
  onRefreshModels,
  onRefreshStatus,
  showToast,
  confirmAction,
}: ModelsTabProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loadingId, setLoadingId] = useState<string | null>(null);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const allSelected = models.length > 0 && selectedIds.length === models.length;
  const checkedModels = models.filter((m) => selectedIds.includes(m.id));
  const canDownloadSelected = checkedModels.some((m) => !m.cached && m.download.status !== "downloading");
  const canDeleteSelected = checkedModels.some((m) => (m.cached || m.disk_bytes > 0) && m.download.status !== "downloading");

  const startDownload = async (ids: string[]) => {
    try {
      await api("/api/models/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model_ids: ids }),
      });
      showToast(`Started downloading ${ids.length} model(s)...`);
      await onRefreshModels();
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const deleteModel = async (m: ModelInfo) => {
    const label = m.cached ? "cached weights" : "partial cache";
    if (!(await confirmAction(`Delete ${label} for "${m.name}" (${formatBytes(m.disk_bytes)}) from disk?`))) return;
    try {
      const res = await api<{ freed_bytes: number }>(`/api/models/${encodeURIComponent(m.id)}`, { method: "DELETE" });
      showToast(`Deleted ${m.name} (freed ${formatBytes(res.freed_bytes)}).`);
      await onRefreshStatus();
      await onRefreshModels();
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  return (
    <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--studio-border)]">
        <div>
          <h2 className="text-base font-bold flex items-center gap-2">
            <Boxes className="w-4 h-4 text-blue-500" />
            Voice Cloning AI Models
          </h2>
          <p className="text-xs text-[var(--studio-muted)] mt-0.5">
            Download, monitor progress/speed/ETA, pre-load into GPU/RAM, or delete cached model weights.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-mono text-xs bg-[var(--studio-panel-2)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
            <HardDrive className="w-3.5 h-3.5 text-blue-400" />
            Total Cached: {formatBytes(totalDiskBytes)}
          </span>
          <button
            type="button"
            onClick={() => onRefreshModels()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Refresh
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)]">
        <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={(e) => setSelectedIds(e.target.checked ? models.map((m) => m.id) : [])}
            className="accent-blue-500"
          />
          Select All
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!canDownloadSelected}
            onClick={() => startDownload(checkedModels.filter((m) => !m.cached && m.download.status !== "downloading").map((m) => m.id))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white transition cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Download Selected
          </button>
          <button
            type="button"
            disabled={!canDeleteSelected}
            onClick={async () => {
              const targets = checkedModels.filter((m) => (m.cached || m.disk_bytes > 0) && m.download.status !== "downloading");
              const bytes = targets.reduce((acc, x) => acc + x.disk_bytes, 0);
              if (!(await confirmAction(`Delete ${targets.length} selected model(s) (${formatBytes(bytes)}) from disk?`))) return;
              try {
                for (const m of targets) {
                  await api(`/api/models/${encodeURIComponent(m.id)}`, { method: "DELETE" });
                }
                showToast(`Deleted ${targets.length} model(s).`);
                await onRefreshStatus();
                await onRefreshModels();
              } catch (err) {
                showToast((err as Error).message, true);
              }
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 disabled:opacity-40 transition cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete Selected
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {models.map((m) => {
          const dl = m.download;
          const isDownloading = dl.status === "downloading";
          const pct = Math.min(100, Math.max(0, Number(dl.percent || 0)));
          const isPromptModel = m.id === "qwen3-voicedesign";

          let badgeClass = "bg-[var(--studio-well)] border-[var(--studio-border)] text-[var(--studio-muted)]";
          let badgeText = "Not Downloaded";
          if (isDownloading) {
            badgeClass = "bg-amber-500/10 border-amber-500/30 text-amber-400";
            badgeText = "Downloading...";
          } else if (m.loaded) {
            badgeClass = "bg-emerald-500/10 border-emerald-500/30 text-emerald-400";
            badgeText = "Loaded in Memory";
          } else if (m.cached) {
            badgeClass = "bg-emerald-500/10 border-emerald-500/30 text-emerald-400";
            badgeText = "Cached on Disk";
          } else if (dl.status === "error") {
            badgeClass = "bg-amber-500/10 border-amber-500/30 text-amber-400";
            badgeText = "Download Error";
          }

          return (
            <div key={m.id} className="rounded-xl bg-[var(--studio-panel-2)] border border-[var(--studio-border)] p-4 flex flex-col gap-3 min-w-0 overflow-hidden">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(m.id)}
                      onChange={() => toggleSelect(m.id)}
                      aria-label={`Select ${m.name}`}
                      className="accent-blue-500 shrink-0"
                    />
                    <strong className="text-sm font-bold truncate">{m.name}</strong>
                  </label>
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-medium border shrink-0 ${badgeClass}`}>
                    {isDownloading && <Loader2 className="w-3 h-3 animate-spin" />}
                    {!isDownloading && (m.cached || m.loaded) && <CheckCircle2 className="w-3 h-3" />}
                    {!isDownloading && dl.status === "error" && <AlertCircle className="w-3 h-3" />}
                    {badgeText}
                  </span>
                </div>
                <p className="text-xs text-[var(--studio-muted)]">{m.description}</p>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <span className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
                  {m.languages}
                </span>
                <span className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
                  {isPromptModel ? "Prompt-Driven" : "Zero-Shot Ready"}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs">
                <div>
                  <div className="text-[11px] text-[var(--studio-hint)]">{m.cached ? "Disk Usage" : "Est. Download Size"}</div>
                  <strong className="font-mono">{m.cached ? formatBytes(m.disk_bytes) : `~${formatBytes(m.estimated_bytes)}`}</strong>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--studio-hint)]">Engine ID</div>
                  <code className="text-[11px]">{m.engine}</code>
                </div>
              </div>

              {(isDownloading || dl.status === "error" || dl.status === "cancelled") && (
                <div className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-2.5 flex flex-col gap-2 min-w-0 overflow-hidden">
                  <div className="flex items-start justify-between gap-2 text-xs min-w-0">
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]">{dl.message || "Downloading..."}</span>
                    <span className="px-2 py-0.5 rounded font-mono text-[11px] bg-blue-500/15 text-blue-400 shrink-0">{pct.toFixed(1)}%</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-black/30 overflow-hidden">
                    <div className="h-full bg-blue-500 transition-all duration-200" style={{ width: `${pct.toFixed(1)}%` }} />
                  </div>
                  {isDownloading && (
                    <div className="flex flex-wrap justify-between gap-2 font-mono text-[11px] text-[var(--studio-muted)]">
                      <span>{formatBytes(dl.downloaded_bytes)} / {formatBytes(dl.total_bytes)}</span>
                      <span>{formatSpeed(dl.speed_bps)}</span>
                      <span>{dl.eta_sec != null && dl.eta_sec > 0 ? `ETA: ${formatDuration(dl.eta_sec)}` : "ETA: Calculating..."}</span>
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-2 mt-auto pt-1">
                {!m.cached && !isDownloading && (
                  <button
                    type="button"
                    onClick={() => startDownload([m.id])}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                )}
                {isDownloading && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api("/api/models/download/cancel", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ model_id: m.id }),
                      });
                      showToast(`Cancelling ${m.name} download...`);
                      await onRefreshModels();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 transition cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Cancel Download
                  </button>
                )}
                {m.cached && !m.loaded && !isDownloading && (
                  <button
                    type="button"
                    disabled={loadingId === m.id}
                    onClick={async () => {
                      setLoadingId(m.id);
                      try {
                        await api(`/api/models/${encodeURIComponent(m.id)}/load`, { method: "POST" });
                        showToast(`Loaded ${m.name} into memory.`);
                        await onRefreshStatus();
                        await onRefreshModels();
                      } catch (err) {
                        showToast((err as Error).message, true);
                      } finally {
                        setLoadingId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
                  >
                    <Zap className="w-3.5 h-3.5 text-amber-400" />
                    {loadingId === m.id ? "Loading..." : "Load into Memory"}
                  </button>
                )}
                {m.loaded && !isDownloading && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api("/api/models/unload", { method: "POST" });
                      showToast(`Unloaded ${m.name} from memory.`);
                      await onRefreshStatus();
                      await onRefreshModels();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
                  >
                    <PowerOff className="w-3.5 h-3.5 text-[var(--studio-muted)]" />
                    Unload
                  </button>
                )}
                {(m.cached || m.disk_bytes > 0) && !isDownloading && (
                  <button
                    type="button"
                    onClick={() => deleteModel(m)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {m.cached ? "Delete Model" : "Clear Partial Cache"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
