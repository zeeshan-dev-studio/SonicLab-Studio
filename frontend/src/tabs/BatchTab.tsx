import { useMemo, useRef, useState } from "react";
import { Archive, Download, FolderOpen, Layers, Play, RefreshCw, Square, Trash2 } from "lucide-react";
import { api, formatDuration } from "../lib/api";
import { StudioPlayer } from "../components/StudioPlayer";
import type { AudioFileItem, BatchItem, BatchResponse, LanguageOption, VoiceProfile } from "../types/studio";

interface BatchTabProps {
  profiles: VoiceProfile[];
  outputs: AudioFileItem[];
  languages: LanguageOption[];
  genSpeed: number;
  genTemp: number;
  genRep: number;
  onRefreshOutputs: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
  confirmAction: (msg: string) => Promise<boolean>;
}

export function BatchTab({
  profiles,
  outputs,
  languages,
  genSpeed,
  genTemp,
  genRep,
  onRefreshOutputs,
  showToast,
  confirmAction,
}: BatchTabProps) {
  const [engine, setEngine] = useState<"f5-tts" | "qwen3-tts" | "qwen3-tts-1.7b">("f5-tts");
  const [profile, setProfile] = useState("");
  const [prefix, setPrefix] = useState("script_clip");
  const [language, setLanguage] = useState("en");
  const [format, setFormat] = useState<"mp3" | "both" | "wav">("mp3");
  const [linesText, setLinesText] = useState("");

  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<BatchItem[]>([]);
  const [lastFiles, setLastFiles] = useState<string[]>([]);
  const [progressLabel, setProgressLabel] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const readyProfiles = useMemo(() => profiles.filter((p) => p.sample_count > 0), [profiles]);
  const effectiveProfile = profile && readyProfiles.some((p) => p.name === profile)
    ? profile
    : readyProfiles[0]?.name ?? "";

  const handleRunBatch = async () => {
    const lines = linesText.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!effectiveProfile) return showToast("Select a voice profile first.", true);
    if (!lines.length) return showToast("Enter at least one line.", true);

    setRunning(true);
    setProgressLabel(`Synthesizing ${lines.length} batch clips...`);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const res = await api<BatchResponse>("/api/tts/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          lines,
          profile_name: effectiveProfile,
          engine,
          prefix: prefix || "script_clip",
          language,
          speed: genSpeed,
          temperature: genTemp,
          repetition_penalty: genRep,
          output_format: format,
        }),
      });
      setResults(res.items);
      setLastFiles(res.items.map((i) => i.primary_file));
      setProgressLabel(`Completed ${res.count} clips`);
      await onRefreshOutputs();
      showToast(`Batch complete: ${res.count} clips generated.`);
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setProgressLabel("Batch stopped");
        showToast("Batch generation stopped.");
      } else {
        setProgressLabel("Batch failed");
        showToast((err as Error).message, true);
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  const handleDownloadZip = async () => {
    if (!lastFiles.length) return;
    try {
      const res = await fetch("/api/outputs/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lastFiles),
      });
      if (!res.ok) throw new Error(`ZIP download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "voice_notes_batch.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <h2 className="text-base font-bold pb-2.5 border-b border-[var(--studio-border)] flex items-center gap-2">
          <Layers className="w-4 h-4 text-blue-500" />
          Batch Script Generator
        </h2>
        <p className="text-xs text-[var(--studio-muted)]">
          Enter one voice note per line to generate multiple clips in one run using F5-TTS or Qwen3-TTS.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="flex flex-col gap-1">
            <label htmlFor="b-eng" className="text-xs font-semibold text-[var(--studio-muted)]">Cloning Engine</label>
            <select
              id="b-eng"
              value={engine}
              onChange={(e) => setEngine(e.target.value as "f5-tts" | "qwen3-tts" | "qwen3-tts-1.7b")}
              className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            >
              <option value="f5-tts">F5-TTS (Best Native Accent)</option>
              <option value="qwen3-tts">Qwen3-TTS (0.6B Base)</option>
              <option value="qwen3-tts-1.7b">Qwen3-TTS (1.7B Base)</option>
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="b-prof" className="text-xs font-semibold text-[var(--studio-muted)]">Voice Profile</label>
            <select
              id="b-prof"
              value={effectiveProfile}
              onChange={(e) => setProfile(e.target.value)}
              className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            >
              {readyProfiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} ({p.sample_count} {p.sample_count === 1 ? "sample" : "samples"})
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="b-prefix" className="text-xs font-semibold text-[var(--studio-muted)]">File Prefix</label>
            <input id="b-prefix" type="text" value={prefix} onChange={(e) => setPrefix(e.target.value)} className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm" />
          </div>
          {engine !== "f5-tts" && (
            <div className="flex flex-col gap-1">
              <label htmlFor="b-lang" className="text-xs font-semibold text-[var(--studio-muted)]">Language</label>
              <select id="b-lang" value={language} onChange={(e) => setLanguage(e.target.value)} className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm">
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>{l.name} ({l.code})</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <label htmlFor="b-fmt" className="text-xs font-semibold text-[var(--studio-muted)]">Output Format</label>
            <select id="b-fmt" value={format} onChange={(e) => setFormat(e.target.value as "mp3" | "both" | "wav")} className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm">
              <option value="mp3">MP3 only</option>
              <option value="both">MP3 + WAV</option>
              <option value="wav">WAV only</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <span className="px-2 py-0.5 rounded font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Engine: {engine}</span>
          <span className="px-2 py-0.5 rounded font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Speed (Generator): {genSpeed.toFixed(2)}x</span>
          {engine !== "f5-tts" && (
            <>
              <span className="px-2 py-0.5 rounded font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Temp: {genTemp.toFixed(2)}</span>
              <span className="px-2 py-0.5 rounded font-mono text-[11px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Rep: {genRep.toFixed(1)}</span>
            </>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="b-lines" className="text-xs font-semibold text-[var(--studio-muted)]">Lines (one per clip)</label>
          <textarea
            id="b-lines"
            rows={5}
            value={linesText}
            onChange={(e) => setLinesText(e.target.value)}
            placeholder={"Welcome to our product demo.\nLet us walk through the key metrics.\nThanks for watching!"}
            className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={running}
            onClick={handleRunBatch}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            {running ? "Generating..." : "Generate Batch"}
          </button>
          {running && (
            <button
              type="button"
              onClick={async () => {
                abortRef.current?.abort();
                await fetch("/api/tts/cancel", { method: "POST" }).catch(() => {});
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
            </button>
          )}
          {lastFiles.length > 0 && (
            <button
              type="button"
              onClick={handleDownloadZip}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5 text-blue-400" />
              Download Batch ZIP
            </button>
          )}
        </div>

        {progressLabel && (
          <div className="text-xs font-mono text-blue-400">{progressLabel}</div>
        )}

        {results.length > 0 && (
          <div className="flex flex-col gap-2.5 max-h-96 overflow-y-auto pr-1">
            {results.map((it) => (
              <div key={it.primary_file} className="rounded-xl bg-[var(--studio-panel-2)] border border-[var(--studio-border)] p-3 flex flex-col gap-2">
                <div className="flex justify-between gap-2 text-xs">
                  <strong className="break-all">{it.primary_file}</strong>
                  <span className="font-mono text-[var(--studio-muted)] shrink-0">{it.duration_sec}s (gen {formatDuration(it.elapsed_sec)})</span>
                </div>
                <div className="text-xs text-[var(--studio-muted)]">{it.text}</div>
                <StudioPlayer src={it.urls[it.primary_file]} />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--studio-border)]">
          <h2 className="text-base font-bold flex items-center gap-2">
            <FolderOpen className="w-4 h-4 text-blue-500" />
            Output Library (<code>outputs/</code>)
          </h2>
          <button
            type="button"
            onClick={() => onRefreshOutputs()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Refresh
          </button>
        </div>

        <div className="flex flex-col gap-2.5 max-h-[540px] overflow-y-auto pr-1">
          {!outputs.length ? (
            <div className="text-sm text-[var(--studio-muted)]">No generated voice notes yet.</div>
          ) : (
            outputs.map((f) => (
              <div key={f.name} className="rounded-xl bg-[var(--studio-panel-2)] border border-[var(--studio-border)] p-3 flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-xs break-all">{f.name}</strong>
                  <div className="flex gap-1.5">
                    <a
                      href={f.url}
                      download={f.name}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)]"
                    >
                      <Download className="w-3 h-3 text-blue-400" />
                      Download
                    </a>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!(await confirmAction(`Delete output file "${f.name}"?`))) return;
                        await api(`/api/outputs/${encodeURIComponent(f.name)}`, { method: "DELETE" });
                        showToast(`Deleted ${f.name}`);
                        await onRefreshOutputs();
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete
                    </button>
                  </div>
                </div>
                <div className="font-mono text-[11px] text-[var(--studio-muted)]">{f.size_kb} KB | {f.modified_at}</div>
                <StudioPlayer src={f.url} />
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
