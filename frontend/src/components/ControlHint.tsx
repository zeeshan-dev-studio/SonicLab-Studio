import { useState } from "react";
import { HelpCircle } from "lucide-react";

interface ControlHintProps {
  text: string;
  label?: string;
}

export function ControlHint({ text, label }: ControlHintProps) {
  const [open, setOpen] = useState(false);

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        aria-label={label ? `Help for ${label}` : text}
        title={text}
        className="inline-flex items-center justify-center w-4 h-4 rounded-full text-[var(--studio-hint)] hover:text-blue-400 focus:outline-none focus:text-blue-400 transition cursor-help"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-full mb-1.5 z-50 w-60 max-w-[80vw] rounded-lg bg-slate-950 text-slate-100 border border-slate-700 px-2.5 py-2 text-[11px] font-normal leading-relaxed shadow-xl"
        >
          {text}
        </span>
      )}
    </span>
  );
}
