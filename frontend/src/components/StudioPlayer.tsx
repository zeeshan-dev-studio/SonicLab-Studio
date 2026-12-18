import { useEffect, useRef, useState } from "react";
import { Pause, Play, Repeat, RotateCcw, RotateCw, Square, Volume2, VolumeX } from "lucide-react";
import { formatClock } from "../lib/api";
import { LiveTranscript, type TranscriptSegment, type TranscriptWord } from "./LiveTranscript";

export interface LiveDspSettings {
  warmthDb: number;
  crispnessDb: number;
  reverbPct: number;
}

interface StudioPlayerProps {
  src?: string;
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  stopAtSec?: number | null;
  onStopAtReached?: () => void;
  showTransportExtras?: boolean;
  dsp?: LiveDspSettings;
  transcriptText?: string;
  transcriptSegments?: TranscriptSegment[];
  transcriptWords?: TranscriptWord[];
  showTranscript?: boolean;
}

export function StudioPlayer({
  src,
  audioRef: externalRef,
  stopAtSec,
  onStopAtReached,
  showTransportExtras = false,
  dsp,
  transcriptText,
  transcriptSegments,
  transcriptWords,
  showTranscript = true,
}: StudioPlayerProps) {
  const internalRef = useRef<HTMLAudioElement | null>(null);
  const ref = externalRef ?? internalRef;
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [volume, setVolume] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const draggingRef = useRef(false);

  // Live WebAudio DSP nodes (when dsp prop is provided)
  const dspCtxRef = useRef<{
    ctx: AudioContext;
    low: BiquadFilterNode;
    high: BiquadFilterNode;
    dry: GainNode;
    wet: GainNode;
  } | null>(null);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [src]);

  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    audio.loop = loop;
  }, [loop, ref]);

  useEffect(() => {
    const nodes = dspCtxRef.current;
    if (!nodes || !dsp) return;
    nodes.low.gain.value = dsp.warmthDb;
    nodes.high.gain.value = dsp.crispnessDb;
    const w = Math.max(0, Math.min(1, dsp.reverbPct / 100));
    nodes.wet.gain.value = w * 0.45;
  }, [dsp]);

  const ensureDspGraph = () => {
    if (!dsp || dspCtxRef.current || !ref.current) return;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const source = ctx.createMediaElementSource(ref.current);
      const low = ctx.createBiquadFilter();
      low.type = "lowshelf";
      low.frequency.value = 220;
      low.gain.value = dsp.warmthDb;

      const high = ctx.createBiquadFilter();
      high.type = "highshelf";
      high.frequency.value = 4200;
      high.gain.value = dsp.crispnessDb;

      const dry = ctx.createGain();
      dry.gain.value = 1;

      const delay = ctx.createDelay();
      delay.delayTime.value = 0.085;
      const fb = ctx.createGain();
      fb.gain.value = 0.28;
      const wet = ctx.createGain();
      wet.gain.value = Math.max(0, Math.min(1, dsp.reverbPct / 100)) * 0.45;

      source.connect(low);
      low.connect(high);
      high.connect(dry);
      dry.connect(ctx.destination);

      high.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(wet);
      wet.connect(ctx.destination);

      dspCtxRef.current = { ctx, low, high, dry, wet };
    } catch {
      // Fallback to native playback if AudioContext fails
    }
  };

  const togglePlay = () => {
    const audio = ref.current;
    if (!audio || !src) return;
    if (audio.paused) {
      document.querySelectorAll("audio").forEach((other) => {
        if (other !== audio && !other.paused) other.pause();
      });
      ensureDspGraph();
      if (dspCtxRef.current?.ctx.state === "suspended") {
        dspCtxRef.current.ctx.resume().catch(() => {});
      }
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  };

  const skipBy = (delta: number) => {
    const audio = ref.current;
    if (!audio || !src) return;
    audio.currentTime = Math.max(0, Math.min(duration || 0, (audio.currentTime || 0) + delta));
  };

  const stopPlay = () => {
    const audio = ref.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    setCurrentTime(0);
  };

  const toggleMute = () => {
    const audio = ref.current;
    if (!audio) return;
    audio.muted = !audio.muted;
    setMuted(audio.muted);
  };

  const seekPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="flex flex-col gap-2 w-full">
      <div className="flex items-center gap-2.5 w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)]">
        <audio
          ref={ref}
          src={src || undefined}
          preload="none"
          crossOrigin="anonymous"
          className="hidden"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setCurrentTime(0);
          }}
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
          onTimeUpdate={(e) => {
            const cur = e.currentTarget.currentTime || 0;
            if (!draggingRef.current) setCurrentTime(cur);
            if (stopAtSec != null && cur >= stopAtSec) {
              e.currentTarget.pause();
              onStopAtReached?.();
            }
          }}
        />
        <button
          type="button"
          onClick={togglePlay}
          disabled={!src}
          aria-label={playing ? "Pause" : "Play"}
          className="w-7 h-7 rounded-full shrink-0 inline-flex items-center justify-center bg-blue-500 hover:bg-blue-600 disabled:opacity-40 text-white transition active:scale-95 cursor-pointer disabled:cursor-not-allowed"
        >
          {playing ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
        </button>
        <span className="font-mono text-[11px] tabular-nums text-[var(--studio-muted)] min-w-[78px] whitespace-nowrap">
          {formatClock(currentTime)} / {formatClock(duration)}
        </span>
        <input
          type="range"
          min={0}
          max={100}
          step={0.1}
          value={seekPct.toFixed(1)}
          aria-label="Seek"
          disabled={!src}
          onChange={(e) => {
            draggingRef.current = true;
            const audio = ref.current;
            if (audio && duration > 0) {
              const t = (parseFloat(e.target.value) / 100) * duration;
              audio.currentTime = t;
              setCurrentTime(t);
            }
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onBlur={() => {
            draggingRef.current = false;
          }}
          className="studio-range flex-1 min-w-[60px]"
        />
        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? "Unmute" : "Mute"}
          className="p-1 rounded-md text-[var(--studio-muted)] hover:text-[var(--studio-text)] hover:bg-white/5 transition cursor-pointer"
        >
          {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
        </button>
      </div>

      {showTransportExtras && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!src}
              onClick={() => skipBy(-5)}
              title="Skip back 5s"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] disabled:opacity-40 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> -5s
            </button>
            <button
              type="button"
              disabled={!src}
              onClick={() => skipBy(5)}
              title="Skip forward 5s"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] disabled:opacity-40 cursor-pointer"
            >
              +5s <RotateCw className="w-3 h-3" />
            </button>
            <button
              type="button"
              disabled={!src}
              onClick={stopPlay}
              title="Stop"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] disabled:opacity-40 cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" /> Stop
            </button>
            <button
              type="button"
              onClick={() => setLoop((l) => !l)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                loop
                  ? "bg-blue-600/15 border-blue-500/40 text-blue-400"
                  : "bg-[var(--studio-panel-2)] border-[var(--studio-border)] text-[var(--studio-muted)]"
              }`}
            >
              <Repeat className="w-3 h-3" /> Loop
            </button>
          </div>
          <div className="flex items-center gap-2 min-w-[110px]">
            <Volume2 className="w-3.5 h-3.5 text-[var(--studio-muted)] shrink-0" />
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              aria-label="Volume"
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setVolume(v);
                if (ref.current) ref.current.volume = v;
              }}
              style={{ "--val-pct": `${volume * 100}%` } as React.CSSProperties}
              className="studio-range w-20"
            />
          </div>
        </div>
      )}

      {showTranscript && src && (
        <LiveTranscript
          src={src}
          currentTime={currentTime}
          duration={duration}
          playing={playing}
          onSeek={(sec) => {
            if (ref.current) {
              ref.current.currentTime = sec;
              setCurrentTime(sec);
            }
          }}
          transcriptText={transcriptText}
          transcriptSegments={transcriptSegments}
          transcriptWords={transcriptWords}
        />
      )}
    </div>
  );
}
