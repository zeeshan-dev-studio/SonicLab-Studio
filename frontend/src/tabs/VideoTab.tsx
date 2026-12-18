import { useEffect, useRef, useState } from "react";
import { Captions, Clock, Download, FileAudio, FileVideo, Film, Music, Scissors, UserPlus, Users } from "lucide-react";
import { api } from "../lib/api";
import type { TranscriptSegment, TranscriptWord } from "../components/LiveTranscript";
import { useElapsedTimer } from "../lib/useElapsedTimer";
import { StudioPlayer } from "../components/StudioPlayer";
import { WaveformCanvas } from "../components/WaveformCanvas";
import type { InspectResult, VoiceProfile } from "../types/studio";

interface SeparatedSpeaker {
  speaker_label: string;
  filename: string;
  url: string;
  duration_sec: number;
  segment_count: number;
  size_kb: number;
  peaks: number[];
  transcript?: {
    text: string;
    segments: TranscriptSegment[];
    words: TranscriptWord[];
    elapsed_sec?: number;
  } | null;
}

interface VideoTabProps {
  profiles: VoiceProfile[];
  onExtracted: (filename: string, addedToProfile: boolean) => Promise<void>;
  onOpenInEditor: (filename: string) => Promise<void>;
  onRefreshProfiles: (selectName?: string) => Promise<void>;
  onGoLibrary: () => void;
  showToast: (msg: string, isError?: boolean) => void;
  promptAction: (msg: string, defaultVal?: string, title?: string) => Promise<string | null>;
}

