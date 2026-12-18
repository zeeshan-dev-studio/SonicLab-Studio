import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Captions, Clock, Loader2, Sparkles } from "lucide-react";
import { api } from "../lib/api";
import { useElapsedTimer } from "../lib/useElapsedTimer";

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
  speaker?: string;
}

export interface TranscriptSegment {
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

interface TranscribeApiResponse {
  text: string;
  segments: TranscriptSegment[];
  words: TranscriptWord[];
  duration_sec: number;
  model: string;
  elapsed_sec: number;
  cached?: boolean;
}

interface LiveTranscriptProps {
  src?: string;
  currentTime: number;
  duration: number;
  playing: boolean;
  onSeek: (sec: number) => void;
  transcriptText?: string;
  transcriptSegments?: TranscriptSegment[];
  transcriptWords?: TranscriptWord[];
  autoTranscribeOnPlay?: boolean;
}

function estimateWordsInSpan(text: string, start: number, end: number, speaker?: string): TranscriptWord[] {
  const tokens = text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return [];
  const span = Math.max(0.25, end - start);
  const weights = tokens.map((tok) => {
    if (/^<[^>]+>$/.test(tok)) return 3;
    const cleanLen = tok.replace(/[^\w]/g, "").length;
    const pauseBonus = /[.!?]$/.test(tok) ? 3 : /[,;:]$/.test(tok) ? 1.5 : 0;
    return Math.max(1, cleanLen) + pauseBonus;
  });
  const totalW = weights.reduce((a, b) => a + b, 0) || tokens.length;
  let cursor = start;
  return tokens.map((tok, i) => {
    const dur = span * (weights[i] / totalW);
    const item: TranscriptWord = {
      word: tok,
      start: cursor,
      end: cursor + dur,
      speaker: i === 0 ? speaker : undefined,
    };
    cursor += dur;
    return item;
  });
}

export function LiveTranscript({
  src,
  currentTime,
  duration,
  playing,
  onSeek,
  transcriptText,
  transcriptSegments,
  transcriptWords,
  autoTranscribeOnPlay = true,
}: LiveTranscriptProps) {
  const [asrResult, setAsrResult] = useState<TranscribeApiResponse | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [asrError, setAsrError] = useState<string | null>(null);
  const timer = useElapsedTimer();
  const autoTriggeredSrcRef = useRef<string | null>(null);
  const activeWordRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setAsrResult(null);
    setAsrError(null);
    autoTriggeredSrcRef.current = null;
    if (!src || !src.startsWith("/media/")) return;
    let cancelled = false;
    api<{ found: boolean; transcript: TranscribeApiResponse | null }>(
      `/api/audio/transcript?media_url=${encodeURIComponent(src.split("?")[0])}`
    )
      .then((res) => {
        if (!cancelled && res.found && res.transcript) {
          setAsrResult(res.transcript);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [src]);

  const runTranscribe = useCallback(async () => {
    if (!src || !src.startsWith("/media/") || transcribing) return;
    setTranscribing(true);
    setAsrError(null);
    timer.startTimer();
    try {
      const res = await api<TranscribeApiResponse>("/api/audio/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ media_url: src }),
      });
      setAsrResult(res);
    } catch (err) {
      setAsrError((err as Error).message);
    } finally {
      timer.stopTimer();
      setTranscribing(false);
    }
  }, [src, transcribing, timer]);

  const hasProvidedTranscript = Boolean(
    (transcriptWords && transcriptWords.length > 0) ||
      (transcriptSegments && transcriptSegments.length > 0) ||
      (transcriptText && transcriptText.trim().length > 0)
  );

  // Automatically transcribe when playing any audio that doesn't already have a transcript
  useEffect(() => {
    if (
      playing &&
      autoTranscribeOnPlay &&
      src &&
      src.startsWith("/media/") &&
      !hasProvidedTranscript &&
      !asrResult &&
      !transcribing &&
      autoTriggeredSrcRef.current !== src
    ) {
      autoTriggeredSrcRef.current = src;
      void runTranscribe();
    }
  }, [playing, autoTranscribeOnPlay, src, hasProvidedTranscript, asrResult, transcribing, runTranscribe]);

  const words = useMemo<TranscriptWord[]>(() => {
    if (transcriptWords && transcriptWords.length > 0) return transcriptWords;
    if (asrResult?.words && asrResult.words.length > 0) return asrResult.words;
    if (transcriptSegments && transcriptSegments.length > 0) {
      return transcriptSegments.flatMap((seg) => estimateWordsInSpan(seg.text, seg.start, seg.end, seg.speaker));
    }
    if (transcriptText && transcriptText.trim()) {
      const estDur = duration > 0 ? duration : Math.max(1, transcriptText.trim().split(/\s+/).length * 0.4);
      return estimateWordsInSpan(transcriptText, 0, estDur);
    }
    return [];
  }, [transcriptWords, asrResult, transcriptSegments, transcriptText, duration]);

  const activeIndex = useMemo(() => {
    if (!words.length) return -1;
    if (!playing && currentTime <= 0.01) return -1;
    for (let i = 0; i < words.length; i++) {
      if (currentTime >= words[i].start && currentTime <= words[i].end) return i;
    }
    let last = -1;
    for (let i = 0; i < words.length; i++) {
      if (currentTime >= words[i].start) last = i;
      else break;
    }
    return last;
  }, [words, currentTime, playing]);

  useEffect(() => {
    if (activeWordRef.current && playing) {
      activeWordRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeIndex, playing]);

  if (!src) return null;

  const canTranscribeMedia = src.startsWith("/media/");

  return (
    <div className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-2.5 flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--studio-muted)]">
          <Captions className="w-3.5 h-3.5 text-blue-500" />
          Live Transcript
          {asrResult && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-500 font-mono text-[10px]">
              Whisper Large v3 Turbo{asrResult.cached ? " • Cached" : ""}
            </span>
          )}
        </span>
        <div className="flex items-center gap-2">
          {(transcribing || asrResult?.elapsed_sec != null || timer.lastElapsedSec !== null) && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold bg-blue-500/15 border border-blue-500/30 text-blue-400">
              <Clock className="w-3 h-3" />
              {transcribing
                ? `Transcribing ${timer.elapsedSec.toFixed(1)}s`
                : `Transcribed in ${(asrResult?.elapsed_sec ?? timer.lastElapsedSec ?? 0).toFixed(1)}s`}
            </span>
          )}
          {canTranscribeMedia && (
            <button
              type="button"
              disabled={transcribing}
              onClick={runTranscribe}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-blue-500/50 text-[var(--studio-text)] disabled:opacity-50 cursor-pointer"
            >
              {transcribing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-blue-400" />}
              {asrResult ? "Re-transcribe" : "Transcribe Audio"}
            </button>
          )}
        </div>
      </div>

      {transcribing && words.length === 0 ? (
        <div className="flex items-center gap-2 text-xs text-[var(--studio-muted)] py-1">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
          Transcribing audio with Whisper Large v3 Turbo... ({timer.elapsedSec.toFixed(1)}s)
        </div>
      ) : asrError ? (
        <div className="text-xs text-red-400">{asrError}</div>
      ) : words.length > 0 ? (
        <div className="max-h-32 overflow-y-auto pr-1 leading-relaxed text-[13px] flex flex-wrap items-baseline gap-x-1 gap-y-1">
          {words.map((w, idx) => {
            const isActive = idx === activeIndex;
            const isPast = activeIndex >= 0 && idx < activeIndex;
            return (
              <span key={`${idx}-${w.start}`} className="inline-flex items-baseline gap-1">
                {w.speaker && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-blue-500/15 border border-blue-500/30 text-blue-400 mr-0.5">
                    {w.speaker}
                  </span>
                )}
                <button
                  ref={isActive ? activeWordRef : undefined}
                  type="button"
                  onClick={() => onSeek(w.start)}
                  title={`Jump to ${w.start.toFixed(1)}s`}
                  className={`text-left rounded px-1 py-0.5 transition-colors cursor-pointer ${
                    isActive
                      ? "bg-blue-600 text-white font-semibold shadow-xs"
                      : isPast
                        ? "text-[var(--studio-muted)] hover:text-[var(--studio-text)]"
                        : "text-[var(--studio-text)] hover:bg-[var(--studio-panel-2)]"
                  }`}
                >
                  {w.word}
                </button>
              </span>
            );
          })}
        </div>
      ) : (
        <div className="text-xs text-[var(--studio-hint)]">
          Press <strong>Play</strong> or click <strong>Transcribe Audio</strong> to view and highlight the spoken transcript in real time.
        </div>
      )}
    </div>
  );
}
