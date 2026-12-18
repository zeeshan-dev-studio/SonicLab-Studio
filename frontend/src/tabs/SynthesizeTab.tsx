import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  AudioLines,
  Clock,
  Download,
  FolderOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Users,
  Volume2,
  Wand2,
} from "lucide-react";
import { api, formatDuration } from "../lib/api";
import { ControlHint } from "../components/ControlHint";
import { StudioPlayer, type LiveDspSettings } from "../components/StudioPlayer";
import { StudioSlider } from "../components/StudioSlider";
import type {
  AudioFileItem,
  BatchResponse,
  EngineId,
  GenHistoryItem,
  LanguageOption,
  StatusResponse,
  SynthesizeResponse,
  VoiceProfile,
} from "../types/studio";

type SynthMode = "single" | "batch" | "dialogue";

const SAMPLE_PRESETS: { label: string; text: string }[] = [
  {
    label: "Documentary Opening",
    text: "Forty miles beneath the Arctic ice sheet, <breath> an acoustic sensor recorded a rhythm no oceanographer expected to hear. Not the groan of shifting glaciers, but a steady, resonant pulse.",
  },
  {
    label: "Product Keynote",
    text: "Today we are introducing a faster, completely offline voice studio. Every model runs locally on your machine with zero cloud API keys.",
  },
  {
    label: "Podcast Banter",
    text: "Wait, did you actually test that on a laptop CPU? <laugh> Honestly, the latency was way lower than I expected.",
  },
  {
    label: "Dramatic Monologue",
    text: "We had one chance to get the signal through before the storm hit. <gasp> Everything depended on the next thirty seconds.",
  },
];

const VOCAL_CUES = ["<breath>", "<laugh>", "<gasp>", "<sigh>"];

const EMOTION_STYLES = [
  "Neutral",
  "Warm & Empathetic",
  "Joyful & Bright",
  "Calm & Authoritative",
  "Urgent & Intense",
  "Dramatic & Cinematic",
  "Whispered & Intimate",
];

interface TonePreset {
  name: string;
  emotion: string;
  intensity: number;
  mood: number;
  speed: number;
  pitch: number;
  warmth: number;
  crispness: number;
  reverb: number;
}

interface SynthesizeTabProps {
  profiles: VoiceProfile[];
  outputs: AudioFileItem[];
  status: StatusResponse | null;
  selectedProfile: string;
  onSelectProfile: (name: string) => void;
  history: GenHistoryItem[];
  onHistoryChange: (items: GenHistoryItem[]) => void;
  onGoProfiles: () => void;
  onGoModels: () => void;
  onRefreshOutputs: () => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
  confirmAction: (msg: string) => Promise<boolean>;
}

