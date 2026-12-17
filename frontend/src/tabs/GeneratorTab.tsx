import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, AudioLines, Download, Square, Trash2, Volume2, Wand2 } from "lucide-react";
import { api, formatDateTimeStamp, formatDuration } from "../lib/api";
import { StudioPlayer } from "../components/StudioPlayer";
import type { EngineId, GenHistoryItem, LanguageOption, StatusResponse, SynthesizeResponse, VoiceProfile } from "../types/studio";

interface GeneratorTabProps {
  profiles: VoiceProfile[];
  status: StatusResponse | null;
  selectedProfile: string;
  onSelectProfile: (name: string) => void;
  genSpeed: number;
  setGenSpeed: (v: number) => void;
  genTemp: number;
  setGenTemp: (v: number) => void;
  genRep: number;
  setGenRep: (v: number) => void;
  history: GenHistoryItem[];
  onHistoryChange: (items: GenHistoryItem[]) => void;
  onGoModels: () => void;
  onRefreshOutputs: () => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
  confirmAction: (msg: string) => Promise<boolean>;
}

export function GeneratorTab({
  profiles,
  status,
  selectedProfile,
  onSelectProfile,
  genSpeed,
  setGenSpeed,
  genTemp,
  setGenTemp,
  genRep,
  setGenRep,
  history,
  onHistoryChange,
  onGoModels,
  onRefreshOutputs,
  onRefreshStatus,
  showToast,
  confirmAction,
}: GeneratorTabProps) {
  const [engine, setEngine] = useState<EngineId>("f5-tts");
  const [language, setLanguage] = useState("en");
  const [refText, setRefText] = useState("");
  const [voiceInstruct, setVoiceInstruct] = useState("");
  const [nfeStep, setNfeStep] = useState(24);
  const [cfgStrength, setCfgStrength] = useState(2.0);
  const [text, setText] = useState("Hey! This is my local voice clone speaking from SonicLab Studio.");
  const [pause, setPause] = useState(0.25);
  const [pitch, setPitch] = useState(0.0);
  const [format, setFormat] = useState<"mp3" | "both" | "wav">("mp3");
  const [customFilename, setCustomFilename] = useState("");

  const [generating, setGenerating] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [progressElapsed, setProgressElapsed] = useState(0);
  const [progressPct, setProgressPct] = useState(0);
  const [showProgress, setShowProgress] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const readyProfiles = useMemo(() => profiles.filter((p) => p.sample_count > 0), [profiles]);
  const effectiveProfile = selectedProfile && readyProfiles.some((p) => p.name === selectedProfile)
    ? selectedProfile
    : readyProfiles[0]?.name ?? "";

  const languages: LanguageOption[] = status?.languages || [{ code: "en", name: "English" }];

  const isF5 = engine === "f5-tts";
  const isQwenZeroShot = engine === "qwen3-tts" || engine === "qwen3-tts-1.7b";
  const isVoiceDesign = engine === "qwen3-voicedesign";

  const uncachedWarning = useMemo(() => {
    if (!status) return null;
    if (engine === "f5-tts" && !status.f5_cached) return "F5-TTS v1 Base (~1.40 GB) is not downloaded yet.";
    if (engine === "qwen3-tts" && !status.qwen3_cached) return "Qwen3-TTS 0.6B Base (~2.45 GB) is not downloaded yet.";
    if (engine === "qwen3-tts-1.7b" && !status.qwen3_17b_cached) return "Qwen3-TTS 1.7B Base (~4.30 GB) is not downloaded yet.";
    if (engine === "qwen3-voicedesign" && !status.qwen3_vd_cached) return "Qwen3-TTS 1.7B VoiceDesign (~4.30 GB) is not downloaded yet.";
    return null;
  }, [engine, status]);

  const filenamePreview = useMemo(() => {
    const prof = isVoiceDesign
      ? "voicedesign"
      : (effectiveProfile || "profile").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "voice";
    const spd = genSpeed.toFixed(2).replace(".", "-");
    const tmp = genTemp.toFixed(2).replace(".", "-");
    const rep = genRep.toFixed(1).replace(".", "-");
    const pau = pause.toFixed(2).replace(".", "-");
    const pit = pitch.toFixed(1).replace(".", "-");
    const cfg = cfgStrength.toFixed(1).replace(".", "-");
    const ext = format === "both" ? ".mp3 / .wav" : `.${format}`;
    let tag = "";
    if (engine === "f5-tts") tag = `f5_nfe${nfeStep}_spd${spd}_cfg${cfg}_p${pit}`;
    else if (engine === "qwen3-tts") tag = `qwen3_${language}_spd${spd}_tmp${tmp}_rep${rep}_pau${pau}_p${pit}`;
    else if (engine === "qwen3-tts-1.7b") tag = `qwen3_17b_${language}_spd${spd}_tmp${tmp}_rep${rep}_pau${pau}_p${pit}`;
    else tag = `qwen3_vd_${language}_spd${spd}_tmp${tmp}_rep${rep}_pau${pau}_p${pit}`;
    const custom = customFilename.trim().replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
    const stem = custom ? `${custom}_${prof}_${tag}` : `${prof}_${tag}_${formatDateTimeStamp()}`;
    return `${stem}${ext}`;
  }, [engine, isVoiceDesign, effectiveProfile, language, genSpeed, genTemp, genRep, pause, pitch, nfeStep, cfgStrength, format, customFilename]);

  useEffect(() => {
    if (!generating) return;
    const t0 = performance.now();
    const tid = window.setInterval(() => {
      const elapsed = (performance.now() - t0) / 1000;
      setProgressElapsed(elapsed);
      setProgressPct(Math.min(96, 5 + 91 * (1 - Math.exp(-elapsed / 22))));
    }, 120);
    const pid = window.setInterval(async () => {
      try {
        const s = await api<StatusResponse>("/api/status");
        if (s.stage && s.stage !== "Idle") setProgressLabel(s.stage);
      } catch {
        // ignore poll error
      }
    }, 900);
    return () => {
      clearInterval(tid);
      clearInterval(pid);
    };
  }, [generating]);

  const handleGenerate = async () => {
    const trimmed = text.trim();
    if (!isVoiceDesign && !effectiveProfile) return showToast("Create or select a voice profile first.", true);
    if (isVoiceDesign && !voiceInstruct.trim()) return showToast("Enter a Voice Design prompt describing the voice.", true);
    if (!trimmed) return showToast("Enter text to synthesize.", true);

    setGenerating(true);
    setShowProgress(true);
    setProgressElapsed(0);
    setProgressPct(5);
    setProgressLabel(`Starting ${engine}...`);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const res = await api<SynthesizeResponse>("/api/tts/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          text: trimmed,
          profile_name: isVoiceDesign ? "" : effectiveProfile,
          engine,
          ref_text: refText.trim(),
          voice_instruct: voiceInstruct.trim(),
          nfe_step: nfeStep,
          cfg_strength: cfgStrength,
          output_name: customFilename.trim(),
          language,
          speed: genSpeed,
          temperature: genTemp,
          repetition_penalty: genRep,
          pause_between_sentences: pause,
          pitch_semitones: pitch,
          output_format: format,
        }),
      });
      setProgressPct(100);
      setProgressLabel(`Done in ${formatDuration(res.elapsed_sec)} (${res.duration_sec}s audio)`);
      const entry: GenHistoryItem = {
        primary_file: res.primary_file,
        urls: res.urls,
        engine: res.engine || engine,
        profile: isVoiceDesign ? "voicedesign" : effectiveProfile,
        speed: genSpeed.toFixed(2),
        temperature: genTemp.toFixed(2),
        repetition_penalty: genRep.toFixed(1),
        pitch: pitch.toFixed(1),
        duration_sec: res.duration_sec,
        elapsed_sec: res.elapsed_sec,
        textPreview: trimmed.length > 90 ? `${trimmed.slice(0, 90)}...` : trimmed,
        ts: Date.now(),
      };
      onHistoryChange([entry, ...history].slice(0, 20));
      await onRefreshOutputs();
      await onRefreshStatus();
      showToast(`Generated ${res.primary_file}`);
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setProgressPct(0);
        setProgressLabel("Generation stopped");
        showToast("Generation stopped.");
      } else {
        setProgressPct(0);
        setProgressLabel("Generation failed");
        showToast((err as Error).message, true);
      }
    } finally {
      abortRef.current = null;
      setGenerating(false);
    }
  };

  const deleteTake = async (idx: number) => {
    const item = history[idx];
    if (!item) return;
    if (!(await confirmAction(`Delete "${item.primary_file}" and its files?`))) return;
    for (const fname of Object.keys(item.urls || {})) {
      try {
        await api(`/api/outputs/${encodeURIComponent(fname)}`, { method: "DELETE" });
      } catch {
        // ignore
      }
    }
    const next = history.filter((_, i) => i !== idx);
    onHistoryChange(next);
    await onRefreshOutputs();
    await onRefreshStatus();
    showToast(`Deleted ${item.primary_file}`);
  };

  const latest = history[0] || null;
  const previous = history.slice(1);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <h2 className="text-base font-bold pb-2.5 border-b border-[var(--studio-border)] flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-blue-500" />
          Synthesize Voice Note
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="flex flex-col gap-1">
            <label htmlFor="gen-eng" className="text-xs font-semibold text-[var(--studio-muted)]">Cloning Engine</label>
            <select
              id="gen-eng"
              value={engine}
              onChange={(e) => setEngine(e.target.value as EngineId)}
              className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm truncate"
            >
              <option value="f5-tts">F5-TTS (Best Native Accent)</option>
              <option value="qwen3-tts">Qwen3-TTS 0.6B (Fast Zero-Shot)</option>
              <option value="qwen3-tts-1.7b">Qwen3-TTS 1.7B (High-Fidelity)</option>
              <option value="qwen3-voicedesign">Qwen3-TTS 1.7B (VoiceDesign)</option>
            </select>
            <span className="text-[11px] text-[var(--studio-hint)]">F5-TTS &amp; Qwen3 Base use profile samples; VoiceDesign uses a text prompt.</span>
          </div>

          {!isVoiceDesign && (
            <div className="flex flex-col gap-1">
              <label htmlFor="gen-prof" className="text-xs font-semibold text-[var(--studio-muted)]">Voice Profile</label>
              <select
                id="gen-prof"
                value={effectiveProfile}
                onChange={(e) => onSelectProfile(e.target.value)}
                className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
              >
                {readyProfiles.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name} ({p.sample_count} {p.sample_count === 1 ? "sample" : "samples"})
                  </option>
                ))}
              </select>
            </div>
          )}

          {!isF5 && (
            <div className="flex flex-col gap-1">
              <label htmlFor="gen-lang" className="text-xs font-semibold text-[var(--studio-muted)]">Language</label>
              <select
                id="gen-lang"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
              >
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>{l.name} ({l.code})</option>
                ))}
              </select>
            </div>
          )}
        </div>

        {uncachedWarning && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs">
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              {uncachedWarning}
            </span>
            <button
              type="button"
              onClick={onGoModels}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] text-[var(--studio-text)] cursor-pointer"
            >
              <Download className="w-3 h-3" />
              Download in AI Models &rarr;
            </button>
          </div>
        )}

        {isVoiceDesign && (
          <div className="flex flex-col gap-1">
            <label htmlFor="gen-vd-prompt" className="text-xs font-semibold text-[var(--studio-muted)]">
              Voice Design Prompt (describe the voice)
            </label>
            <textarea
              id="gen-vd-prompt"
              rows={2}
              value={voiceInstruct}
              onChange={(e) => setVoiceInstruct(e.target.value)}
              placeholder="e.g. Warm, deep male narrator in his 30s with a calm, articulate studio voice and steady pacing."
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            />
          </div>
        )}

        {(isF5 || isQwenZeroShot) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="flex flex-col gap-1 sm:col-span-2">
              <label htmlFor="gen-ref" className="text-xs font-semibold text-[var(--studio-muted)]">Reference Audio Transcript (optional)</label>
              <input
                id="gen-ref"
                type="text"
                value={refText}
                onChange={(e) => setRefText(e.target.value)}
                placeholder="Words spoken in reference sample..."
                className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
              />
            </div>
            {isF5 && (
              <>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-semibold text-[var(--studio-muted)]">
                    Quality Steps (NFE): <span className="font-mono text-[var(--studio-text)]">{nfeStep}</span>
                  </label>
                  <input type="range" min={12} max={36} step={4} value={nfeStep} onChange={(e) => setNfeStep(parseInt(e.target.value, 10))} className="studio-range" />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-semibold text-[var(--studio-muted)]">
                    CFG Strength: <span className="font-mono text-[var(--studio-text)]">{cfgStrength.toFixed(1)}</span>
                  </label>
                  <input type="range" min={0.5} max={4.0} step={0.1} value={cfgStrength} onChange={(e) => setCfgStrength(parseFloat(e.target.value))} className="studio-range" />
                </div>
              </>
            )}
          </div>
        )}

        <div className="flex flex-col gap-1">
          <label htmlFor="gen-text" className="text-xs font-semibold text-[var(--studio-muted)]">Text to Speak</label>
          <textarea
            id="gen-text"
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !generating) {
                e.preventDefault();
                handleGenerate();
              }
            }}
            placeholder="Type or paste any script here... (Ctrl+Enter to generate)"
            className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
          />
          <div className="font-mono text-[11px] text-[var(--studio-hint)]">{text.length} characters</div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold text-[var(--studio-muted)]">
              Speed: <span className="font-mono text-[var(--studio-text)]">{genSpeed.toFixed(2)}x</span>
            </label>
            <input type="range" min={0.7} max={1.4} step={0.05} value={genSpeed} onChange={(e) => setGenSpeed(parseFloat(e.target.value))} className="studio-range" />
          </div>
          {!isF5 && (
            <>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-[var(--studio-muted)]">
                  Tone Var (Temp): <span className="font-mono text-[var(--studio-text)]">{genTemp.toFixed(2)}</span>
                </label>
                <input type="range" min={0.1} max={1.0} step={0.05} value={genTemp} onChange={(e) => setGenTemp(parseFloat(e.target.value))} className="studio-range" />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-[var(--studio-muted)]">
                  Repetition Penalty: <span className="font-mono text-[var(--studio-text)]">{genRep.toFixed(1)}</span>
                </label>
                <input type="range" min={1.0} max={10.0} step={0.5} value={genRep} onChange={(e) => setGenRep(parseFloat(e.target.value))} className="studio-range" />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-[var(--studio-muted)]">
                  Sentence Pause: <span className="font-mono text-[var(--studio-text)]">{pause.toFixed(2)}s</span>
                </label>
                <input type="range" min={0.0} max={1.0} step={0.05} value={pause} onChange={(e) => setPause(parseFloat(e.target.value))} className="studio-range" />
              </div>
            </>
          )}
          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold text-[var(--studio-muted)]">
              Output Pitch: <span className="font-mono text-[var(--studio-text)]">{pitch.toFixed(1)} st</span>
            </label>
            <input type="range" min={-6} max={6} step={0.5} value={pitch} onChange={(e) => setPitch(parseFloat(e.target.value))} className="studio-range" />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="gen-fmt" className="text-xs font-semibold text-[var(--studio-muted)]">Format</label>
            <select
              id="gen-fmt"
              value={format}
              onChange={(e) => setFormat(e.target.value as "mp3" | "both" | "wav")}
              className="px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            >
              <option value="mp3">MP3 only</option>
              <option value="both">MP3 + WAV</option>
              <option value="wav">WAV only</option>
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="gen-fn" className="text-xs font-semibold text-[var(--studio-muted)]">Output File Name (optional)</label>
          <input
            id="gen-fn"
            type="text"
            value={customFilename}
            onChange={(e) => setCustomFilename(e.target.value)}
            placeholder="Leave blank for auto-named file with timestamp"
            className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
          />
          <span className="text-[11px] text-[var(--studio-hint)]">
            Preview: <code className="[overflow-wrap:anywhere]">{filenamePreview}</code>
          </span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            disabled={generating}
            onClick={handleGenerate}
            className="flex-1 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition cursor-pointer inline-flex items-center justify-center gap-2"
          >
            <Wand2 className="w-4 h-4" />
            {generating ? "Generating Voice Note..." : "Generate Voice Note"}
          </button>
          {generating && (
            <button
              type="button"
              onClick={async () => {
                abortRef.current?.abort();
                await fetch("/api/tts/cancel", { method: "POST" }).catch(() => {});
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
            </button>
          )}
        </div>

        {showProgress && (
          <div className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-3 flex flex-col gap-2">
            <div className="flex justify-between gap-2 text-xs">
              <span>{progressLabel}</span>
              <span className="px-2 py-0.5 rounded font-mono text-[11px] bg-blue-500/15 text-blue-400">
                {formatDuration(progressElapsed)}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-black/30 overflow-hidden">
              <div className="h-full bg-blue-500 transition-all duration-200" style={{ width: `${progressPct.toFixed(1)}%` }} />
            </div>
          </div>
        )}
      </div>

      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--studio-border)]">
          <h2 className="text-base font-bold flex items-center gap-2">
            <AudioLines className="w-4 h-4 text-blue-500" />
            Generated Results &amp; Comparison
          </h2>
          {previous.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onHistoryChange(history.slice(0, 1));
                showToast("Cleared previous comparison takes.");
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Clear History
            </button>
          )}
        </div>

        {!latest ? (
          <p className="text-sm text-[var(--studio-muted)]">Generate a voice note to preview, compare takes, and download here.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded-md font-mono text-[11px] bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                Latest Take (#{history.length}): {latest.primary_file}
              </span>
              <span className="text-xs text-[var(--studio-muted)]">
                Engine: {latest.engine} | Audio: {latest.duration_sec}s | Speed: {latest.speed}x | Generated in {formatDuration(latest.elapsed_sec)}
              </span>
            </div>
            <div className="text-xs text-[var(--studio-muted)]">{latest.textPreview}</div>
            <StudioPlayer src={`${latest.urls[latest.primary_file]}?t=${latest.ts}`} />
            <div className="flex flex-wrap gap-2">
              {Object.entries(latest.urls).map(([fname, url]) => (
                <a
                  key={fname}
                  href={url}
                  download={fname}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)]"
                >
                  <Download className="w-3.5 h-3.5 text-blue-400" />
                  Download {fname}
                </a>
              ))}
              <button
                type="button"
                onClick={() => deleteTake(0)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            </div>
          </div>
        )}

        {previous.length > 0 && (
          <div className="flex flex-col gap-2.5 pt-2 border-t border-[var(--studio-border)]">
            <strong className="text-xs text-[var(--studio-muted)]">Previous Takes (Compare)</strong>
            <div className="flex flex-col gap-2.5 max-h-[420px] overflow-y-auto pr-1">
              {previous.map((item, idx) => {
                const takeNum = history.length - 1 - idx;
                return (
                  <div key={`${item.primary_file}-${item.ts}`} className="rounded-xl bg-[var(--studio-panel-2)] border border-[var(--studio-border)] p-3 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <strong className="break-all">Take #{takeNum}: {item.primary_file}</strong>
                      <div className="flex gap-1.5">
                        {Object.entries(item.urls).map(([fn, u]) => (
                          <a key={fn} href={u} download={fn} className="px-2 py-1 rounded bg-[var(--studio-panel)] border border-[var(--studio-border)] text-[11px] font-semibold">
                            {fn.split(".").pop()?.toUpperCase()}
                          </a>
                        ))}
                        <button
                          type="button"
                          onClick={() => deleteTake(idx + 1)}
                          className="px-2 py-1 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-[11px] font-semibold cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="px-2 py-0.5 rounded font-mono text-[10px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Engine: {item.engine}</span>
                      <span className="px-2 py-0.5 rounded font-mono text-[10px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Profile: {item.profile}</span>
                      <span className="px-2 py-0.5 rounded font-mono text-[10px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Speed: {item.speed}x</span>
                      <span className="px-2 py-0.5 rounded font-mono text-[10px] bg-[var(--studio-well)] border border-[var(--studio-border)] text-[var(--studio-muted)]">Audio: {item.duration_sec}s</span>
                    </div>
                    <div className="text-xs text-[var(--studio-muted)]">{item.textPreview}</div>
                    <StudioPlayer src={`${item.urls[item.primary_file]}?t=${item.ts}`} />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
