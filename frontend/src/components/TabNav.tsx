import { Download, Film, LayoutGrid, Mic, User, Volume2 } from "lucide-react";
import type { TabId } from "../types/studio";

const TABS: { id: TabId; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "profiles", label: "Voice Profiles", Icon: User },
  { id: "editor", label: "Record & Edit", Icon: Mic },
  { id: "video", label: "Video → Audio", Icon: Film },
  { id: "generator", label: "Voice Generator", Icon: Volume2 },
  { id: "batch", label: "Batch & Library", Icon: LayoutGrid },
  { id: "models", label: "AI Models", Icon: Download },
];

interface TabNavProps {
  activeTab: TabId;
  onSelect: (tab: TabId) => void;
}

export function TabNav({ activeTab, onSelect }: TabNavProps) {
  return (
    <nav
      role="tablist"
      aria-label="Studio sections"
      className="flex flex-wrap gap-1.5 px-4 md:px-7 py-2 bg-[var(--studio-well)] border-b border-[var(--studio-border)]"
    >
      {TABS.map(({ id, label, Icon }, idx) => {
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
              if (e.key === "ArrowRight") onSelect(TABS[(idx + 1) % TABS.length].id);
              else if (e.key === "ArrowLeft") onSelect(TABS[(idx - 1 + TABS.length) % TABS.length].id);
            }}
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-[13px] font-semibold whitespace-nowrap transition cursor-pointer ${
              active
                ? "bg-[var(--studio-panel)] text-[var(--studio-text)] border border-[var(--studio-border-strong)] shadow-xs"
                : "text-[var(--studio-muted)] border border-transparent hover:text-[var(--studio-text)] hover:bg-white/5"
            }`}
          >
            <Icon className={`w-3.5 h-3.5 ${active ? "text-blue-500" : "opacity-75"}`} />
            {label}
          </button>
        );
      })}
    </nav>
  );
}
