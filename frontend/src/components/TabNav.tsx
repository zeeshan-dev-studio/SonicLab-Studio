import { BookOpen, Download, Film, Mic, User, Volume2 } from "lucide-react";
import type { TabId } from "../types/studio";

export const STUDIO_TABS: { id: TabId; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "synthesize", label: "Synthesize", Icon: Volume2 },
  { id: "profiles", label: "Voice Library", Icon: User },
  { id: "editor", label: "Record & Edit", Icon: Mic },
  { id: "video", label: "Video Extractor", Icon: Film },
  { id: "models", label: "AI Models", Icon: Download },
  { id: "docs", label: "Docs", Icon: BookOpen },
];

interface TabNavProps {
  activeTab: TabId;
  onSelect: (tab: TabId) => void;
  compact?: boolean;
}

export function TabNav({ activeTab, onSelect, compact = false }: TabNavProps) {
  return (
    <nav
      role="tablist"
      aria-label="Studio sections"
      className={`flex items-center ${compact ? "gap-0.5" : "gap-1 w-max mx-auto xl:w-auto xl:mx-0"}`}
    >
      {STUDIO_TABS.map(({ id, label, Icon }, idx) => {
        const active = activeTab === id;
        return (
          <button
            key={id}
            id={`tab-btn-${id}`}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(id)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") onSelect(STUDIO_TABS[(idx + 1) % STUDIO_TABS.length].id);
              else if (e.key === "ArrowLeft") onSelect(STUDIO_TABS[(idx - 1 + STUDIO_TABS.length) % STUDIO_TABS.length].id);
            }}
            className={`relative inline-flex items-center gap-1.5 px-3 ${
              compact ? "h-13 text-[13px]" : "h-10 text-xs"
            } font-semibold whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
              active
                ? "border-blue-500 text-[var(--studio-text)]"
                : "border-transparent text-[var(--studio-muted)] hover:text-[var(--studio-text)] hover:bg-[var(--studio-panel-2)]/60"
            }`}
          >
            <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? "text-blue-500" : "opacity-75"}`} />
            <span>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
