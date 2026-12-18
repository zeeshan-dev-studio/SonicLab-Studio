import { useMemo, useState } from "react";
import { BookOpen, Search } from "lucide-react";

interface DocSection {
  id: string;
  num: string;
  title: string;
  subtitle: string;
  category: "Workflow" | "AI Models" | "Extractor" | "Synthesize";
  items: { heading: string; body: string }[];
}

const DOC_SECTIONS: DocSection[] = [
  {
    id: "how-it-works",
    num: "01",
    title: "How SonicLab Studio Works",
    subtitle: "End-to-end local voice cloning, multi-speaker dialogue, and live audio shaping.",
    category: "Workflow",
    items: [
      {
        heading: "1. Capture, Upload, or Extract from Video",
        body: "Record with your microphone, upload clean clips in Voice Library, or extract & separate speaker tracks from any MP4/MKV/MOV video in Video Extractor.",
      },
      {
        heading: "2. Generate 100% Locally",
        body: "Run F5-TTS or Qwen3-TTS (0.6B Base, 1.7B Base, 1.7B VoiceDesign) locally on CUDA, XPU, or CPU with zero cloud API keys.",
      },
      {
        heading: "3. Real-Time WebAudio Shaping",
        body: "Loop any rendered take and audition Warmth EQ, Crispness EQ, Room Reverb, and Speed/Volume live in the browser.",
      },
      {
        heading: "4. Export Studio Masters",
        body: "Download takes as MP3 (192 kbps) or lossless WAV, or bundle all takes via Export ZIP.",
      },
    ],
  },
  {
    id: "models-engine",
    num: "02",
    title: "Local Backend & AI Models",
    subtitle: "Manage model weights, pre-load into GPU/RAM, and monitor download speed & ETA.",
    category: "AI Models",
    items: [
      {
        heading: "F5-TTS v1 Base + Vocos",
        body: "Zero-shot flow-matching model with strong native accent and pronunciation mimicry. Adjust NFE Steps (12–36) and CFG Strength (0.5–4.0).",
      },
      {
        heading: "Qwen3-TTS 0.6B & 1.7B Base",
        body: "Expressive zero-shot cloning across 10 languages. Caches voice clone prompts in memory for faster repeat generations.",
      },
      {
        heading: "Qwen3-TTS 1.7B VoiceDesign",
        body: "Generates custom voices directly from a natural-language description (gender, age, emotion, style) without needing an audio sample.",
      },
    ],
  },
  {
    id: "voice-library",
    num: "03",
    title: "Voice Profiles & Sample Library",
    subtitle: "Record or upload clips, auto-clean silence, store transcripts, and export backups.",
    category: "Workflow",
    items: [
      {
        heading: "No Manual Training Required",
        body: "Every profile with at least one audio clip is immediately ready for F5-TTS and Qwen3-TTS zero-shot cloning.",
      },
      {
        heading: "Spoken Transcripts",
        body: "Saving the exact spoken words in your profile's Spoken Transcript field automatically populates Reference Transcript in Synthesize for sharper pronunciation.",
      },
      {
        heading: "Auto-Clean Silence & Normalize",
        body: "Trims dead air, reduces room noise, applies an 80 Hz high-pass filter, and normalizes peak loudness to -1 dBFS.",
      },
    ],
  },
  {
    id: "video-extractor",
    num: "04",
    title: "Video Extractor & Speaker Separation",
    subtitle: "Extract clear speech from video, separate speakers, crop video/audio, and send to cloning.",
    category: "Extractor",
    items: [
      {
        heading: "Speaker Separation",
        body: "Enable Analyze & separate different speaker voices to cluster speaking turns by MFCC timbre and pitch (F0), saving full audio plus one WAV per speaker.",
      },
      {
        heading: "Crop Video & Download",
        body: "Set Start/End timestamps directly from the video preview and export a trimmed video file via lossless FFmpeg stream-copy.",
      },
    ],
  },
  {
    id: "every-option",
    num: "05",
    title: "Every Studio Option Explained",
    subtitle: "Definitions for Single/Long/Multi-Speaker, Emotion Style, Vocal Cues, and DSP Faders.",
    category: "Synthesize",
    items: [
      {
        heading: "Single Prompt / Long Script / Multi-Speaker",
        body: "Single Prompt renders one block; Long Script splits multi-line scripts into separate clips; Multi-Speaker assigns different voice profiles per line and stitches a conversation.",
      },
      {
        heading: "Vocal Cues (<breath>, <laugh>)",
        body: "Click any cue chip to insert expressive non-speech tags at your cursor position.",
      },
      {
        heading: "Interactive Waveform & Transport",
        body: "Click anywhere on a waveform to seek, drag on Record & Edit's waveform to crop, use -5s/+5s skip, Loop, and Volume controls.",
      },
    ],
  },
];