export function SynthesizeTab({
  profiles,
  outputs,
  status,
  selectedProfile,
  onSelectProfile,
  history,
  onHistoryChange,
  onGoProfiles,
  onGoModels,
  onRefreshOutputs,
  onRefreshStatus,
  showToast,
  confirmAction,
}: SynthesizeTabProps) {
  const [mode, setMode] = useState<SynthMode>("single");
  const [engine, setEngine] = useState<EngineId>("f5-tts");
  const [language, setLanguage] = useState("en");
  const [refText, setRefText] = useState("");
  const [voiceInstruct, setVoiceInstruct] = useState("");
  const [nfeStep, setNfeStep] = useState(24);
  const [cfgStrength, setCfgStrength] = useState(2.0);
  const [text, setText] = useState(SAMPLE_PRESETS[0].text);
  const [format, setFormat] = useState<"mp3" | "both" | "wav">("mp3");
  const [customFilename, setCustomFilename] = useState("");

  // Multi-speaker lines
  const [dialogueLines, setDialogueLines] = useState<{ profile_name: string; text: string }[]>([
    { profile_name: "", text: "Hey, welcome back to the studio!" },
    { profile_name: "", text: "Thanks! Excited to test multi-speaker dialogue today." },
  ]);

  // Right-panel Voice & Sound Controls
  const [emotion, setEmotion] = useState("Warm & Empathetic");
  const [intensity, setIntensity] = useState(70);
  const [mood, setMood] = useState(25);
  const [extraDirection, setExtraDirection] = useState("");
  const [speed, setSpeed] = useState(1.0);
  const [pitch, setPitch] = useState(0.0);
  const [temperature, setTemperature] = useState(0.7);
  const [repPenalty, setRepPenalty] = useState(5.0);
  const [warmthDb, setWarmthDb] = useState(0);
  const [crispnessDb, setCrispnessDb] = useState(0);
  const [reverbPct, setReverbPct] = useState(0);

  // Presets
  const [presetName, setPresetName] = useState("");
  const [savedPresets, setSavedPresets] = useState<TonePreset[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("vc_tone_presets") || "[]");
    } catch {
      return [];
    }
  });

  // Generation state
  const [generating, setGenerating] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [progressElapsed, setProgressElapsed] = useState(0);
  const [progressPct, setProgressPct] = useState(0);
  const [showProgress, setShowProgress] = useState(false);
  const [activeAudioUrl, setActiveAudioUrl] = useState<string | undefined>(undefined);
  const [lastZipFiles, setLastZipFiles] = useState<string[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const readyProfiles = useMemo(() => profiles.filter((p) => p.sample_count > 0), [profiles]);
  const effectiveProfile =
    selectedProfile && readyProfiles.some((p) => p.name === selectedProfile)
      ? selectedProfile
      : readyProfiles[0]?.name ?? "";

  const activeProfileObj = useMemo(
    () => readyProfiles.find((p) => p.name === effectiveProfile) || null,
    [readyProfiles, effectiveProfile]
  );

  // Auto-populate reference transcript from profile metadata when profile changes
  useEffect(() => {
    if (activeProfileObj?.transcript) {
      setRefText(activeProfileObj.transcript);
    }
  }, [activeProfileObj]);

  // Seed default dialogue speakers
  useEffect(() => {
    if (!readyProfiles.length) return;
    setDialogueLines((prev) =>
      prev.map((ln, idx) => ({
        ...ln,
        profile_name:
          ln.profile_name && readyProfiles.some((p) => p.name === ln.profile_name)
            ? ln.profile_name
            : readyProfiles[idx % readyProfiles.length].name,
      }))
    );
  }, [readyProfiles]);

  useEffect(() => {
    if (!activeAudioUrl && history[0]) {
      const h = history[0];
      setActiveAudioUrl(`${h.urls[h.primary_file]}?t=${h.ts}`);
    }
  }, [history, activeAudioUrl]);

  const activeTake = useMemo(() => {
    if (!activeAudioUrl) return undefined;
    const clean = activeAudioUrl.split("?")[0];
    return history.find((h) => Object.values(h.urls).some((u) => u === clean)) ?? history[0];
  }, [activeAudioUrl, history]);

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

  const wordCount = useMemo(() => {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const estSec = Math.max(1, Math.round((words / 2.6) / Math.max(0.6, speed)));
    return { words, estSec };
  }, [text, speed]);

  useEffect(() => {
    if (!generating) return;
    const t0 = performance.now();
    const tid = window.setInterval(() => {
      const elapsed = (performance.now() - t0) / 1000;
      setProgressElapsed(elapsed);
      setProgressPct(Math.min(96, 5 + 91 * (1 - Math.exp(-elapsed / 20))));
    }, 120);
    const pid = window.setInterval(async () => {
      try {
        const s = await api<StatusResponse>("/api/status");
        if (s.stage && s.stage !== "Idle") setProgressLabel(s.stage);
      } catch {
        // ignore
      }
    }, 900);
    return () => {
      clearInterval(tid);
      clearInterval(pid);
    };
  }, [generating]);

  const insertCue = (cue: string) => {
    const el = textAreaRef.current;
    if (!el) {
      setText((t) => `${t} ${cue}`.trim());
      return;
    }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = `${text.slice(0, start)}${cue} ${text.slice(end)}`;
    setText(next);
    setTimeout(() => {
      el.focus();
      const pos = start + cue.length + 1;
      el.setSelectionRange(pos, pos);
    }, 0);
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setShowProgress(true);
    setProgressElapsed(0);
    setProgressPct(5);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      if (mode === "dialogue") {
        const valid = dialogueLines.filter((l) => l.text.trim() && l.profile_name);
        if (!valid.length) return showToast("Add at least one speaker line.", true);
        setProgressLabel(`Synthesizing ${valid.length}-line multi-speaker dialogue...`);
        const res = await api<SynthesizeResponse>("/api/tts/dialogue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            lines: valid,
            engine: isVoiceDesign ? "f5-tts" : engine,
            language,
            speed,
            temperature,
            repetition_penalty: repPenalty,
            output_format: format,
          }),
        });
        setProgressPct(100);
        setProgressLabel(`Dialogue ready in ${formatDuration(res.elapsed_sec)} (${res.duration_sec}s)`);
        const entry: GenHistoryItem = {
          primary_file: res.primary_file,
          urls: res.urls,
          engine: res.engine,
          profile: "Multi-Speaker",
          speed: speed.toFixed(2),
          temperature: temperature.toFixed(2),
          repetition_penalty: repPenalty.toFixed(1),
          pitch: pitch.toFixed(1),
          duration_sec: res.duration_sec,
          elapsed_sec: res.elapsed_sec,
          textPreview: valid.map((v) => `${v.profile_name}: ${v.text}`).join(" | ").slice(0, 95),
          fullText: valid.map((v) => v.text).join(" "),
          segments: res.segments,
          ts: Date.now(),
        };
        onHistoryChange([entry, ...history].slice(0, 20));
        setActiveAudioUrl(`${res.urls[res.primary_file]}?t=${entry.ts}`);
        setLastZipFiles([res.primary_file]);
        await onRefreshOutputs();
        showToast(`Generated ${res.primary_file}`);
      } else if (mode === "batch") {
        const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
        if (!effectiveProfile) return showToast("Select a Voice Profile first.", true);
        if (!lines.length) return showToast("Enter at least one line in the script.", true);
        setProgressLabel(`Synthesizing ${lines.length} script clips...`);
        const res = await api<BatchResponse>("/api/tts/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            lines,
            profile_name: effectiveProfile,
            engine: isVoiceDesign ? "f5-tts" : engine,
            prefix: customFilename.trim() || "script_clip",
            language,
            speed,
            temperature,
            repetition_penalty: repPenalty,
            output_format: format,
          }),
        });
        setProgressPct(100);
        setProgressLabel(`Completed ${res.count} script clips`);
        const newEntries: GenHistoryItem[] = res.items.map((it) => ({
          primary_file: it.primary_file,
          urls: it.urls,
          engine: it.engine,
          profile: effectiveProfile,
          speed: speed.toFixed(2),
          temperature: temperature.toFixed(2),
          repetition_penalty: repPenalty.toFixed(1),
          pitch: pitch.toFixed(1),
          duration_sec: it.duration_sec,
          elapsed_sec: it.elapsed_sec,
          textPreview: it.text.slice(0, 90),
          ts: Date.now(),
        }));
        onHistoryChange([...newEntries.reverse(), ...history].slice(0, 20));
        if (newEntries[0]) setActiveAudioUrl(`${newEntries[0].urls[newEntries[0].primary_file]}?t=${newEntries[0].ts}`);
        setLastZipFiles(res.items.map((i) => i.primary_file));
        await onRefreshOutputs();
        showToast(`Generated ${res.count} clips.`);
      } else {
        const trimmed = text.trim();
        if (!isVoiceDesign && !effectiveProfile) return showToast("Select a Voice Profile first.", true);
        const builtInstruct = [
          voiceInstruct.trim(),
          emotion !== "Neutral" ? `${emotion} (${intensity}% intensity)` : "",
          extraDirection.trim(),
        ]
          .filter(Boolean)
          .join(", ");
        if (isVoiceDesign && !builtInstruct) {
          return showToast("Enter a Voice Design prompt or choose an Emotion Style.", true);
        }
        if (!trimmed) return showToast("Enter text to synthesize.", true);

        setProgressLabel(`Synthesizing with ${engine}...`);
        const res = await api<SynthesizeResponse>("/api/tts/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            text: trimmed,
            profile_name: isVoiceDesign ? "" : effectiveProfile,
            engine,
            ref_text: refText.trim(),
            voice_instruct: builtInstruct,
            nfe_step: nfeStep,
            cfg_strength: cfgStrength,
            output_name: customFilename.trim(),
            language,
            speed,
            temperature,
            repetition_penalty: repPenalty,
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
          profile: isVoiceDesign ? "VoiceDesign" : effectiveProfile,
          speed: speed.toFixed(2),
          temperature: temperature.toFixed(2),
          repetition_penalty: repPenalty.toFixed(1),
          pitch: pitch.toFixed(1),
          duration_sec: res.duration_sec,
          elapsed_sec: res.elapsed_sec,
          textPreview: trimmed.length > 90 ? `${trimmed.slice(0, 90)}...` : trimmed,
          fullText: trimmed,
          ts: Date.now(),
        };
        onHistoryChange([entry, ...history].slice(0, 20));
        setActiveAudioUrl(`${res.urls[res.primary_file]}?t=${entry.ts}`);
        setLastZipFiles((prev) => [res.primary_file, ...prev]);
        await onRefreshOutputs();
        await onRefreshStatus();
        showToast(`Generated ${res.primary_file}`);
      }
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

  const handleExportZip = async () => {
    const targetFiles = lastZipFiles.length ? lastZipFiles : history.map((h) => h.primary_file);
    if (!targetFiles.length) return showToast("No takes available to export.", true);
    try {
      const res = await fetch("/api/outputs/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(targetFiles),
      });
      if (!res.ok) throw new Error(`ZIP export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "soniclab_takes.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const liveDsp: LiveDspSettings = { warmthDb, crispnessDb, reverbPct };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      {/* LEFT WORKSPACE (7 cols on xl) */}
      <div className="xl:col-span-7 flex flex-col gap-4">
        {/* Profile & Model Quick Bar */}
        <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-4 shadow-sm flex flex-col gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {!isVoiceDesign && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="synth-prof" className="text-xs font-semibold text-[var(--studio-muted)]">Voice Profile</label>
                  <button type="button" onClick={onGoProfiles} className="text-[11px] font-semibold text-blue-400 hover:underline cursor-pointer">
                    + Clone Voice
                  </button>
                </div>
                <select
                  id="synth-prof"
                  value={effectiveProfile}
                  onChange={(e) => onSelectProfile(e.target.value)}
                  className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm truncate"
                >
                  {readyProfiles.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({p.sample_count} {p.sample_count === 1 ? "clip" : "clips"})
                    </option>
                  ))}
                </select>
                {activeProfileObj && (
                  <div className="text-[11px] text-[var(--studio-hint)] truncate">
                    {activeProfileObj.role || "Voice Profile"} {activeProfileObj.accent ? `• ${activeProfileObj.accent}` : ""}
                  </div>
                )}
              </div>
            )}

            <div className={`flex flex-col gap-1 ${isVoiceDesign ? "sm:col-span-2" : ""}`}>
              <div className="flex items-center justify-between">
                <label htmlFor="synth-eng" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--studio-muted)]">
                  Local AI Model
                  <ControlHint label="Local AI Model" text="Choose which offline AI voice engine generates speech. F5-TTS and Qwen3 Base clone a voice from your audio; VoiceDesign invents a voice from a text description." />
                </label>
                <button type="button" onClick={onGoModels} className="text-[11px] font-semibold text-blue-400 hover:underline cursor-pointer">
                  Manage Models
                </button>
              </div>
              <select
                id="synth-eng"
                value={engine}
                onChange={(e) => setEngine(e.target.value as EngineId)}
                className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm truncate"
              >
                <option value="f5-tts">F5-TTS (Best Native Accent)</option>
                <option value="qwen3-tts">Qwen3-TTS 0.6B (Fast Zero-Shot)</option>
                <option value="qwen3-tts-1.7b">Qwen3-TTS 1.7B (High-Fidelity)</option>
                <option value="qwen3-voicedesign">Qwen3-TTS 1.7B (VoiceDesign)</option>
              </select>
            </div>
          </div>

          {uncachedWarning && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {uncachedWarning}
              </span>
              <button
                type="button"
                onClick={onGoModels}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] text-[var(--studio-text)] cursor-pointer"
              >
                <Download className="w-3 h-3" /> Download in AI Models
              </button>
            </div>
          )}

          {/* Mode Pills + Sample Presets */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--studio-border)]">
            <div className="flex items-center gap-1.5">
              <div className="inline-flex p-0.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)]">
                {(
                  [
                    { id: "single", label: "Single Prompt" },
                    { id: "batch", label: "Long Script" },
                    { id: "dialogue", label: "Multi-Speaker" },
                  ] as { id: SynthMode; label: string }[]
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                      mode === m.id ? "bg-blue-600 text-white shadow-xs" : "text-[var(--studio-muted)] hover:text-[var(--studio-text)]"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <ControlHint label="Synthesis Mode" text="Single Prompt: one block of text. Long Script: splits long articles into sentences and stitches them. Multi-Speaker: lets different cloned voices hold a conversation." />
            </div>
            {mode !== "dialogue" && (
              <div className="flex flex-wrap gap-1.5">
                {SAMPLE_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setText(p.text)}
                    className="px-2 py-1 rounded-md text-[11px] font-medium bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] text-[var(--studio-muted)] hover:text-[var(--studio-text)] cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {isVoiceDesign && mode === "single" && (
            <div className="flex flex-col gap-1">
              <label htmlFor="vd-prompt" className="text-xs font-semibold text-[var(--studio-muted)]">Voice Design Description</label>
              <input
                id="vd-prompt"
                type="text"
                value={voiceInstruct}
                onChange={(e) => setVoiceInstruct(e.target.value)}
                placeholder="e.g. Warm, deep male narrator in his 30s with calm studio tone"
                className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
              />
            </div>
          )}

          {mode !== "dialogue" ? (
            <>
              <textarea
                ref={textAreaRef}
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !generating) {
                    e.preventDefault();
                    handleGenerate();
                  }
                }}
                placeholder={mode === "batch" ? "Enter one voice clip per line..." : "Type or paste script here... (Ctrl+Enter to generate)"}
                className="w-full px-3 py-2.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--studio-hint)]">Cues:</span>
                  {VOCAL_CUES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => insertCue(c)}
                      className="px-2 py-0.5 rounded font-mono text-[11px] bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-blue-500/40 text-[var(--studio-muted)] hover:text-[var(--studio-text)] cursor-pointer"
                    >
                      {c}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[11px] text-[var(--studio-hint)]">
                    {wordCount.words} words &bull; ~{wordCount.estSec}s
                  </span>
                  <button
                    type="button"
                    disabled={generating}
                    onClick={handleGenerate}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition cursor-pointer"
                  >
                    <Wand2 className="w-4 h-4" />
                    {generating ? "Generating..." : mode === "batch" ? "Generate Script" : "Generate Speech"}
                  </button>
                  {generating && (
                    <button
                      type="button"
                      onClick={async () => {
                        abortRef.current?.abort();
                        await fetch("/api/tts/cancel", { method: "POST" }).catch(() => {});
                      }}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
                    >
                      <Square className="w-3 h-3 fill-current" /> Stop
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2.5">
              {dialogueLines.map((ln, idx) => (
                <div key={idx} className="flex flex-wrap sm:flex-nowrap gap-2 items-center">
                  <select
                    value={ln.profile_name}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDialogueLines((prev) => prev.map((x, i) => (i === idx ? { ...x, profile_name: v } : x)));
                    }}
                    className="w-full sm:w-40 px-2.5 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
                  >
                    {readyProfiles.map((p) => (
                      <option key={p.name} value={p.name}>{p.name}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={ln.text}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDialogueLines((prev) => prev.map((x, i) => (i === idx ? { ...x, text: v } : x)));
                    }}
                    placeholder={`Line ${idx + 1}...`}
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setDialogueLines((prev) => prev.filter((_, i) => i !== idx))}
                    disabled={dialogueLines.length <= 1}
                    className="p-2 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 disabled:opacity-30 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setDialogueLines((prev) => [
                      ...prev,
                      { profile_name: readyProfiles[prev.length % Math.max(1, readyProfiles.length)]?.name || "", text: "" },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Speaker Line
                </button>
                <button
                  type="button"
                  disabled={generating}
                  onClick={handleGenerate}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white cursor-pointer"
                >
                  <Users className="w-4 h-4" />
                  {generating ? "Generating..." : "Generate Dialogue"}
                </button>
              </div>
            </div>
          )}

          {showProgress && (
            <div className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-2.5 flex flex-col gap-1.5">
              <div className="flex justify-between gap-2 text-xs">
                <span>{progressLabel}</span>
                <span className="font-mono text-[11px] text-blue-400">{formatDuration(progressElapsed)}</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-black/30 overflow-hidden">
                <div className="h-full bg-blue-500 transition-all duration-200" style={{ width: `${progressPct.toFixed(1)}%` }} />
              </div>
            </div>
          )}
        </div>

        {/* Audio Player & Live Shaping */}
        <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-4 shadow-sm flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-bold">
                <AudioLines className="w-4 h-4 text-blue-500" />
                Audio Player &amp; Live Shaping
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-blue-500/15 border border-blue-500/30 text-blue-400">
                <Clock className="w-3 h-3" />
                {generating
                  ? `Processing ${progressElapsed.toFixed(1)}s`
                  : history[0]?.elapsed_sec != null
                    ? `Processed in ${formatDuration(history[0].elapsed_sec)}`
                    : "Processing time: ready"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as "mp3" | "both" | "wav")}
                className="px-2.5 py-1 rounded-md bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
              >
                <option value="mp3">MP3 (192 kbps)</option>
                <option value="both">MP3 + WAV</option>
                <option value="wav">WAV (Lossless)</option>
              </select>
              {activeAudioUrl && (
                <a
                  href={activeAudioUrl}
                  download={history[0]?.primary_file || "voice_note.mp3"}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <Download className="w-3.5 h-3.5" /> Export
                </a>
              )}
            </div>
          </div>
          <StudioPlayer
            src={activeAudioUrl}
            showTransportExtras
            dsp={liveDsp}
            transcriptText={activeTake?.fullText}
            transcriptSegments={activeTake?.segments}
          />
        </div>

        {/* Saved Rendered Takes + Output Library */}
        <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-4 shadow-sm flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-sm font-bold">
              <FolderOpen className="w-4 h-4 text-blue-500" />
              Saved Rendered Takes ({outputs.length})
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={handleExportZip}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
              >
                <Archive className="w-3 h-3 text-blue-400" /> Export ZIP
              </button>
              <button
                type="button"
                onClick={() => onRefreshOutputs()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" /> Refresh
              </button>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onHistoryChange([]);
                    showToast("Cleared take history.");
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> Clear All
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 max-h-72 overflow-y-auto pr-1">
            {!outputs.length ? (
              <p className="text-xs text-[var(--studio-muted)]">No rendered takes yet. Generate speech above to preview and export.</p>
            ) : (
              outputs.map((f) => (
                <div key={f.name} className="rounded-lg bg-[var(--studio-panel-2)] border border-[var(--studio-border)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold truncate">{f.name}</div>
                    <div className="font-mono text-[11px] text-[var(--studio-hint)]">{f.size_kb} KB &bull; {f.modified_at}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveAudioUrl(`${f.url}?t=${Date.now()}`)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600/15 border border-blue-500/30 text-blue-400 font-semibold cursor-pointer"
                    >
                      <Volume2 className="w-3 h-3" /> Play
                    </button>
                    <a
                      href={f.url}
                      download={f.name}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--studio-panel)] border border-[var(--studio-border)] font-semibold"
                    >
                      <Download className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!(await confirmAction(`Delete output file "${f.name}"?`))) return;
                        await api(`/api/outputs/${encodeURIComponent(f.name)}`, { method: "DELETE" });
                        showToast(`Deleted ${f.name}`);
                        await onRefreshOutputs();
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* RIGHT COLUMN: VOICE & SOUND CONTROLS (5 cols on xl) */}
      <div className="xl:col-span-5 rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-sm flex flex-col gap-4">
        <div className="flex items-center justify-between pb-2.5 border-b border-[var(--studio-border)]">
          <h2 className="text-sm font-bold flex items-center gap-2">
            <Sliders className="w-4 h-4 text-blue-500" />
            Voice &amp; Sound Controls
          </h2>
          <button
            type="button"
            onClick={() => {
              setEmotion("Warm & Empathetic");
              setIntensity(70);
              setMood(25);
              setSpeed(1.0);
              setPitch(0.0);
              setWarmthDb(0);
              setCrispnessDb(0);
              setReverbPct(0);
              setExtraDirection("");
            }}
            className="inline-flex items-center gap-1 text-xs text-[var(--studio-muted)] hover:text-[var(--studio-text)] cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Reset
          </button>
        </div>

        {/* Save Tone & Accent Preset */}
        <div className="flex gap-2">
          <input
            type="text"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="Save tone & accent preset..."
            className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
          />
          <button
            type="button"
            onClick={() => {
              const nm = presetName.trim();
              if (!nm) return showToast("Enter a preset name first.", true);
              const next: TonePreset = {
                name: nm,
                emotion,
                intensity,
                mood,
                speed,
                pitch,
                warmth: warmthDb,
                crispness: crispnessDb,
                reverb: reverbPct,
              };
              const list = [next, ...savedPresets.filter((x) => x.name !== nm)];
              setSavedPresets(list);
              localStorage.setItem("vc_tone_presets", JSON.stringify(list));
              setPresetName("");
              showToast(`Saved preset "${nm}"`);
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" /> Save
          </button>
        </div>

        {savedPresets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {savedPresets.map((pr) => (
              <button
                key={pr.name}
                type="button"
                onClick={() => {
                  setEmotion(pr.emotion);
                  setIntensity(pr.intensity);
                  setMood(pr.mood);
                  setSpeed(pr.speed);
                  setPitch(pr.pitch);
                  setWarmthDb(pr.warmth);
                  setCrispnessDb(pr.crispness);
                  setReverbPct(pr.reverb);
                }}
                className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-blue-500/10 border border-blue-500/30 text-blue-400 cursor-pointer"
              >
                {pr.name}
              </button>
            ))}
          </div>
        )}

        {/* Emotion Style Pills */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold flex items-center gap-1.5 text-[var(--studio-muted)]">
              <Sparkles className="w-3.5 h-3.5 text-blue-400" /> Emotion Style
              <ControlHint label="Emotion Style" text="Sets the acting mood of the voice (such as Warm, Joyful, Calm, or Dramatic)." />
            </span>
            <span className="font-mono text-[11px] text-[var(--studio-hint)]">{intensity}% Intensity</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {EMOTION_STYLES.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => setEmotion(em)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium text-left border transition cursor-pointer ${
                  emotion === em
                    ? "bg-blue-600/15 border-blue-500/50 text-blue-400 font-semibold"
                    : "bg-[var(--studio-panel-2)] border-[var(--studio-border)] text-[var(--studio-muted)] hover:text-[var(--studio-text)]"
                }`}
              >
                {em}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <StudioSlider
            label="Intensity"
            valueDisplay={`${intensity}%`}
            value={intensity}
            min={10}
            max={100}
            step={5}
            onChange={(v) => setIntensity(Math.round(v))}
            tooltip="Controls how strong the selected emotion sounds. Lower is subtle and natural; higher is more expressive."
          />
          <StudioSlider
            label="Mood"
            valueDisplay={mood >= 0 ? `+${mood}%` : `${mood}%`}
            value={mood}
            min={-100}
            max={100}
            step={5}
            onChange={(v) => setMood(Math.round(v))}
            tooltip="Shifts delivery from somber and serious (-100%) to bright and uplifting (+100%)."
          />
        </div>

        {/* Engine-Specific Parameters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--studio-border)]">
          {!isF5 && (
            <div className="flex flex-col gap-1">
              <label htmlFor="ctrl-lang" className="text-xs font-semibold text-[var(--studio-muted)]">Language</label>
              <select
                id="ctrl-lang"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
              >
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>{l.name}</option>
                ))}
              </select>
            </div>
          )}
          {(isF5 || isQwenZeroShot) && (
            <div className={`flex flex-col gap-1 ${isF5 ? "sm:col-span-2" : ""}`}>
              <label htmlFor="ctrl-ref" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--studio-muted)]">
                Reference Transcript
                <ControlHint label="Reference Transcript" text="The exact words spoken in your voice sample. Filling this in helps the AI match pronunciation and speaking rhythm much more accurately." />
              </label>
              <input
                id="ctrl-ref"
                type="text"
                value={refText}
                onChange={(e) => setRefText(e.target.value)}
                placeholder="Auto-filled from profile or type spoken words..."
                className="px-2.5 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
              />
            </div>
          )}
          {isF5 && (
            <>
              <StudioSlider
                label="NFE Steps"
                valueDisplay={`${nfeStep}`}
                value={nfeStep}
                min={12}
                max={36}
                step={4}
                onChange={(v) => setNfeStep(Math.round(v))}
                tooltip="Quality vs. speed setting. Higher steps (24–32) produce cleaner, more natural speech; lower steps (12–16) generate faster."
                hint="Higher = cleaner quality, lower = faster render"
              />
              <StudioSlider
                label="CFG Strength"
                valueDisplay={cfgStrength.toFixed(1)}
                value={cfgStrength}
                min={0.5}
                max={4.0}
                step={0.1}
                onChange={setCfgStrength}
                tooltip="How strictly the AI follows your voice sample and text. Around 2.0 is balanced; very high values can sound over-processed."
                hint="How closely AI matches voice & text (2.0 balanced)"
              />
            </>
          )}
          {!isF5 && (
            <>
              <StudioSlider
                label="Tone Var"
                valueDisplay={temperature.toFixed(2)}
                value={temperature}
                min={0.1}
                max={1.0}
                step={0.05}
                onChange={setTemperature}
                tooltip="Controls expressiveness and randomness. Lower (0.3–0.5) is steady and predictable; higher (0.7–0.9) is more lively."
              />
              <StudioSlider
                label="Rep Penalty"
                valueDisplay={repPenalty.toFixed(1)}
                value={repPenalty}
                min={1.0}
                max={10.0}
                step={0.5}
                onChange={setRepPenalty}
                tooltip="Prevents the AI from repeating words or getting stuck on syllables. Keep around 1.5–2.5 for normal speech."
              />
            </>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="ctrl-dir" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--studio-muted)]">
            Extra Style Direction (Optional)
            <ControlHint label="Extra Style Direction" text="Add plain-English acting notes—for example: 'speak slowly and calmly', 'excited radio host', or 'soft pause between sentences'." />
          </label>
          <input
            id="ctrl-dir"
            type="text"
            value={extraDirection}
            onChange={(e) => setExtraDirection(e.target.value)}
            placeholder="e.g. Soft mid-sentence pause, close studio mic"
            className="px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
          />
        </div>

        {/* LIVE DSP FADERS */}
        <div className="flex flex-col gap-2.5 pt-2 border-t border-[var(--studio-border)]">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--studio-hint)]">
              Live DSP Faders
              <ControlHint label="Live DSP Faders" text="Real-time sound shaping applied immediately during playback—no need to re-generate speech." />
            </span>
            <span className="text-[11px] text-[var(--studio-hint)]">Adjusts audio live</span>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <StudioSlider
              label="Pitch"
              valueDisplay={`${pitch.toFixed(1)} st`}
              value={pitch}
              min={-6}
              max={6}
              step={0.5}
              onChange={setPitch}
              tooltip="Shifts voice tone deeper (negative) or higher (positive) in semitones."
            />
            <StudioSlider
              label="Speed"
              valueDisplay={`${speed.toFixed(2)}x`}
              value={speed}
              min={0.7}
              max={1.4}
              step={0.05}
              onChange={setSpeed}
              tooltip="Makes speaking pace slower (0.7x) or faster (1.4x)."
            />
            <StudioSlider
              label="Warmth (EQ)"
              valueDisplay={`${warmthDb > 0 ? `+${warmthDb}` : warmthDb} dB`}
              value={warmthDb}
              min={-6}
              max={8}
              step={1}
              onChange={(v) => setWarmthDb(Math.round(v))}
              tooltip="Boosts or reduces low bass body (~220 Hz) for a richer or lighter voice."
            />
            <StudioSlider
              label="Crispness (EQ)"
              valueDisplay={`${crispnessDb > 0 ? `+${crispnessDb}` : crispnessDb} dB`}
              value={crispnessDb}
              min={-6}
              max={8}
              step={1}
              onChange={(v) => setCrispnessDb(Math.round(v))}
              tooltip="Shapes high clarity (~4.2 kHz) to make words sharper or softer."
            />
            <StudioSlider
              label="Room Reverb (Live)"
              valueDisplay={`${reverbPct}%`}
              value={reverbPct}
              min={0}
              max={100}
              step={5}
              onChange={(v) => setReverbPct(Math.round(v))}
              tooltip="Adds subtle studio room echo so the voice sounds less dry and more natural."
              className="col-span-2"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="ctrl-outname" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--studio-muted)]">
            Output File Name (Optional)
            <ControlHint label="Output File Name" text="Give your saved audio file a custom name, or leave it blank to auto-name with the date and time." />
          </label>
          <input
            id="ctrl-outname"
            type="text"
            value={customFilename}
            onChange={(e) => setCustomFilename(e.target.value)}
            placeholder="Blank = auto-named with timestamp"
            className="px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
          />
        </div>
      </div>
    </div>
  );
}
