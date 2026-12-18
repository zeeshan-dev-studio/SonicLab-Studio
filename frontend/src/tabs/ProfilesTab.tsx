import { useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Film,
  Mic,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Upload,
  UserPlus,
  Users,
} from "lucide-react";
import { api, formatDateTimeStamp } from "../lib/api";
import { useElapsedTimer } from "../lib/useElapsedTimer";
import { StudioPlayer } from "../components/StudioPlayer";
import type { AudioFileItem, VoiceProfile } from "../types/studio";

interface ProfilesTabProps {
  profiles: VoiceProfile[];
  rawFiles: AudioFileItem[];
  cleanedFiles: AudioFileItem[];
  onRefreshProfiles: (selectName?: string) => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  onUseProfile: (name: string) => void;
  onGoVideo: () => void;
  showToast: (msg: string, isError?: boolean) => void;
  confirmAction: (msg: string, opts?: { title?: string; confirmText?: string; danger?: boolean }) => Promise<boolean>;
  promptAction: (msg: string, defaultVal?: string, title?: string) => Promise<string | null>;
}

export function ProfilesTab({
  profiles,
  onRefreshProfiles,
  onRefreshStatus,
  onUseProfile,
  onGoVideo,
  showToast,
  confirmAction,
  promptAction,
}: ProfilesTabProps) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [accent, setAccent] = useState("Auto / Match Voice");
  const [transcript, setTranscript] = useState("");
  const [autoClean, setAutoClean] = useState(true);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const saveTimer = useElapsedTimer();

  // Mic recording inside Add Voice Profile
  const [recording, setRecording] = useState(false);
  const [micSec, setMicSec] = useState(0);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const [expandedClips, setExpandedClips] = useState<Record<string, boolean>>({});
  const importRef = useRef<HTMLInputElement | null>(null);

  const toggleMic = async () => {
    if (recording && recRef.current) {
      recRef.current.stop();
      if (timerRef.current) clearInterval(timerRef.current);
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunksRef.current = [];
      const rec = new MediaRecorder(stream);
      recRef.current = rec;
      rec.ondataavailable = (ev) => ev.data.size && chunksRef.current.push(ev.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        const f = new File([blob], `mic_${formatDateTimeStamp()}.webm`, { type: "audio/webm" });
        setPendingFile(f);
        showToast("Captured microphone clip. Click Save Voice Profile to store it.");
      };
      rec.start();
      setMicSec(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => setMicSec((s) => s + 1), 1000);
    } catch (err) {
      showToast(`Microphone error: ${(err as Error).message}`, true);
    }
  };

  const handleSaveProfile = async () => {
    const cleanName = name.trim();
    if (!cleanName) return showToast("Enter a Profile Name first.", true);
    setSaving(true);
    saveTimer.startTimer();
    try {
      const created = await api<VoiceProfile>("/api/profiles/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profile_name: cleanName,
          role: role.trim(),
          accent,
          transcript: transcript.trim(),
          cleaned_filenames: [],
          raw_filenames: [],
        }),
      });
      if (pendingFile) {
        const form = new FormData();
        form.append("file", pendingFile);
        form.append("auto_clean", autoClean ? "true" : "false");
        await api(`/api/profiles/${encodeURIComponent(created.name)}/upload`, {
          method: "POST",
          body: form,
        });
      }
      setName("");
      setRole("");
      setTranscript("");
      setPendingFile(null);
      showToast(`Saved voice profile "${created.name}"`);
      await onRefreshProfiles(created.name);
      await onRefreshStatus();
    } catch (err) {
      showToast((err as Error).message, true);
    } finally {
      saveTimer.stopTimer();
      setSaving(false);
    }
  };

  const handleExportProfileJson = (p: VoiceProfile) => {
    const blob = new Blob([JSON.stringify(p, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${p.name}.timbre.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text()) as Partial<VoiceProfile>;
      if (!parsed.name) throw new Error("Invalid profile JSON.");
      await api("/api/profiles/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profile_name: parsed.name,
          role: parsed.role || "",
          accent: parsed.accent || "",
          transcript: parsed.transcript || "",
        }),
      });
      showToast(`Imported profile metadata "${parsed.name}"`);
      await onRefreshProfiles(parsed.name);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight">Voice Profiles &amp; Sample Library</h2>
          <p className="text-xs text-[var(--studio-muted)]">
            Create, edit, or delete voice profiles. Upload or record clips, auto-clean silence, and store spoken transcripts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(saving || saveTimer.lastElapsedSec !== null) && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-mono text-xs font-semibold bg-blue-500/15 border border-blue-500/30 text-blue-400">
              <Clock className="w-3.5 h-3.5" />
              {saving ? `Saving ${saveTimer.elapsedSec.toFixed(1)}s` : `Processed in ${(saveTimer.lastElapsedSec ?? 0).toFixed(1)}s`}
            </span>
          )}
          <button
            type="button"
            onClick={onGoVideo}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
          >
            <Film className="w-3.5 h-3.5 text-blue-400" /> Extract from Video
          </button>
          <button
            type="button"
            onClick={() => importRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" /> Import JSON
          </button>
          <input ref={importRef} type="file" accept=".json" onChange={handleImportJson} className="hidden" />
          <span className="px-2.5 py-1 rounded-md font-mono text-xs bg-[var(--studio-panel)] border border-[var(--studio-border)] text-[var(--studio-muted)]">
            {profiles.length} {profiles.length === 1 ? "Voice" : "Voices"}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: ADD VOICE PROFILE */}
        <div className="lg:col-span-5 rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-sm flex flex-col gap-3.5">
          <div className="flex items-center gap-2 pb-2 border-b border-[var(--studio-border)]">
            <UserPlus className="w-4 h-4 text-blue-500" />
            <div>
              <h3 className="text-sm font-bold">Add Voice Profile</h3>
              <p className="text-[11px] text-[var(--studio-hint)]">Supports 15s–5min clips with auto-clean</p>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="vp-name" className="text-xs font-semibold text-[var(--studio-muted)]">Profile Name</label>
            <input
              id="vp-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Zeeshan — Storytelling, Founder Narration"
              className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="vp-role" className="text-xs font-semibold text-[var(--studio-muted)]">Role / Style</label>
              <input
                id="vp-role"
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="e.g. Calm Host"
                className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="vp-accent" className="text-xs font-semibold text-[var(--studio-muted)]">Default Accent</label>
              <select
                id="vp-accent"
                value={accent}
                onChange={(e) => setAccent(e.target.value)}
                className="px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm"
              >
                <option value="Auto / Match Voice">Auto / Match Voice</option>
                <option value="Neutral English">Neutral English</option>
                <option value="Indian English">Indian English</option>
                <option value="American English">American English</option>
                <option value="British English">British English</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-[var(--studio-muted)]">Voice Sample (Optional at creation)</span>
            <div className="grid grid-cols-2 gap-2">
              <label className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-blue-400" />
                Upload Clip(s)
                <input
                  type="file"
                  accept="audio/*"
                  onChange={(e) => setPendingFile(e.target.files?.[0] || null)}
                  className="sr-only"
                />
              </label>
              <button
                type="button"
                onClick={toggleMic}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border cursor-pointer ${
                  recording
                    ? "bg-red-500/15 border-red-500/40 text-red-400"
                    : "bg-[var(--studio-panel-2)] border-[var(--studio-border)] hover:border-[var(--studio-border-strong)]"
                }`}
              >
                {recording ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-3.5 h-3.5 text-red-400" />}
                {recording ? `Stop (${micSec}s)` : "Record Mic"}
              </button>
            </div>
            {pendingFile && (
              <div className="text-[11px] font-mono text-emerald-400 truncate">Ready to attach: {pendingFile.name}</div>
            )}
          </div>

          <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs cursor-pointer">
            <span>Auto-clean silence &amp; normalize (-1 dBFS)</span>
            <input type="checkbox" checked={autoClean} onChange={(e) => setAutoClean(e.target.checked)} className="accent-blue-500" />
          </label>

          <div className="flex flex-col gap-1">
            <label htmlFor="vp-transcript" className="text-xs font-semibold text-[var(--studio-muted)]">Spoken Transcript (Offline Cloning)</label>
            <textarea
              id="vp-transcript"
              rows={2}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="Type the spoken words in your sample for sharper Qwen3/F5 cloning..."
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-xs"
            />
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={handleSaveProfile}
            className="w-full py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition cursor-pointer inline-flex items-center justify-center gap-2"
          >
            <Plus className="w-4 h-4" />
            {saving ? "Saving..." : "Save Voice Profile"}
          </button>
        </div>

        {/* RIGHT: SAVED PROFILE CARDS */}
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {!profiles.length ? (
            <div className="sm:col-span-2 rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-6 text-sm text-[var(--studio-muted)] flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-400" /> No voice profiles saved yet. Create one on the left.
            </div>
          ) : (
            profiles.map((p) => {
              const isExpanded = Boolean(expandedClips[p.name]);
              const initial = (p.name[0] || "V").toUpperCase();
              return (
                <div key={p.name} className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-4 shadow-sm flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-blue-600/15 border border-blue-500/30 text-blue-400 font-bold text-sm flex items-center justify-center shrink-0">
                        {initial}
                      </div>
                      <div className="min-w-0">
                        <strong className="text-sm font-bold block truncate">{p.name}</strong>
                        <div className="text-[11px] text-[var(--studio-hint)] truncate">
                          {p.role || "Cloned Voice"} &bull; {p.accent || "Auto"} &bull; {p.sample_count} {p.sample_count === 1 ? "clip" : "clips"}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const next = await promptAction(`Rename profile "${p.name}" to:`, p.name, "Rename Profile");
                        if (!next || next.trim() === p.name) return;
                        try {
                          const updated = await api<VoiceProfile>(`/api/profiles/${encodeURIComponent(p.name)}/rename`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ new_name: next.trim() }),
                          });
                          showToast(`Renamed to "${updated.name}"`);
                          await onRefreshProfiles(updated.name);
                        } catch (err) {
                          showToast((err as Error).message, true);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-xs text-[var(--studio-muted)] hover:text-[var(--studio-text)] cursor-pointer shrink-0"
                    >
                      <Pencil className="w-3 h-3" /> Edit
                    </button>
                  </div>

                  {p.transcript && (
                    <div className="px-2.5 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-[11px] italic text-[var(--studio-muted)] line-clamp-2">
                      &ldquo;{p.transcript}&rdquo;
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="inline-flex items-center gap-1 text-blue-400 font-semibold cursor-pointer hover:underline">
                      <Plus className="w-3 h-3" /> Add Audio
                      <input
                        type="file"
                        accept="audio/*"
                        className="sr-only"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (!f) return;
                          const form = new FormData();
                          form.append("file", f);
                          form.append("auto_clean", "true");
                          try {
                            await api(`/api/profiles/${encodeURIComponent(p.name)}/upload`, { method: "POST", body: form });
                            showToast(`Added audio clip to "${p.name}"`);
                            await onRefreshProfiles(p.name);
                          } catch (err) {
                            showToast((err as Error).message, true);
                          }
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setExpandedClips((prev) => ({ ...prev, [p.name]: !prev[p.name] }))}
                      className="inline-flex items-center gap-1 text-[var(--studio-muted)] hover:text-[var(--studio-text)] cursor-pointer"
                    >
                      Clips ({p.sample_count}) {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="flex flex-col gap-2 pt-2 border-t border-[var(--studio-border)]">
                      {!p.samples.length ? (
                        <div className="text-xs text-[var(--studio-hint)]">No audio clips yet.</div>
                      ) : (
                        p.samples.map((s) => (
                          <div key={s.name} className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-2 flex flex-col gap-1.5">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="truncate">{s.name} ({s.size_kb} KB)</span>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!(await confirmAction(`Delete sample "${s.name}" from "${p.name}"?`))) return;
                                  await api(`/api/profiles/${encodeURIComponent(p.name)}/samples/${encodeURIComponent(s.name)}`, { method: "DELETE" });
                                  showToast(`Removed ${s.name}`);
                                  await onRefreshProfiles(p.name);
                                }}
                                className="text-red-400 hover:underline cursor-pointer shrink-0"
                              >
                                Remove
                              </button>
                            </div>
                            <StudioPlayer src={s.url} />
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--studio-border)] mt-auto">
                    {p.sample_count > 0 ? (
                      <button
                        type="button"
                        onClick={() => onUseProfile(p.name)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Use Voice
                      </button>
                    ) : (
                      <span className="text-[11px] text-[var(--studio-hint)]">Add a clip to use</span>
                    )}
                    <div className="flex items-center gap-1.5">
                      {p.samples[0] && (
                        <button
                          type="button"
                          onClick={() => setExpandedClips((prev) => ({ ...prev, [p.name]: true }))}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
                        >
                          <Play className="w-3 h-3" /> Sample
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleExportProfileJson(p)}
                        title="Export profile JSON"
                        className="p-1.5 rounded-md bg-[var(--studio-panel-2)] border border-[var(--studio-border)] cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!(await confirmAction(`Delete profile "${p.name}" and all its samples?`))) return;
                          await api(`/api/profiles/${encodeURIComponent(p.name)}`, { method: "DELETE" });
                          showToast(`Deleted profile ${p.name}`);
                          await onRefreshProfiles();
                          await onRefreshStatus();
                        }}
                        title="Delete profile"
                        className="p-1.5 rounded-md bg-red-500/10 border border-red-500/30 text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
