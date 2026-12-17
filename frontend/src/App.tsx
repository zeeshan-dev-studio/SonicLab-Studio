import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./lib/api";
import { ModalDialog, type ModalRequest } from "./components/ModalDialog";
import { TabNav } from "./components/TabNav";
import { Topbar } from "./components/Topbar";
import { BatchTab } from "./tabs/BatchTab";
import { EditorTab } from "./tabs/EditorTab";
import { GeneratorTab } from "./tabs/GeneratorTab";
import { ModelsTab } from "./tabs/ModelsTab";
import { ProfilesTab } from "./tabs/ProfilesTab";
import { VideoTab } from "./tabs/VideoTab";
import type { AudioFileItem, GenHistoryItem, ModelInfo, ModelsPayload, StatusResponse, TabId, VoiceProfile } from "./types/studio";

export function App() {
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    return localStorage.getItem("vc_theme") === "light" ? "light" : "dark";
  });
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    if (window.location.pathname === "/models" || window.location.hash === "#models") return "models";
    return "profiles";
  });

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [rawFiles, setRawFiles] = useState<AudioFileItem[]>([]);
  const [cleanedFiles, setCleanedFiles] = useState<AudioFileItem[]>([]);
  const [outputs, setOutputs] = useState<AudioFileItem[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [totalDiskBytes, setTotalDiskBytes] = useState(0);

  const [selectedRawFile, setSelectedRawFile] = useState("");
  const [selectedProfile, setSelectedProfile] = useState("");
  const [genSpeed, setGenSpeed] = useState(1.0);
  const [genTemp, setGenTemp] = useState(0.7);
  const [genRep, setGenRep] = useState(5.0);
  const [history, setHistory] = useState<GenHistoryItem[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("vc_gen_history") || "[]");
    } catch {
      return [];
    }
  });

  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [modalReq, setModalReq] = useState<ModalRequest | null>(null);
  const modalResolverRef = useRef<((res: string | boolean | null) => void) | null>(null);
  const sseRef = useRef<EventSource | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("vc_theme", theme);
  }, [theme]);

  const showToast = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const confirmAction = useCallback((message: string, opts?: { title?: string; confirmText?: string; danger?: boolean }) => {
    return new Promise<boolean>((resolve) => {
      modalResolverRef.current = (res) => resolve(Boolean(res));
      setModalReq({
        title: opts?.title || "Confirm Action",
        message,
        confirmText: opts?.confirmText || "Delete",
        danger: opts?.danger ?? true,
        inputValue: null,
      });
    });
  }, []);

  const promptAction = useCallback((message: string, defaultVal = "", title = "Rename") => {
    return new Promise<string | null>((resolve) => {
      modalResolverRef.current = (res) => resolve(typeof res === "string" ? res : null);
      setModalReq({
        title,
        message,
        confirmText: "Save",
        danger: false,
        inputValue: defaultVal,
      });
    });
  }, []);

  const refreshStatus = useCallback(async () => {
    const s = await api<StatusResponse>("/api/status");
    setStatus(s);
  }, []);

  const refreshProfiles = useCallback(async (selectName?: string) => {
    const list = await api<VoiceProfile[]>("/api/profiles");
    setProfiles(list);
    if (selectName) setSelectedProfile(selectName);
  }, []);

  const refreshFiles = useCallback(async () => {
    const [raw, cleaned] = await Promise.all([
      api<AudioFileItem[]>("/api/audio/raw"),
      api<AudioFileItem[]>("/api/audio/cleaned"),
    ]);
    setRawFiles(raw);
    setCleanedFiles(cleaned);
    setSelectedRawFile((prev) => (prev && raw.some((f) => f.name === prev) ? prev : raw[0]?.name ?? ""));
  }, []);

  const refreshOutputs = useCallback(async () => {
    const files = await api<AudioFileItem[]>("/api/outputs");
    setOutputs(files);
    const names = new Set(files.map((f) => f.name));
    setHistory((prev) => {
      const pruned = prev.filter((item) => names.has(item.primary_file));
      if (pruned.length !== prev.length) {
        localStorage.setItem("vc_gen_history", JSON.stringify(pruned));
      }
      return pruned;
    });
  }, []);

  const applyModelsPayload = useCallback((payload: ModelsPayload) => {
    setModels(payload.models || []);
    setTotalDiskBytes(payload.total_disk_bytes || 0);
    const anyDl = (payload.models || []).some((m) => m.download?.status === "downloading");
    if (anyDl && !sseRef.current) {
      const es = new EventSource("/api/models/stream");
      sseRef.current = es;
      es.onmessage = (ev) => {
        try {
          applyModelsPayload(JSON.parse(ev.data) as ModelsPayload);
        } catch {
          // ignore
        }
      };
      es.onerror = () => {
        es.close();
        sseRef.current = null;
      };
    } else if (!anyDl && sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
      refreshStatus().catch(() => {});
    }
  }, [refreshStatus]);

  const refreshModels = useCallback(async () => {
    const data = await api<ModelsPayload>("/api/models");
    applyModelsPayload(data);
  }, [applyModelsPayload]);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshStatus(), refreshProfiles(), refreshFiles(), refreshOutputs(), refreshModels()]);
  }, [refreshStatus, refreshProfiles, refreshFiles, refreshOutputs, refreshModels]);

  useEffect(() => {
    refreshAll().catch((e) => showToast((e as Error).message, true));
    return () => {
      sseRef.current?.close();
    };
  }, [refreshAll, showToast]);

  const anyDownloading = models.some((m) => m.download?.status === "downloading");

  return (
    <div className="min-h-screen flex flex-col">
      <Topbar
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        onUnloadModels={async () => {
          try {
            await api("/api/models/unload", { method: "POST" });
            await refreshStatus();
            await refreshModels();
            showToast("Unloaded models and freed GPU/RAM.");
          } catch (err) {
            showToast((err as Error).message, true);
          }
        }}
        status={status}
        anyDownloading={anyDownloading}
      />

      <TabNav
        activeTab={activeTab}
        onSelect={(tab) => {
          setActiveTab(tab);
          if (tab === "models") refreshModels().catch(() => {});
        }}
      />

      <main className="w-full max-w-[1340px] mx-auto px-4 md:px-7 py-6 pb-16 flex-1">
        {activeTab === "profiles" && (
          <ProfilesTab
            profiles={profiles}
            rawFiles={rawFiles}
            cleanedFiles={cleanedFiles}
            onRefreshProfiles={refreshProfiles}
            onRefreshStatus={refreshStatus}
            onUseProfile={(name) => {
              setSelectedProfile(name);
              setActiveTab("generator");
            }}
            showToast={showToast}
            confirmAction={confirmAction}
            promptAction={promptAction}
          />
        )}

        {activeTab === "editor" && (
          <EditorTab
            profiles={profiles}
            rawFiles={rawFiles}
            cleanedFiles={cleanedFiles}
            selectedRawFile={selectedRawFile}
            onSelectRawFile={setSelectedRawFile}
            selectedProfile={selectedProfile}
            onSelectProfile={setSelectedProfile}
            onGoProfiles={() => setActiveTab("profiles")}
            onGoVideo={() => setActiveTab("video")}
            onUseInGenerator={(prof) => {
              if (prof) setSelectedProfile(prof);
              setActiveTab("generator");
            }}
            onRefreshAll={refreshAll}
            showToast={showToast}
            confirmAction={confirmAction}
          />
        )}

        {activeTab === "video" && (
          <VideoTab
            profiles={profiles}
            onExtracted={async (filename, added) => {
              await refreshFiles();
              setSelectedRawFile(filename);
              if (added) await refreshProfiles();
              await refreshStatus();
            }}
            onOpenInEditor={async (filename) => {
              setSelectedRawFile(filename);
              setActiveTab("editor");
            }}
            onRefreshProfiles={refreshProfiles}
            showToast={showToast}
            promptAction={promptAction}
          />
        )}

        {activeTab === "generator" && (
          <GeneratorTab
            profiles={profiles}
            status={status}
            selectedProfile={selectedProfile}
            onSelectProfile={setSelectedProfile}
            genSpeed={genSpeed}
            setGenSpeed={setGenSpeed}
            genTemp={genTemp}
            setGenTemp={setGenTemp}
            genRep={genRep}
            setGenRep={setGenRep}
            history={history}
            onHistoryChange={(items) => {
              setHistory(items);
              localStorage.setItem("vc_gen_history", JSON.stringify(items));
            }}
            onGoModels={() => setActiveTab("models")}
            onRefreshOutputs={refreshOutputs}
            onRefreshStatus={refreshStatus}
            showToast={showToast}
            confirmAction={confirmAction}
          />
        )}

        {activeTab === "batch" && (
          <BatchTab
            profiles={profiles}
            outputs={outputs}
            languages={status?.languages || [{ code: "en", name: "English" }]}
            genSpeed={genSpeed}
            genTemp={genTemp}
            genRep={genRep}
            onRefreshOutputs={refreshOutputs}
            showToast={showToast}
            confirmAction={confirmAction}
          />
        )}

        {activeTab === "models" && (
          <ModelsTab
            models={models}
            totalDiskBytes={totalDiskBytes}
            onRefreshModels={refreshModels}
            onRefreshStatus={refreshStatus}
            showToast={showToast}
            confirmAction={confirmAction}
          />
        )}
      </main>

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-2.5 rounded-xl text-sm font-medium shadow-xl border ${
            toast.isError
              ? "bg-red-950/95 border-red-500 text-red-100"
              : "bg-[var(--studio-panel)] border-blue-500/40 text-[var(--studio-text)]"
          }`}
        >
          {toast.msg}
        </div>
      )}

      <ModalDialog
        request={modalReq}
        onResolve={(res) => {
          setModalReq(null);
          modalResolverRef.current?.(res);
          modalResolverRef.current = null;
        }}
      />
    </div>
  );
}

export default App;
