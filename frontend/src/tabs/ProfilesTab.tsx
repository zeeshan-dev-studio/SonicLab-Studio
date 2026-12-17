import { useState } from "react";
import { CheckCircle2, FolderPlus, Pencil, Play, Plus, Trash2, UserPlus, Users } from "lucide-react";
import { api } from "../lib/api";
import { StudioPlayer } from "../components/StudioPlayer";
import type { AudioFileItem, VoiceProfile } from "../types/studio";

interface ProfilesTabProps {
  profiles: VoiceProfile[];
  rawFiles: AudioFileItem[];
  cleanedFiles: AudioFileItem[];
  onRefreshProfiles: (selectName?: string) => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  onUseProfile: (name: string) => void;
  showToast: (msg: string, isError?: boolean) => void;
  confirmAction: (msg: string, opts?: { title?: string; confirmText?: string; danger?: boolean }) => Promise<boolean>;
  promptAction: (msg: string, defaultVal?: string, title?: string) => Promise<string | null>;
}

export function ProfilesTab({
  profiles,
  rawFiles,
  cleanedFiles,
  onRefreshProfiles,
  onRefreshStatus,
  onUseProfile,
  showToast,
  confirmAction,
  promptAction,
}: ProfilesTabProps) {
  const [newName, setNewName] = useState("");
  const [targetProfile, setTargetProfile] = useState("");
  const [checkedRaw, setCheckedRaw] = useState<string[]>([]);
  const [checkedCleaned, setCheckedCleaned] = useState<string[]>([]);

  const effectiveTarget = targetProfile && profiles.some((p) => p.name === targetProfile)
    ? targetProfile
    : profiles[0]?.name ?? "";

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return showToast("Enter a profile name first.", true);
    try {
      const created = await api<VoiceProfile>("/api/profiles/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile_name: trimmed, cleaned_filenames: [], raw_filenames: [] }),
      });
      setNewName("");
      setTargetProfile(created.name);
      showToast(`Created profile "${created.name}"`);
      await onRefreshProfiles(created.name);
      await onRefreshStatus();
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleAddSamples = async () => {
    if (!effectiveTarget) return showToast("Create or select a profile first.", true);
    if (!checkedRaw.length && !checkedCleaned.length) {
      return showToast("Check at least one audio file to add.", true);
    }
    try {
      const res = await api<{ added: string[] }>(`/api/profiles/${encodeURIComponent(effectiveTarget)}/samples`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cleaned_filenames: checkedCleaned, raw_filenames: checkedRaw }),
      });
      setCheckedRaw([]);
      setCheckedCleaned([]);
      showToast(`Added ${res.added.length} sample(s) to "${effectiveTarget}".`);
      await onRefreshProfiles(effectiveTarget);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const toggleItem = (list: string[], setList: (v: string[]) => void, name: string) => {
    setList(list.includes(name) ? list.filter((x) => x !== name) : [...list, name]);
  };

  return (
    <div className="space-y-5">
      {profiles.length === 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-xl bg-[var(--studio-panel)] border border-blue-500/30 text-sm text-[var(--studio-muted)]">
          <div><strong className="text-blue-400">Step 1:</strong> Create a Voice Profile below.</div>
          <div><strong className="text-blue-400">Step 2:</strong> Record, upload, or extract clean audio in <em>Record &amp; Edit</em>.</div>
          <div><strong className="text-blue-400">Step 3:</strong> Generate immediately with F5-TTS or Qwen3-TTS.</div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
          <h2 className="text-base font-bold pb-2.5 border-b border-[var(--studio-border)] flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-blue-500" />
            Create Profile &amp; Add Voice Samples
          </h2>
          <p className="text-xs text-[var(--studio-muted)]">
            Create a profile first, then record or upload voice samples for that person. Samples are ready immediately for zero-shot voice cloning.
          </p>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="profile-name-input" className="text-xs font-semibold text-[var(--studio-muted)]">
              1. Create New Profile
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="profile-name-input"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleCreate();
                  }
                }}
                placeholder="e.g. Zeeshan"
                className="flex-1 min-w-[160px] px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={handleCreate}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition active:scale-[0.98] cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
                Create Profile
              </button>
            </div>
          </div>

          <hr className="border-[var(--studio-border)]" />

          <div className="flex flex-col gap-1.5">
            <label htmlFor="target-profile-select" className="text-xs font-semibold text-[var(--studio-muted)]">
              2. Add Existing Samples to Profile
            </label>
            <select
              id="target-profile-select"
              value={effectiveTarget}
              onChange={(e) => setTargetProfile(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] text-sm focus:outline-none focus:border-blue-500"
            >
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>{p.name}</option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-[var(--studio-muted)]">
              Select Raw or Cleaned Audio (<code>audio_raw/</code> &amp; <code>audio_cleaned/</code>)
            </span>
            <div className="max-h-44 overflow-y-auto p-2 rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] flex flex-col gap-1">
              {!rawFiles.length && !cleanedFiles.length ? (
                <div className="text-xs text-[var(--studio-muted)] p-1">No recordings yet. Upload or record in Record &amp; Edit first.</div>
              ) : (
                <>
                  {rawFiles.map((f) => (
                    <label key={`raw-${f.name}`} className="flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-white/5 text-xs cursor-pointer">
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checkedRaw.includes(f.name)}
                          onChange={() => toggleItem(checkedRaw, setCheckedRaw, f.name)}
                          className="accent-blue-500 shrink-0"
                        />
                        <code className="px-1.5 py-0.5 rounded bg-white/5 border border-[var(--studio-border)] text-[10px] shrink-0 whitespace-nowrap">RAW</code>
                        <span className="truncate">{f.name}</span>
                      </span>
                      <span className="font-mono text-[11px] text-[var(--studio-hint)] shrink-0">{f.size_kb} KB</span>
                    </label>
                  ))}
                  {cleanedFiles.map((f) => (
                    <label key={`clean-${f.name}`} className="flex items-center justify-between gap-2 px-2 py-1 rounded-md hover:bg-white/5 text-xs cursor-pointer">
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checkedCleaned.includes(f.name)}
                          onChange={() => toggleItem(checkedCleaned, setCheckedCleaned, f.name)}
                          className="accent-blue-500 shrink-0"
                        />
                        <code className="px-1.5 py-0.5 rounded bg-white/5 border border-[var(--studio-border)] text-[10px] shrink-0 whitespace-nowrap">CLEANED</code>
                        <span className="truncate">{f.name}</span>
                      </span>
                      <span className="font-mono text-[11px] text-[var(--studio-hint)] shrink-0">{f.size_kb} KB</span>
                    </label>
                  ))}
                </>
              )}
            </div>
            <span className="text-[11px] text-[var(--studio-hint)]">
              Raw files are automatically converted to 24 kHz WAV for F5-TTS &amp; Qwen3-TTS.
            </span>
          </div>

          <button
            type="button"
            onClick={handleAddSamples}
            className="w-full py-2 rounded-lg text-sm font-semibold bg-[var(--studio-panel-2)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer inline-flex items-center justify-center gap-2"
          >
            <FolderPlus className="w-4 h-4 text-blue-400" />
            Add Selected Samples to Profile
          </button>
        </div>

        <div className="rounded-xl bg-[var(--studio-panel)] border border-[var(--studio-border)] p-5 shadow-md flex flex-col gap-4">
          <h2 className="text-base font-bold pb-2.5 border-b border-[var(--studio-border)] flex items-center gap-2">
            <Users className="w-4 h-4 text-blue-500" />
            Saved Voice Profiles (<code>voice_profiles/</code>)
          </h2>
          <p className="text-xs text-[var(--studio-muted)]">
            Any profile with at least one sample is immediately ready for <strong>F5-TTS</strong> and <strong>Qwen3-TTS</strong>—no training required.
          </p>

          <div className="flex flex-col gap-3 max-h-[540px] overflow-y-auto pr-1">
            {!profiles.length ? (
              <div className="text-sm text-[var(--studio-muted)]">No voice profiles saved yet. Create one on the left.</div>
            ) : (
              profiles.map((p) => (
                <div key={p.name} className="rounded-xl bg-[var(--studio-panel-2)] border border-[var(--studio-border)] p-3.5 flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <strong className="text-sm font-bold">{p.name}</strong>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-medium border ${
                          p.sample_count > 0
                            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
                            : "bg-[var(--studio-well)] border-[var(--studio-border)] text-[var(--studio-muted)]"
                        }`}
                      >
                        {p.sample_count > 0 && <CheckCircle2 className="w-3 h-3" />}
                        {p.sample_count > 0 ? "Ready" : "No Samples"}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {p.sample_count > 0 && (
                        <button
                          type="button"
                          onClick={() => onUseProfile(p.name)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition cursor-pointer"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          Use
                        </button>
                      )}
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
                            showToast(`Renamed profile to "${updated.name}"`);
                            await onRefreshProfiles(updated.name);
                          } catch (err) {
                            showToast((err as Error).message, true);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--studio-panel)] border border-[var(--studio-border)] hover:border-[var(--studio-border-strong)] transition cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!(await confirmAction(`Delete profile "${p.name}" and all its stored voice samples?`))) return;
                          try {
                            await api(`/api/profiles/${encodeURIComponent(p.name)}`, { method: "DELETE" });
                            showToast(`Deleted profile ${p.name}`);
                            await onRefreshProfiles();
                            await onRefreshStatus();
                          } catch (err) {
                            showToast((err as Error).message, true);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 transition cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        Delete
                      </button>
                    </div>
                  </div>
                  <div className="text-xs text-[var(--studio-muted)]">Samples: {p.sample_count}</div>
                  <div className="flex flex-col gap-2 pt-2 border-t border-[var(--studio-border)]">
                    {!p.samples.length ? (
                      <div className="text-xs text-[var(--studio-hint)]">
                        No voice samples yet. Select raw or cleaned audio on the left and click &quot;Add Selected Samples&quot;.
                      </div>
                    ) : (
                      p.samples.map((s) => (
                        <div key={s.name} className="rounded-lg bg-[var(--studio-well)] border border-[var(--studio-border)] p-2.5 flex flex-col gap-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="break-all">
                              {s.name} <span className="font-mono text-[var(--studio-hint)]">({s.size_kb} KB)</span>
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!(await confirmAction(`Delete sample "${s.name}" from "${p.name}"?`))) return;
                                try {
                                  await api(`/api/profiles/${encodeURIComponent(p.name)}/samples/${encodeURIComponent(s.name)}`, {
                                    method: "DELETE",
                                  });
                                  showToast(`Removed ${s.name} from ${p.name}`);
                                  await onRefreshProfiles(p.name);
                                } catch (err) {
                                  showToast((err as Error).message, true);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 transition cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete Voice
                            </button>
                          </div>
                          <StudioPlayer src={s.url} />
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
