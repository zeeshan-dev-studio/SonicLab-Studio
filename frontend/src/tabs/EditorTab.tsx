import { useEffect, useRef, useState } from "react";
import { ArrowRight, AudioWaveform, Clock, Download, Film, Mic, Play, Plus, RefreshCw, RotateCcw, Scissors, SlidersHorizontal, Square, Trash2, Upload, Wand2, X } from "lucide-react";
import { api, formatDateTimeStamp } from "../lib/api";
import { ControlHint } from "../components/ControlHint";
import { StudioSlider } from "../components/StudioSlider";
import { useElapsedTimer } from "../lib/useElapsedTimer";
import { StudioPlayer } from "../components/StudioPlayer";
import { WaveformCanvas } from "../components/WaveformCanvas";
import type { AudioFileItem, InspectResult, VoiceProfile } from "../types/studio";

interface EditorTabProps {
  profiles: VoiceProfile[];
  rawFiles: AudioFileItem[];
  cleanedFiles: AudioFileItem[];
  selectedRawFile: string;
  onSelectRawFile: (name: string) => void;
  selectedProfile: string;
  onSelectProfile: (name: string) => void;
  onGoProfiles: () => void;
  onGoVideo: () => void;
  onUseInGenerator: (profile: string) => void;
  onRefreshAll: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
  confirmAction: (msg: string) => Promise<boolean>;
}

