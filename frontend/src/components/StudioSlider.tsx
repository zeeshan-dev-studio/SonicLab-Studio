import type { CSSProperties } from "react";
import { ControlHint } from "./ControlHint";

interface StudioSliderProps {
  label: string;
  valueDisplay: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (val: number) => void;
  hint?: string;
  tooltip?: string;
  className?: string;
}

export function StudioSlider({
  label,
  valueDisplay,
  value,
  min,
  max,
  step,
  onChange,
  hint,
  tooltip,
  className = "",
}: StudioSliderProps) {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;

  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--studio-muted)]">
          {label}
          {tooltip && <ControlHint label={label} text={tooltip} />}
        </span>
        <span className="px-1.5 py-0.5 rounded bg-[var(--studio-well)] border border-[var(--studio-border)] font-mono text-[11px] font-semibold text-[var(--studio-text)] tabular-nums">
          {valueDisplay}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{ "--val-pct": `${pct}%` } as CSSProperties}
        className="studio-range"
      />
      {hint && <span className="text-[11px] text-[var(--studio-hint)] leading-snug">{hint}</span>}
    </div>
  );
}
