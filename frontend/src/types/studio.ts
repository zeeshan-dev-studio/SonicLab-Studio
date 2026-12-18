export type TabId = "synthesize" | "profiles" | "editor" | "video" | "models" | "docs";

export type EngineId = "f5-tts" | "qwen3-tts" | "qwen3-tts-1.7b" | "qwen3-voicedesign";

export interface LanguageOption {
  code: string;
  name: string;
}

export interface StatusResponse {
  device: string;
  f5_loaded: boolean;
  qwen3_loaded: boolean;
  qwen3_17b_loaded: boolean;
  qwen3_vd_loaded: boolean;
  f5_cached: boolean;
  qwen3_cached: boolean;
  qwen3_17b_cached: boolean;
  qwen3_vd_cached: boolean;
  stage: string;
  languages: LanguageOption[];
  counts: {
    raw: number;
    cleaned: number;
    profiles: number;
    outputs: number;
  };
}

export interface AudioFileItem {
  name: string;
  size_kb: number;
  modified_at: string;
  url?: string;
}

export interface ProfileSample {
  name: string;
  size_kb: number;
  url: string;
}

export interface VoiceProfile {
  name: string;
  ready: boolean;
  sample_count: number;
  samples: ProfileSample[];
  role?: string;
  accent?: string;
  transcript?: string;
  created_at: string;
}

export interface AudioStats {
  duration_sec: number;
  sample_rate: number;
  peak_dbfs: number;
  rms_dbfs: number;
}

export interface InspectResult {
  filename: string;
  url: string;
  stats: AudioStats;
  peaks: number[];
  added_to_profile?: { profile: string; sample: string } | null;
}

export interface SynthesizeResponse {
  stem: string;
  files: string[];
  primary_file: string;
  duration_sec: number;
  chunks: number;
  elapsed_sec: number;
  engine: string;
  segments?: { speaker?: string; text: string; start: number; end: number }[];
  urls: Record<string, string>;
}

export interface GenHistoryItem {
  primary_file: string;
  urls: Record<string, string>;
  engine: string;
  profile: string;
  speed: string;
  temperature: string;
  repetition_penalty: string;
  pitch: string;
  duration_sec: number;
  elapsed_sec: number;
  textPreview: string;
  fullText?: string;
  segments?: { speaker?: string; text: string; start: number; end: number }[];
  ts: number;
}

export interface BatchItem extends SynthesizeResponse {
  text: string;
}

export interface BatchResponse {
  count: number;
  items: BatchItem[];
  cancelled: boolean;
}

export interface ModelDownloadInfo {
  status: "idle" | "downloading" | "completed" | "cancelled" | "error";
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  speed_bps: number;
  eta_sec: number | null;
  message: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  engine: string;
  description: string;
  languages: string;
  requires_training: boolean;
  estimated_bytes: number;
  disk_bytes: number;
  cached: boolean;
  loaded: boolean;
  cache_paths: string[];
  download: ModelDownloadInfo;
}

export interface ModelsPayload {
  device: string;
  total_disk_bytes: number;
  models: ModelInfo[];
}
