import { useEffect, useRef } from "react";

interface WaveformCanvasProps {
  peaks: number[];
  color?: string;
  durationSec?: number;
  cropStart?: number;
  cropEnd?: number | null;
  enableCropDrag?: boolean;
  onSeek?: (sec: number) => void;
  onCropChange?: (start: number, end: number) => void;
  title?: string;
}

export function WaveformCanvas({
  peaks,
  color = "#3b82f6",
  durationSec = 0,
  cropStart = 0,
  cropEnd = null,
  enableCropDrag = false,
  onSeek,
  onCropChange,
  title = "Click waveform to seek",
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ dragging: boolean; moved: boolean; startX: number }>({
    dragging: false,
    moved: false,
    startX: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 600;
    const cssH = canvas.clientHeight || 86;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    if (!peaks.length) return;

    const barW = cssW / peaks.length;
    ctx.fillStyle = color;
    peaks.forEach((p, i) => {
      const barH = Math.max(2, p * (cssH - 8));
      const x = i * barW;
      const y = (cssH - barH) / 2;
      ctx.fillRect(x, y, Math.max(1, barW - 1), barH);
    });

    if (enableCropDrag && durationSec > 0) {
      const effEnd = cropEnd != null ? Math.min(durationSec, cropEnd) : durationSec;
      const hasCrop = cropStart > 0 || (cropEnd != null && effEnd < durationSec);
      if (hasCrop && effEnd > cropStart) {
        const x1 = Math.max(0, Math.min(1, cropStart / durationSec)) * cssW;
        const x2 = Math.max(0, Math.min(1, effEnd / durationSec)) * cssW;
        ctx.fillStyle = "rgba(34, 211, 238, 0.18)";
        ctx.fillRect(x1, 0, Math.max(2, x2 - x1), cssH);
        ctx.strokeStyle = "#22d3ee";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x1, 0);
        ctx.lineTo(x1, cssH);
        ctx.moveTo(x2, 0);
        ctx.lineTo(x2, cssH);
        ctx.stroke();
      }
    }
  }, [peaks, color, durationSec, cropStart, cropEnd, enableCropDrag]);

  const xToSec = (clientX: number) => {
    const canvas = canvasRef.current;
    if (!canvas || durationSec <= 0) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return ratio * durationSec;
  };

  return (
    <canvas
      ref={canvasRef}
      width={600}
      height={86}
      title={title}
      className={`w-full h-[86px] wave-grid-bg border border-[var(--studio-border)] rounded-lg block ${
        enableCropDrag ? "cursor-crosshair" : "cursor-pointer"
      }`}
      onPointerDown={(e) => {
        if (!durationSec) return;
        dragRef.current = { dragging: true, moved: false, startX: e.clientX };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!enableCropDrag || !dragRef.current.dragging || !durationSec) return;
        if (Math.abs(e.clientX - dragRef.current.startX) > 4) {
          dragRef.current.moved = true;
        }
        if (!dragRef.current.moved) return;
        const t1 = xToSec(dragRef.current.startX);
        const t2 = xToSec(e.clientX);
        onCropChange?.(Number(Math.min(t1, t2).toFixed(1)), Number(Math.max(t1, t2).toFixed(1)));
      }}
      onPointerUp={(e) => {
        if (!dragRef.current.dragging) return;
        dragRef.current.dragging = false;
        if (!dragRef.current.moved && durationSec > 0) {
          onSeek?.(xToSec(e.clientX));
        }
      }}
    />
  );
}
