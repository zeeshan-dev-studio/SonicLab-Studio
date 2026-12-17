import { useEffect, useRef, useState } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { formatClock } from "../lib/api";

interface StudioPlayerProps {
  src?: string;
  audioRef?: React.RefObject<HTMLAudioElement | null>;
  stopAtSec?: number | null;
  onStopAtReached?: () => void;
}

export function StudioPlayer({ src, audioRef: externalRef, stopAtSec, onStopAtReached }: StudioPlayerProps) {
  const internalRef = useRef<HTMLAudioElement | null>(null);
  const ref = externalRef ?? internalRef;
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const draggingRef = useRef(false);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [src]);

  const togglePlay = () => {
    const audio = ref.current;
    if (!audio || !src) return;
    if (audio.paused) {
      document.querySelectorAll("audio").forEach((other) => {
        if (other !== audio && !other.paused) other.pause();
      });
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  };

  const toggleMute = () => {
    const audio = ref.current;
    if (!audio) return;
    audio.muted = !audio.muted;
    setMuted(audio.muted);
  };

  const seekPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="flex items-center gap-2.5 w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)]">
      <audio
        ref={ref}
        src={src || undefined}
        preload="none"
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
  );
}