export function EditorTab({
  profiles,
  rawFiles,
  cleanedFiles,
  selectedRawFile,
  onSelectRawFile,
  selectedProfile,
  onSelectProfile,
  onGoProfiles,
  onGoVideo,
  onUseInGenerator,
  onRefreshAll,
  showToast,
  confirmAction,
}: EditorTabProps) {
  const [rawInspect, setRawInspect] = useState<InspectResult | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);
  const [cleanedResult, setCleanedResult] = useState<InspectResult | null>(null);
  const [selectedCleanedFile, setSelectedCleanedFile] = useState("");
  const [cropPreviewStop, setCropPreviewStop] = useState<number | null>(null);

  // Edit controls
  const [startSec, setStartSec] = useState("0");
  const [endSec, setEndSec] = useState("");
  const [denoise, setDenoise] = useState(0.75);
  const [silenceDb, setSilenceDb] = useState(28);
  const [speed, setSpeed] = useState(1.0);
  const [pitch, setPitch] = useState(0.0);
  const [highpassHz, setHighpassHz] = useState(80);
  const [outputName, setOutputName] = useState("reference_cleaned");
  const [chkHighpass, setChkHighpass] = useState(true);
  const [chkLowpass, setChkLowpass] = useState(false);
  const [chkDenoise, setChkDenoise] = useState(true);
  const [chkSilence, setChkSilence] = useState(true);
  const [processing, setProcessing] = useState(false);
  const editTimer = useElapsedTimer();
  const [cropping, setCropping] = useState(false);

  // Mic recording
  const [recording, setRecording] = useState(false);
  const [micSeconds, setMicSeconds] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const discardRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const rawAudioRef = useRef<HTMLAudioElement | null>(null);
  const cleanedAudioRef = useRef<HTMLAudioElement | null>(null);

  const effectiveProfile = selectedProfile && profiles.some((p) => p.name === selectedProfile)
    ? selectedProfile
    : profiles[0]?.name ?? "";

  const inspectFile = async (filename: string) => {
    if (!filename) {
      setRawInspect(null);
      return;
    }
    setLoadingRaw(true);
    try {
      const stem = filename.replace(/\.[^.]+$/, "");
      setOutputName(`${stem}_cleaned`);
      const data = await api<InspectResult>(`/api/audio/inspect/${encodeURIComponent(filename)}`);
      setRawInspect(data);
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      setLoadingRaw(false);
    }
  };

  useEffect(() => {
    if (selectedRawFile) {
      inspectFile(selectedRawFile);
    } else {
      setRawInspect(null);
    }
  }, [selectedRawFile]);

  const stopMicMeter = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
  };

  const toggleRecording = async () => {
    if (recording && recorderRef.current) {
      discardRef.current = false;
      recorderRef.current.stop();
      if (timerRef.current) clearInterval(timerRef.current);
      stopMicMeter();
      setRecording(false);
      return;
    }
    if (!effectiveProfile) return showToast("Create or select a Voice Profile first before recording.", true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunksRef.current = [];
      discardRef.current = false;
      const rec = new MediaRecorder(stream);
      recorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data.size) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (discardRef.current) {
          chunksRef.current = [];
          return;
        }
        try {
          const blob = new Blob(chunksRef.current, { type: "audio/webm" });
          const form = new FormData();
          form.append("file", blob, `mic_${formatDateTimeStamp()}.webm`);
          form.append("profile_name", effectiveProfile);
          const res = await api<{ filename: string }>("/api/audio/upload", { method: "POST", body: form });
          showToast(`Saved mic recording: ${res.filename} under "${effectiveProfile}"`);
          await onRefreshAll();
          onSelectRawFile(res.filename);
        } catch (err) {
          showToast((err as Error).message, true);
        }
      };

      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        audioCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const buf = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteTimeDomainData(buf);
          let peak = 0;
          for (let i = 0; i < buf.length; i += 1) {
            const v = Math.abs(buf[i] - 128) / 128;
            if (v > peak) peak = v;
          }
          setMicLevel(Math.min(100, Math.round(peak * 180)));
          rafRef.current = requestAnimationFrame(tick);
        };
        tick();
      }

      rec.start();
      setMicSeconds(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => setMicSeconds((s) => s + 1), 1000);
    } catch (err) {
      showToast(`Microphone error: ${(err as Error).message}`, true);
    }
  };

  const handleUploadAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!effectiveProfile) {
      e.target.value = "";
      return showToast("Create or select a Voice Profile first before uploading audio.", true);
    }
    const file = e.target.files?.[0];
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    form.append("profile_name", effectiveProfile);
    try {
      const res = await api<{ filename: string }>("/api/audio/upload", { method: "POST", body: form });
      showToast(`Uploaded ${res.filename} for profile "${effectiveProfile}"`);
      await onRefreshAll();
      onSelectRawFile(res.filename);
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      e.target.value = "";
    }
  };

  const handleCropOnly = async () => {
    if (!selectedRawFile) return showToast("Select or upload a raw audio file first.", true);
    const s = parseFloat(startSec) || 0;
    if (endSec.trim() && parseFloat(endSec) <= s) {
      return showToast("End (sec) must be greater than Start (sec).", true);
    }
    setCropping(true);
    try {
      const res = await api<InspectResult>("/api/audio/crop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: selectedRawFile,
          start_sec: s,
          end_sec: endSec.trim() ? parseFloat(endSec) : null,
          output_name: outputName || "",
          profile_name: effectiveProfile,
          save_to_profile: Boolean(effectiveProfile),
        }),
      });
      setCleanedResult(res);
      setSelectedCleanedFile(res.filename);
      await onRefreshAll();
      showToast(`Cropped audio saved: ${res.filename}`);
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      setCropping(false);
    }
  };

  const handleApplyEdits = async () => {
    if (!effectiveProfile) return showToast("Create or select a Voice Profile first.", true);
    if (!selectedRawFile) return showToast("Select or upload a raw audio file first.", true);
    const s = parseFloat(startSec) || 0;
    if (endSec.trim() && parseFloat(endSec) <= s) {
      return showToast("End (sec) must be greater than Start (sec).", true);
    }
    setProcessing(true);
    editTimer.startTimer();
    try {
      const res = await api<InspectResult>("/api/audio/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: selectedRawFile,
          profile_name: effectiveProfile,
          output_name: outputName || "reference_cleaned",
          start_sec: s,
          end_sec: endSec.trim() ? parseFloat(endSec) : null,
          apply_highpass: chkHighpass,
          highpass_hz: highpassHz || 80,
          apply_lowpass: chkLowpass,
          apply_denoise: chkDenoise,
          denoise_strength: denoise,
          remove_silence: chkSilence,
          silence_top_db: silenceDb,
          speed_factor: speed,
          pitch_semitones: pitch,
        }),
      });
      setCleanedResult(res);
      setSelectedCleanedFile(res.filename);
      await onRefreshAll();
      showToast(
        res.added_to_profile
          ? `Saved "${res.added_to_profile.sample}" to profile "${res.added_to_profile.profile}"`
          : `Saved cleaned sample: ${res.filename}`
      );
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      editTimer.stopTimer();
      setProcessing(false);
    }
  };

  const rawDur = rawInspect?.stats.duration_sec || 0;
  const numStart = Math.max(0, parseFloat(startSec) || 0);
  const numEnd = endSec.trim() ? Math.min(rawDur, parseFloat(endSec)) : rawDur;
  const hasCrop = rawDur > 0 && (numStart > 0 || (endSec.trim() !== "" && numEnd < rawDur));

  const effectiveCleaned = selectedCleanedFile && cleanedFiles.some((f) => f.name === selectedCleanedFile)
    ? selectedCleanedFile
    : cleanedFiles[0]?.name ?? "";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <h2 className="text-base font-bold pb-2.5 border-b border-[var(--studio-border)] flex items-center gap-2">
          <AudioWaveform className="w-4 h-4 text-blue-500" />
          Source Audio
        </h2>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="editor-profile" className="text-xs font-semibold text-[var(--studio-muted)]">
            Target Voice Profile (required before recording/uploading)
          </label>
          <div className="flex gap-2">
            <select
              id="editor-profile"
              value={effectiveProfile}
              onChange={(e) => onSelectProfile(e.target.value)}
              className="flex-1 px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            >
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>{p.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={onGoProfiles}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New Profile
            </button>
          </div>
          <span className="text-[11px] text-[var(--studio-hint)]">
            {profiles.length > 0
              ? "Recordings and cleaned WAVs are saved under the selected profile."
              : "No profiles yet — click '+ New Profile' to create one first."}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] transition ${
              profiles.length === 0 ? "opacity-40 pointer-events-none" : "hover:border-[var(--studio-border-strong)] cursor-pointer"
            }`}
          >
            <Upload className="w-3.5 h-3.5 text-blue-400" />
            Upload Audio (.mp3, .m4a, .wav...)
            <input type="file" accept="audio/*" disabled={profiles.length === 0} onChange={handleUploadAudio} className="sr-only" />
          </label>
          <button
            type="button"
            disabled={profiles.length === 0}
            onClick={toggleRecording}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border transition cursor-pointer disabled:opacity-40 ${
              recording
                ? "bg-red-500/15 border-red-500/40 text-red-400"
                : "bg-[var(--studio-panel-2)] border-[var(--studio-border)] hover:border-[var(--studio-border-strong)]"
            }`}
          >
            {recording ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-3.5 h-3.5 text-red-400" />}
            {recording ? "Stop & Save" : "Record Microphone"}
          </button>
          {recording && (
            <button
              type="button"
              onClick={() => {
                if (recorderRef.current) {
                  discardRef.current = true;
                  recorderRef.current.stop();
                  if (timerRef.current) clearInterval(timerRef.current);
                  stopMicMeter();
                  setRecording(false);
                  showToast("Microphone recording discarded.");
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Discard
            </button>
          )}
          {recording && <span className="font-mono text-xs text-blue-400">{micSeconds}s</span>}
        </div>

        {recording && (
          <div className="flex items-center gap-2.5">
            <span className="text-[11px] text-[var(--studio-muted)]">Mic Input</span>
            <div className="flex-1 h-1.5 rounded-full bg-[var(--studio-canvas)] border border-[var(--studio-border)] overflow-hidden">
              <div className="h-full bg-gradient-to-r from-emerald-400 via-blue-500 to-red-500 transition-all duration-75" style={{ width: `${micLevel}%` }} />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--studio-border)]">
          <span className="text-xs text-[var(--studio-muted)]">
            Have a video file (<code>.mp4</code>, <code>.mkv</code>, <code>.mov</code>)?
          </span>
          <button
            type="button"
            onClick={onGoVideo}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
          >
            <Film className="w-3.5 h-3.5 text-blue-400" />
            Open Video &rarr; Audio Extractor
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="raw-select" className="text-xs font-semibold text-[var(--studio-muted)]">
            Select Raw File (<code>audio_raw/</code>)
          </label>
          <div className="flex flex-wrap sm:flex-nowrap gap-2">
            <select
              id="raw-select"
              value={selectedRawFile}
              onChange={(e) => onSelectRawFile(e.target.value)}
              className="w-full sm:flex-1 min-w-0 px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm truncate"
            >
              {rawFiles.map((f) => (
                <option key={f.name} value={f.name}>{f.name} ({f.size_kb} KB)</option>
              ))}
            </select>
            <button
              type="button"
              disabled={loadingRaw || !selectedRawFile}
              onClick={() => inspectFile(selectedRawFile)}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingRaw ? "animate-spin" : ""}`} />
              {loadingRaw ? "Loading..." : "Load"}
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!selectedRawFile) return showToast("No recording selected to delete.", true);
                if (!(await confirmAction(`Delete raw recording "${selectedRawFile}"?`))) return;
                await api(`/api/audio/raw/${encodeURIComponent(selectedRawFile)}`, { method: "DELETE" });
                showToast(`Deleted recording: ${selectedRawFile}`);
                await onRefreshAll();
              }}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-[var(--studio-well)] border border-[var(--studio-border)] p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>Original Waveform <span className="text-[11px] text-[var(--studio-hint)]">(drag to crop, click to seek)</span></span>
            <span className="font-mono text-[var(--studio-muted)]">
              {rawInspect ? `${rawInspect.stats.duration_sec}s | ${rawInspect.stats.sample_rate} Hz | Peak ${rawInspect.stats.peak_dbfs} dBFS` : "No file loaded"}
            </span>
          </div>
          <WaveformCanvas
            peaks={rawInspect?.peaks || []}
            color="#3b82f6"
            durationSec={rawDur}
            cropStart={numStart}
            cropEnd={endSec.trim() ? numEnd : null}
            enableCropDrag
            onSeek={(sec) => {
              if (rawAudioRef.current) rawAudioRef.current.currentTime = sec;
            }}
            onCropChange={(s, e) => {
              setStartSec(String(s));
              setEndSec(String(e));
            }}
            title="Drag to select crop region, or click to seek"
          />
          <StudioPlayer
            src={rawInspect ? `${rawInspect.url}?t=${Date.now()}` : undefined}
            audioRef={rawAudioRef}
            stopAtSec={cropPreviewStop}
            onStopAtReached={() => setCropPreviewStop(null)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--studio-border)]">
            <span className="font-mono text-[11px] text-[var(--studio-muted)]">
              {hasCrop && numEnd > numStart
                ? `Crop: ${numStart.toFixed(1)}s – ${numEnd.toFixed(1)}s (${(numEnd - numStart).toFixed(1)}s)`
                : rawDur > 0
                  ? `Selection: Full audio (${rawDur.toFixed(1)}s)`
                  : "Selection: Full audio"}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const p = rawAudioRef.current;
                  if (!p || !rawInspect) return showToast("Load a raw audio file first.", true);
                  const eVal = endSec.trim() ? parseFloat(endSec) : null;
                  if (eVal !== null && eVal <= numStart) return showToast("End (sec) must be greater than Start (sec).", true);
                  setCropPreviewStop(eVal);
                  p.currentTime = numStart;
                  p.play().catch(() => {});
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
              >
                <Play className="w-3 h-3 fill-current" />
                Preview Crop
              </button>
              <button
                type="button"
                onClick={() => {
                  setStartSec("0");
                  setEndSec("");
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Clear
              </button>
              <button
                type="button"
                disabled={cropping}
                onClick={handleCropOnly}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
              >
                <Scissors className="w-3 h-3" />
                {cropping ? "Cropping..." : "Crop Only (No Filters)"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <h2 className="text-base font-bold pb-2.5 border-b border-[var(--studio-border)] flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-blue-500" />
          Edit &amp; Clean Controls
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="flex flex-col gap-1">
            <label htmlFor="ed-start" className="text-xs font-semibold text-[var(--studio-muted)]">Start (sec)</label>
            <input id="ed-start" type="number" step={0.5} min={0} value={startSec} onChange={(e) => setStartSec(e.target.value)} className="px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm" />
            <span className="text-[11px] text-[var(--studio-hint)]">Skip intro clicks/silence before speech starts.</span>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ed-end" className="text-xs font-semibold text-[var(--studio-muted)]">End (sec, blank = end)</label>
            <input id="ed-end" type="number" step={0.5} min={0} placeholder="Full" value={endSec} onChange={(e) => setEndSec(e.target.value)} className="px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm" />
            <span className="text-[11px] text-[var(--studio-hint)]">Keep 15–25s of natural speech for best accent capture.</span>
          </div>
          <StudioSlider
            label="Denoise Strength"
            valueDisplay={`${Math.round(denoise * 100)}%`}
            value={denoise}
            min={0}
            max={1}
            step={0.05}
            onChange={setDenoise}
            tooltip="How aggressively background hiss, fan noise, or static is removed. Too high can make voices sound muffled."
          />
          <StudioSlider
            label="Silence Threshold"
            valueDisplay={`${silenceDb} dB`}
            value={silenceDb}
            min={12}
            max={50}
            step={1}
            onChange={(v) => setSilenceDb(Math.round(v))}
            tooltip="Sounds quieter than this level are treated as dead air and trimmed when Remove Silences is checked."
          />
          <StudioSlider
            label="Speed"
            valueDisplay={`${speed.toFixed(2)}x`}
            value={speed}
            min={0.7}
            max={1.4}
            step={0.05}
            onChange={setSpeed}
            tooltip="Speeds up or slows down the cleaned clip before saving."
          />
          <StudioSlider
            label="Pitch Shift"
            valueDisplay={`${pitch.toFixed(1)} st`}
            value={pitch}
            min={-6}
            max={6}
            step={0.5}
            onChange={setPitch}
            tooltip="Adjusts the voice pitch up or down in semitones."
          />
          <div className="flex flex-col gap-1">
            <label htmlFor="ed-hp" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--studio-muted)]">
              High-Pass Cutoff (Hz)
              <ControlHint label="High-Pass Cutoff" text="Cuts out low rumble (like AC hum, wind, or desk bumps) below this frequency. 80 Hz is ideal for speech." />
            </label>
            <input id="ed-hp" type="number" min={20} max={300} value={highpassHz} onChange={(e) => setHighpassHz(parseInt(e.target.value, 10) || 80)} className="px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm" />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ed-out" className="text-xs font-semibold text-[var(--studio-muted)]">Cleaned File Name</label>
            <input id="ed-out" type="text" value={outputName} onChange={(e) => setOutputName(e.target.value)} className="px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm" />
          </div>
        </div>

        <div className="flex flex-wrap gap-4 p-3 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs">
          <label className="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={chkHighpass} onChange={(e) => setChkHighpass(e.target.checked)} className="accent-blue-500" /> High-Pass Filter</label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={chkLowpass} onChange={(e) => setChkLowpass(e.target.checked)} className="accent-blue-500" /> Low-Pass (10 kHz)</label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={chkDenoise} onChange={(e) => setChkDenoise(e.target.checked)} className="accent-blue-500" /> Noise Reduction</label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={chkSilence} onChange={(e) => setChkSilence(e.target.checked)} className="accent-blue-500" /> Remove Silences</label>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={processing}
            onClick={handleApplyEdits}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition cursor-pointer"
          >
            <Wand2 className="w-4 h-4" />
            {processing ? `Processing... ${editTimer.elapsedSec.toFixed(1)}s` : "Apply Filters & Save to Profile"}
          </button>
          <button
            type="button"
            disabled={!cleanedResult}
            onClick={() => onUseInGenerator(effectiveProfile)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] disabled:opacity-40 cursor-pointer"
          >
            Use in Voice Generator
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="cleaned-select" className="text-xs font-semibold text-[var(--studio-muted)]">
            Saved Cropped / Cleaned Files (<code>audio_cleaned/</code>)
          </label>
          <div className="flex flex-wrap sm:flex-nowrap gap-2">
            <select
              id="cleaned-select"
              value={effectiveCleaned}
              onChange={(e) => setSelectedCleanedFile(e.target.value)}
              className="w-full sm:flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm truncate"
            >
              {cleanedFiles.map((f) => (
                <option key={f.name} value={f.name}>{f.name} ({f.size_kb} KB)</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                if (!effectiveCleaned) return showToast("No cleaned file selected.", true);
                const url = `/media/cleaned/${encodeURIComponent(effectiveCleaned)}`;
                setCleanedResult({
                  filename: effectiveCleaned,
                  url,
                  stats: { duration_sec: 0, sample_rate: 24000, peak_dbfs: 0, rms_dbfs: 0 },
                  peaks: [],
                });
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Load
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!effectiveCleaned) return showToast("No cleaned file selected to delete.", true);
                if (!(await confirmAction(`Delete cleaned file "${effectiveCleaned}"?`))) return;
                await api(`/api/audio/cleaned/${encodeURIComponent(effectiveCleaned)}`, { method: "DELETE" });
                if (cleanedResult?.filename === effectiveCleaned) {
                  setCleanedResult(null);
                }
                showToast(`Deleted ${effectiveCleaned}`);
                await onRefreshAll();
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-[var(--studio-well)] border border-[var(--studio-border)] p-3 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-2">
              <span>Cleaned / Cropped Waveform</span>
              {(processing || editTimer.lastElapsedSec !== null) && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                  <Clock className="w-3 h-3" />
                  {processing ? `${editTimer.elapsedSec.toFixed(1)}s` : `Processed in ${(editTimer.lastElapsedSec ?? 0).toFixed(1)}s`}
                </span>
              )}
            </span>
            <span className="font-mono text-[var(--studio-muted)]">
              {cleanedResult
                ? cleanedResult.stats.duration_sec > 0
                  ? `${cleanedResult.stats.duration_sec}s | ${cleanedResult.stats.sample_rate} Hz | Peak ${cleanedResult.stats.peak_dbfs} dBFS`
                  : `Loaded: ${cleanedResult.filename}`
                : "Not processed yet"}
            </span>
          </div>
          <WaveformCanvas
            peaks={cleanedResult?.peaks || []}
            color="#10b981"
            durationSec={cleanedResult?.stats.duration_sec || 0}
            onSeek={(sec) => {
              if (cleanedAudioRef.current) cleanedAudioRef.current.currentTime = sec;
            }}
          />
          <StudioPlayer src={cleanedResult ? `${cleanedResult.url}?t=${Date.now()}` : undefined} audioRef={cleanedAudioRef} />
          {cleanedResult && (
            <div>
              <a
                href={cleanedResult.url}
                download={cleanedResult.filename}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)]"
              >
                <Download className="w-3.5 h-3.5 text-blue-400" />
                Download Cropped / Cleaned WAV
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