export function DocsTab() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("All");
  const [activeId, setActiveId] = useState(DOC_SECTIONS[0].id);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return DOC_SECTIONS.filter((sec) => {
      if (category !== "All" && sec.category !== category) return false;
      if (!q) return true;
      return (
        sec.title.toLowerCase().includes(q) ||
        sec.subtitle.toLowerCase().includes(q) ||
        sec.items.some((it) => it.heading.toLowerCase().includes(q) || it.body.toLowerCase().includes(q))
      );
    });
  }, [query, category]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-blue-500" />
            Documentation &amp; Studio Setup Guide
          </h2>
          <p className="text-xs text-[var(--studio-muted)]">
            How local voice cloning, video speaker extraction, live DSP shaping, and offline setup work across SonicLab Studio.
          </p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-[var(--studio-hint)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter controls or topics..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[var(--studio-panel)] border border-[var(--studio-border)] text-xs"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
        {/* LEFT CONTENTS SIDEBAR */}
        <aside className="md:col-span-4 lg:col-span-3 rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-4 flex flex-col gap-2">
          <div className="text-xs font-bold text-[var(--studio-muted)] pb-1">Contents</div>
          {DOC_SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => {
                setActiveId(sec.id);
                document.getElementById(`doc-${sec.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className={`text-left p-2.5 rounded-lg border transition cursor-pointer ${
                activeId === sec.id
                  ? "bg-[var(--studio-panel-2)] border-blue-500/40"
                  : "bg-[var(--studio-well)] border-[var(--studio-border)] hover:border-[var(--studio-border-strong)]"
              }`}
            >
              <div className="text-xs font-bold">{sec.num}. {sec.title}</div>
              <div className="text-[11px] text-[var(--studio-hint)] mt-0.5 line-clamp-2">{sec.subtitle}</div>
            </button>
          ))}
          <div className="flex flex-wrap gap-1.5 pt-2 border-t border-[var(--studio-border)]">
            {["All", "Workflow", "AI Models", "Extractor", "Synthesize"].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                  category === cat
                    ? "bg-blue-600 text-white"
                    : "bg-[var(--studio-panel-2)] border border-[var(--studio-border)] text-[var(--studio-muted)]"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </aside>

        {/* RIGHT DOC CARDS */}
        <div className="md:col-span-8 lg:col-span-9 flex flex-col gap-3">
          {filtered.map((sec) => (
            <section
              key={sec.id}
              id={`doc-${sec.id}`}
              className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-sm flex flex-col gap-3"
            >
              <div>
                <h3 className="text-sm font-bold">{sec.num}. {sec.title}</h3>
                <p className="text-xs text-[var(--studio-muted)] mt-0.5">{sec.subtitle}</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {sec.items.map((item) => (
                  <div key={item.heading} className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-3">
                    <div className="text-xs font-bold mb-1">{item.heading}</div>
                    <p className="text-[11px] text-[var(--studio-muted)] leading-relaxed">{item.body}</p>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