export function VideoTab({ profiles, onExtracted, onOpenInEditor, onRefreshProfiles, onGoLibrary, showToast, promptAction }: VideoTabProps) {
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [format, setFormat] = useState<"wav" | "mp3">("wav");
  const [sampleRate, setSampleRate] = useState("24000");
  const [startSec, setStartSec] = useState("0");
  const [endSec, setEndSec] = useState("");
  const [profileName, setProfileName] = useState("");
  const [addToProfile, setAddToProfile] = useState(false);
  const [separateSpeakers, setSeparateSpeakers] = useState(false);
  const [numSpeakers, setNumSpeakers] = useState("0");
  const [transcribeFlag, setTranscribeFlag] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [croppingVideo, setCroppingVideo] = useState(false);
  const extractTimer = useElapsedTimer();
  const cropTimer = useElapsedTimer();
  const [result, setResult] = useState<{
    filename: string;
    url: string;
    duration_sec: number;
    sample_rate: number;
    size_kb: number;
    peaks: number[];
    speakers: SeparatedSpeaker[];
    transcript?: {
      text: string;
      segments: TranscriptSegment[];
      words: TranscriptWord[];
      elapsed_sec?: number;
    } | null;
  } | null>(() => {
    try {
      const raw = localStorage.getItem("vc_video_last_result");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [croppedVideo, setCroppedVideo] = useState<{
    filename: string;
    url: string;
    size_kb: number;
  } | null>(() => {
    try {
      const raw = localStorage.getItem("vc_video_last_crop");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    try {
      if (result) localStorage.setItem("vc_video_last_result", JSON.stringify(result));
      else localStorage.removeItem("vc_video_last_result");
    } catch {
      // ignore storage quota
    }
  }, [result]);

  useEffect(() => {
    try {
      if (croppedVideo) localStorage.setItem("vc_video_last_crop", JSON.stringify(croppedVideo));
      else localStorage.removeItem("vc_video_last_crop");
    } catch {
      // ignore storage quota
    }
  }, [croppedVideo]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleFileChange = (f: File | null) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(f);
    setPreviewUrl(f ? URL.createObjectURL(f) : null);
  };

  const handleExtract = async () => {
    if (!file) return showToast("Choose a video file first.", true);
    if (addToProfile && !profileName) {
      return showToast("Select a Target Voice Profile first to add extracted audio directly.", true);
    }
    const s = parseFloat(startSec) || 0;
    if (endSec.trim() && parseFloat(endSec) <= s) {
      return showToast("End (sec) must be greater than Start (sec).", true);
    }
    setExtracting(true);
    extractTimer.startTimer();
    const form = new FormData();
    form.append("file", file);
    form.append("profile_name", profileName);
    form.append("output_format", format);
    form.append("sample_rate", sampleRate);
    form.append("start_sec", String(s));
    form.append("end_sec", endSec.trim());
    form.append("add_to_profile", addToProfile ? "true" : "false");
    form.append("separate_speakers_flag", separateSpeakers ? "true" : "false");
    form.append("num_speakers", numSpeakers);
    form.append("transcribe_flag", transcribeFlag ? "true" : "false");

    try {
      const res = await api<{
        filename: string;
        url: string;
        duration_sec: number;
        sample_rate: number;
        size_kb: number;
        added_to_profile?: unknown;
        speakers?: SeparatedSpeaker[];
        transcript?: {
          text: string;
          segments: TranscriptSegment[];
          words: TranscriptWord[];
          elapsed_sec?: number;
        } | null;
        transcript_error?: string | null;
      }>("/api/video/extract", { method: "POST", body: form });
      const inspected = await api<InspectResult>(`/api/audio/inspect/${encodeURIComponent(res.filename)}`);
      setResult({
        filename: res.filename,
        url: res.url,
        duration_sec: res.duration_sec,
        sample_rate: res.sample_rate,
        size_kb: res.size_kb,
        peaks: inspected.peaks || [],
        speakers: res.speakers || [],
        transcript: res.transcript || null,
      });
      await onExtracted(res.filename, Boolean(res.added_to_profile));
      const spMsg = res.speakers?.length ? ` • Separated ${res.speakers.length} speaker(s)` : "";
      const trMsg = res.transcript ? " • Transcript saved" : res.transcript_error ? ` • Transcript skipped (${res.transcript_error})` : "";
      showToast(`Extracted ${res.filename} (${res.duration_sec}s)${spMsg}${trMsg}`);
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      extractTimer.stopTimer();
      setExtracting(false);
    }
  };

  const handleCropVideo = async () => {
    if (!file) return showToast("Choose a video file first.", true);
    const s = parseFloat(startSec) || 0;
    if (endSec.trim() && parseFloat(endSec) <= s) {
      return showToast("End (sec) must be greater than Start (sec).", true);
    }
    setCroppingVideo(true);
    cropTimer.startTimer();
    const form = new FormData();
    form.append("file", file);
    form.append("start_sec", String(s));
    form.append("end_sec", endSec.trim());

    try {
      const res = await api<{ filename: string; url: string; size_kb: number }>("/api/video/crop", {
        method: "POST",
        body: form,
      });
      setCroppedVideo(res);
      showToast(`Cropped video ready: ${res.filename} (${res.size_kb} KB)`);
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      cropTimer.stopTimer();
      setCroppingVideo(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--studio-border)]">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Film className="w-4 h-4 text-blue-500" />
            Video Audio Extractor &amp; Speaker Separator
          </h2>
          <button
            type="button"
            onClick={onGoLibrary}
            className="px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
          >
            Voice Library &rarr;
          </button>
        </div>
        <p className="text-xs text-[var(--studio-muted)]">
          Extract lossless WAV or MP3 audio from any video (<code>.mp4</code>, <code>.mkv</code>, <code>.mov</code>, <code>.webm</code>, <code>.avi</code>) with speaker separation and video cropping.
        </p>

        <label
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const dropped = e.dataTransfer.files?.[0] || null;
            if (dropped) handleFileChange(dropped);
          }}
          className={`flex flex-col items-center justify-center gap-2 p-6 rounded-xl border-2 border-dashed transition cursor-pointer text-center ${
            dragOver
              ? "border-blue-500 bg-blue-500/10"
              : "border-[var(--studio-border-strong)] bg-[var(--studio-well)] hover:border-blue-500/50"
          }`}
        >
          <div className="w-9 h-9 rounded-lg bg-[var(--studio-panel-2)] border border-[var(--studio-border)] flex items-center justify-center">
            <FileVideo className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-sm font-semibold">
            {file ? `${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)` : "Drop a video file or click to browse"}
          </div>
          <div className="text-[11px] text-[var(--studio-hint)]">
            MP4, MOV, WebM, MKV, AVI &bull; Audio is extracted locally at up to 48 kHz studio WAV.
          </div>
          <input
            type="file"
            accept="video/*,.mp4,.mkv,.mov,.avi,.webm,.flv,.wmv,.m4v,.mpeg,.mpg,.3gp"
            className="sr-only"
            onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
          />
        </label>

        {previewUrl && (
          <>
            <video ref={videoRef} src={previewUrl} controls className="w-full max-h-60 rounded-lg border border-[var(--studio-border)] bg-black" />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setStartSec((videoRef.current?.currentTime || 0).toFixed(1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
              >
                <Clock className="w-3 h-3 text-blue-400" />
                Set Start from Video
              </button>
              <button
                type="button"
                onClick={() => setEndSec((videoRef.current?.currentTime || 0).toFixed(1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
              >
                <Clock className="w-3 h-3 text-blue-400" />
                Set End from Video
              </button>
            </div>
          </>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="v2a-fmt" className="text-xs font-semibold text-[var(--studio-muted)]">Output Format</label>
            <select
              id="v2a-fmt"
              value={format}
              onChange={(e) => setFormat(e.target.value as "wav" | "mp3")}
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            >
              <option value="wav">WAV (Lossless)</option>
              <option value="mp3">MP3 (192 kbps)</option>
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="v2a-sr" className="text-xs font-semibold text-[var(--studio-muted)]">Sample Rate</label>
            <select
              id="v2a-sr"
              value={sampleRate}
              onChange={(e) => setSampleRate(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            >
              <option value="24000">24 kHz (TTS)</option>
              <option value="44100">44.1 kHz (CD)</option>
              <option value="48000">48 kHz (Studio)</option>
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="v2a-start" className="text-xs font-semibold text-[var(--studio-muted)]">Start (sec)</label>
            <input
              id="v2a-start"
              type="number"
              min={0}
              step={0.5}
              value={startSec}
              onChange={(e) => setStartSec(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="v2a-end" className="text-xs font-semibold text-[var(--studio-muted)]">End (sec, blank = full)</label>
            <input
              id="v2a-end"
              type="number"
              min={0}
              step={0.5}
              placeholder="Full"
              value={endSec}
              onChange={(e) => setEndSec(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="v2a-prof" className="text-xs font-semibold text-[var(--studio-muted)]">Target Voice Profile (optional)</label>
          <select
            id="v2a-prof"
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
          >
            <option value="">(None — extract only)</option>
            {profiles.map((p) => (
              <option key={p.name} value={p.name}>{p.name}</option>
            ))}
          </select>
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input type="checkbox" checked={addToProfile} onChange={(e) => setAddToProfile(e.target.checked)} className="accent-blue-500" />
            Also add extracted audio directly to selected Voice Profile
          </label>
        </div>

        <div className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-3 flex flex-col gap-2.5">
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={separateSpeakers}
              onChange={(e) => setSeparateSpeakers(e.target.checked)}
              className="accent-blue-500"
            />
            <Users className="w-3.5 h-3.5 text-blue-400" />
            Analyze &amp; separate different speaker voices (keeps full audio + per-speaker WAVs)
          </label>
          {separateSpeakers && (
            <div className="flex flex-wrap items-center gap-2.5 pl-6">
              <label htmlFor="v2a-speakers" className="text-xs text-[var(--studio-muted)]">Expected Speakers:</label>
              <select
                id="v2a-speakers"
                value={numSpeakers}
                onChange={(e) => setNumSpeakers(e.target.value)}
                className="px-2.5 py-1 rounded-md bg-[var(--studio-panel)] border border-[var(--studio-border)] text-xs"
              >
                <option value="0">Auto-detect</option>
                <option value="2">2 Speakers</option>
                <option value="3">3 Speakers</option>
                <option value="4">4 Speakers</option>
              </select>
            </div>
          )}
          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer pt-1 border-t border-[var(--studio-border)]">
            <input
              type="checkbox"
              checked={transcribeFlag}
              onChange={(e) => setTranscribeFlag(e.target.checked)}
              className="accent-blue-500"
            />
            <Captions className="w-3.5 h-3.5 text-blue-400" />
            Auto-transcribe &amp; save transcript for immediate playback
          </label>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={extracting || croppingVideo}
            onClick={handleExtract}
            className="flex-1 min-w-[180px] py-2.5 px-4 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition cursor-pointer inline-flex items-center justify-center gap-2"
          >
            <Music className="w-4 h-4" />
            {extracting ? `Extracting... ${extractTimer.elapsedSec.toFixed(1)}s` : "Extract Audio from Video"}
          </button>
          <button
            type="button"
            disabled={extracting || croppingVideo}
            onClick={handleCropVideo}
            className="flex-1 min-w-[180px] py-2.5 px-4 rounded-lg text-sm font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] disabled:opacity-50 transition cursor-pointer inline-flex items-center justify-center gap-2"
          >
            <Scissors className="w-4 h-4 text-blue-400" />
            {croppingVideo ? `Cropping Video... ${cropTimer.elapsedSec.toFixed(1)}s` : "Crop Video & Download"}
          </button>
        </div>
      </div>

      <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--studio-border)]">
          <h2 className="text-base font-bold flex items-center gap-2">
            <FileAudio className="w-4 h-4 text-blue-500" />
            Extracted &amp; Cropped Results
          </h2>
          {(extracting || croppingVideo || extractTimer.lastElapsedSec !== null || cropTimer.lastElapsedSec !== null) && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-blue-500/15 border border-blue-500/30 text-blue-400">
              <Clock className="w-3 h-3" />
              {extracting
                ? `Extracting ${extractTimer.elapsedSec.toFixed(1)}s`
                : croppingVideo
                  ? `Cropping ${cropTimer.elapsedSec.toFixed(1)}s`
                  : `Processed in ${(extractTimer.lastElapsedSec ?? cropTimer.lastElapsedSec ?? 0).toFixed(1)}s`}
            </span>
          )}
        </div>
        {!result && !croppedVideo ? (
          <p className="text-sm text-[var(--studio-muted)]">
            Choose a video, optionally set <strong>Start</strong> / <strong>End</strong>, and click <strong>Extract Audio from Video</strong> or <strong>Crop Video &amp; Download</strong>.
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            {result && (
              <div className="flex flex-col gap-3">
                <div className="rounded-xl bg-[var(--studio-well)] border border-[var(--studio-border)] p-3 flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <strong>{result.filename}</strong>
                    <span className="font-mono text-[var(--studio-muted)]">
                      {result.duration_sec}s | {result.sample_rate} Hz | {result.size_kb} KB
                    </span>
                  </div>
                  <WaveformCanvas
                    peaks={result.peaks}
                    color="#3b82f6"
                    durationSec={result.duration_sec}
                    onSeek={(sec) => {
                      if (audioRef.current) audioRef.current.currentTime = sec;
                    }}
                  />
                  <StudioPlayer
                    src={result.url}
                    audioRef={audioRef}
                    transcriptText={result.transcript?.text}
                    transcriptSegments={result.transcript?.segments}
                    transcriptWords={result.transcript?.words}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={result.url}
                    download={result.filename}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Full Audio
                  </a>
                  <button
                    type="button"
                    onClick={() => onOpenInEditor(result.filename)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
                  >
                    <Scissors className="w-3.5 h-3.5 text-blue-400" />
                    Open in Audio Editor / Crop &rarr;
                  </button>
                </div>

                {result.speakers.length > 0 && (
                  <div className="flex flex-col gap-2.5 pt-3 border-t border-[var(--studio-border)]">
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <Users className="w-3.5 h-3.5 text-blue-400" />
                      Separated Speaker Voices ({result.speakers.length})
                    </div>
                    {result.speakers.map((sp) => (
                      <div key={sp.filename} className="rounded-xl bg-[var(--studio-panel-2)] border border-[var(--studio-border)] p-3 flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 text-blue-400 font-semibold">
                              {sp.speaker_label}
                            </span>
                            <span className="truncate font-medium">{sp.filename}</span>
                          </span>
                          <span className="font-mono text-[var(--studio-muted)]">
                            {sp.duration_sec}s &bull; {sp.segment_count} segs &bull; {sp.size_kb} KB
                          </span>
                        </div>
                        <WaveformCanvas peaks={sp.peaks} color="#10b981" durationSec={sp.duration_sec} />
                        <StudioPlayer
                          src={sp.url}
                          transcriptText={sp.transcript?.text}
                          transcriptSegments={sp.transcript?.segments}
                          transcriptWords={sp.transcript?.words}
                        />
                        <div className="flex flex-wrap gap-1.5">
                          <a
                            href={sp.url}
                            download={sp.filename}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)]"
                          >
                            <Download className="w-3 h-3 text-blue-400" />
                            Download
                          </a>
                          <button
                            type="button"
                            onClick={async () => {
                              const name = await promptAction(
                                `Create a new Voice Profile from ${sp.speaker_label}?`,
                                sp.speaker_label.replace(/\s+/g, "_"),
                                "Create Profile from Speaker"
                              );
                              if (!name || !name.trim()) return;
                              try {
                                const created = await api<VoiceProfile>("/api/profiles/create", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    profile_name: name.trim(),
                                    cleaned_filenames: [],
                                    raw_filenames: [sp.filename],
                                  }),
                                });
                                await onRefreshProfiles(created.name);
                                showToast(`Created profile "${created.name}" from ${sp.speaker_label}`);
                              } catch (err) {
                                showToast((err as Error).message, true);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                          >
                            <UserPlus className="w-3 h-3" />
                            Create Profile
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenInEditor(sp.filename)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
                          >
                            <Scissors className="w-3 h-3 text-blue-400" />
                            Crop in Editor
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {croppedVideo && (
              <div className="flex flex-col gap-3 pt-2 border-t border-[var(--studio-border)] first:border-t-0 first:pt-0">
                <div className="rounded-xl bg-[var(--studio-well)] border border-[var(--studio-border)] p-3 flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <strong className="flex items-center gap-1.5">
                      <Film className="w-3.5 h-3.5 text-blue-400" />
                      {croppedVideo.filename}
                    </strong>
                    <span className="font-mono text-[var(--studio-muted)]">{croppedVideo.size_kb} KB</span>
                  </div>
                  <video src={croppedVideo.url} controls className="w-full max-h-60 rounded-lg border border-[var(--studio-border)] bg-black" />
                </div>
                <div>
                  <a
                    href={croppedVideo.url}
                    download={croppedVideo.filename}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Cropped Video
                  </a>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
