import { useState } from "react";
import { AlertCircle, Boxes, CheckCircle2, Clock, Download, HardDrive, Loader2, Plus, PowerOff, RefreshCw, Trash2, XCircle, Zap } from "lucide-react";
import { api, formatBytes, formatDuration, formatSpeed } from "../lib/api";
import { useElapsedTimer } from "../lib/useElapsedTimer";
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
  const loadTimer = useElapsedTimer();
  const [loadTimes, setLoadTimes] = useState<Record<string, number>>({});
  const [showSize, setShowSize] = useState(true);
  const [showSpeed, setShowSpeed] = useState(true);
  const [showEta, setShowEta] = useState(true);

  // Add Custom Model form
  const [customName, setCustomName] = useState("");
  const [customAdapter, setCustomAdapter] = useState("qwen3-tts");
  const [customRepo, setCustomRepo] = useState("");
  const [customNotes, setCustomNotes] = useState("");
  const [addingCustom, setAddingCustom] = useState(false);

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

  const handleRegisterCustom = async () => {
    if (!customName.trim() || !customRepo.trim()) {
      return showToast("Enter Model Display Name and HuggingFace Repo ID.", true);
    }
    setAddingCustom(true);
    try {
      await api("/api/models/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: customName.trim(),
          repo_id: customRepo.trim(),
          adapter: customAdapter,
          notes: customNotes.trim(),
        }),
      });
      setCustomName("");
      setCustomRepo("");
      setCustomNotes("");
      showToast("Registered custom AI model.");
      await onRefreshModels();
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      setAddingCustom(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2">
            <Boxes className="w-5 h-5 text-blue-500" />
            AI Voice Cloning Model Manager
          </h2>
          <p className="text-xs text-[var(--studio-muted)]">
            Download models, monitor speed &amp; ETA, manage cached weights, or register custom HuggingFace models.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-mono text-xs bg-[var(--studio-panel)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
            <HardDrive className="w-3.5 h-3.5 text-blue-400" />
            Total Cached: {formatBytes(totalDiskBytes)}
          </span>
          <button
            type="button"
            onClick={() => onRefreshModels()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" /> Refresh
          </button>
        </div>
      </div>

      {/* Transfer Telemetry & Bulk Toolbar */}
      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={(e) => setSelectedIds(e.target.checked ? models.map((m) => m.id) : [])}
              className="accent-blue-500"
            />
            Select All
          </label>
          <span className="text-[var(--studio-hint)] hidden sm:inline">|</span>
          <span className="text-[var(--studio-hint)] text-[11px] font-semibold">Telemetry:</span>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showSize} onChange={(e) => setShowSize(e.target.checked)} className="accent-blue-500" />
            Total Size
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showSpeed} onChange={(e) => setShowSpeed(e.target.checked)} className="accent-blue-500" />
            Speed
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showEta} onChange={(e) => setShowEta(e.target.checked)} className="accent-blue-500" />
            ETA
          </label>
        </div>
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

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT: MODEL CARDS (7 cols) */}
        <div className="xl:col-span-7 flex flex-col gap-3.5">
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
              <div key={m.id} className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-4 flex flex-col gap-3 min-w-0 overflow-hidden shadow-sm">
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

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap gap-1.5">
                    <span className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
                      {m.languages}
                    </span>
                    <span className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
                      {isPromptModel ? "Prompt-Driven" : "Zero-Shot Ready"}
                    </span>
                    <code className="text-[11px]">{m.engine}</code>
                  </div>
                  <span className="font-mono text-xs text-[var(--studio-muted)] flex items-center gap-2">
                    {loadTimes[m.id] != null && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[11px]">
                        <Clock className="w-3 h-3" />
                        Loaded in {loadTimes[m.id].toFixed(1)}s
                      </span>
                    )}
                    {m.cached ? `${formatBytes(m.disk_bytes)} on disk` : `~${formatBytes(m.estimated_bytes)}`}
                  </span>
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
                        {showSize && <span>{formatBytes(dl.downloaded_bytes)} / {formatBytes(dl.total_bytes)}</span>}
                        {showSpeed && <span>{formatSpeed(dl.speed_bps)}</span>}
                        {showEta && <span>{dl.eta_sec != null && dl.eta_sec > 0 ? `ETA: ${formatDuration(dl.eta_sec)}` : "ETA: Calculating..."}</span>}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  {!m.cached && !isDownloading && (
                    <button
                      type="button"
                      onClick={() => startDownload([m.id])}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> Download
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
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Cancel
                    </button>
                  )}
                  {m.cached && !m.loaded && !isDownloading && m.id.startsWith("custom-") === false && (
                    <button
                      type="button"
                      disabled={loadingId === m.id}
                      onClick={async () => {
                        setLoadingId(m.id);
                        loadTimer.startTimer();
                        try {
                          await api(`/api/models/${encodeURIComponent(m.id)}/load`, { method: "POST" });
                          const secs = loadTimer.stopTimer();
                          setLoadTimes((prev) => ({ ...prev, [m.id]: secs }));
                          showToast(`Loaded ${m.name} into memory (${secs.toFixed(1)}s).`);
                          await onRefreshStatus();
                          await onRefreshModels();
                        } catch (err) {
                          showToast((err as Error).message, true);
                        } finally {
                          setLoadingId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
                    >
                      <Zap className="w-3.5 h-3.5 text-amber-400" />
                      {loadingId === m.id ? "Loading..." : "Warm / Load"}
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
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
                    >
                      <PowerOff className="w-3.5 h-3.5" /> Unload
                    </button>
                  )}
                  {(m.cached || m.disk_bytes > 0 || m.id.startsWith("custom-")) && !isDownloading && (
                    <button
                      type="button"
                      onClick={() => deleteModel(m)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {m.cached ? "Delete Cache" : m.disk_bytes > 0 ? "Clear Partial" : "Remove"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* RIGHT: ADD CUSTOM AI MODEL (5 cols) */}
        <div className="xl:col-span-5 rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-sm flex flex-col gap-3.5">
          <div className="pb-2 border-b border-[var(--studio-border)]">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Plus className="w-4 h-4 text-blue-500" />
              Add Custom AI Model
            </h3>
            <p className="text-[11px] text-[var(--studio-muted)] mt-0.5">
              Register a custom HuggingFace repository to download and manage alongside built-in engines.
            </p>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="cm-name" className="text-xs font-semibold text-[var(--studio-muted)]">Model Display Name</label>
            <input
              id="cm-name"
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="e.g. Qwen3-TTS 1.7B Custom"
              className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="cm-adapter" className="text-xs font-semibold text-[var(--studio-muted)]">Runtime Adapter</label>
            <select
              id="cm-adapter"
              value={customAdapter}
              onChange={(e) => setCustomAdapter(e.target.value)}
              className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            >
              <option value="qwen3-tts">Qwen3-TTS Zero-Shot Clone</option>
              <option value="qwen3-voicedesign">Qwen3-TTS VoiceDesign</option>
              <option value="f5-tts">F5-TTS Flow Matching</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="cm-repo" className="text-xs font-semibold text-[var(--studio-muted)]">HuggingFace Repo ID</label>
            <input
              id="cm-repo"
              type="text"
              value={customRepo}
              onChange={(e) => setCustomRepo(e.target.value)}
              placeholder="e.g. Qwen/Qwen3-TTS-12Hz-1.7B-Base"
              className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="cm-notes" className="text-xs font-semibold text-[var(--studio-muted)]">Notes</label>
            <textarea
              id="cm-notes"
              rows={2}
              value={customNotes}
              onChange={(e) => setCustomNotes(e.target.value)}
              placeholder="Optional configuration or prosody notes..."
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
            />
          </div>

          <button
            type="button"
            disabled={addingCustom}
            onClick={handleRegisterCustom}
            className="w-full py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition cursor-pointer inline-flex items-center justify-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            {addingCustom ? "Registering..." : "Register Model in Studio"}
          </button>
        </div>
      </div>
    </div>
  );
}
