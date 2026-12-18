"""AI Model catalog, download progress/speed/ETA tracking, and cache management."""

from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


def _hf_hub_dir() -> Path:
    return Path.home() / ".cache" / "huggingface" / "hub"


def _tts_cache_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA", "")
    base = Path(local_app) if local_app else Path.home() / ".local" / "share"
    return base / "tts"


def _dir_size_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    total = 0
    for f in path.rglob("*"):
        if f.is_file():
            try:
                total += f.stat().st_size
            except OSError:
                pass
    return total


def _has_incomplete_files(path: Path) -> bool:
    if not path.exists():
        return False
    return any(f.is_file() and f.name.endswith(".incomplete") for f in path.rglob("*"))


@dataclass(frozen=True)
class ModelSpec:
    id: str
    name: str
    engine: str
    description: str
    repo_ids: tuple[str, ...]
    estimated_bytes: int
    languages: str
    requires_training: bool

    def cache_dirs(self) -> list[Path]:
        hf = _hf_hub_dir()
        if self.id == "f5-tts":
            return [
                hf / "models--SWivid--F5-TTS",
                hf / "models--charactr--vocos-mel-24khz",
            ]
        if self.id == "qwen3-tts":
            return [
                hf / "models--Qwen--Qwen3-TTS-12Hz-0.6B-Base",
            ]
        if self.id == "qwen3-tts-1.7b":
            return [
                hf / "models--Qwen--Qwen3-TTS-12Hz-1.7B-Base",
            ]
        if self.id == "qwen3-voicedesign":
            return [
                hf / "models--Qwen--Qwen3-TTS-12Hz-1.7B-VoiceDesign",
            ]
        return [hf / f"models--{repo.replace('/', '--')}" for repo in self.repo_ids if "/" in repo]


MODEL_CATALOG: tuple[ModelSpec, ...] = (
    ModelSpec(
        id="f5-tts",
        name="F5-TTS v1 Base + Vocos",
        engine="f5-tts",
        description="Zero-shot flow-matching TTS with strongest native accent and pronunciation mimicry.",
        repo_ids=("SWivid/F5-TTS", "charactr/vocos-mel-24khz"),
        estimated_bytes=int(1.40 * 1024**3),
        languages="English / Multilingual zero-shot",
        requires_training=False,
    ),
    ModelSpec(
        id="qwen3-tts",
        name="Qwen3-TTS 0.6B Base",
        engine="qwen3-tts",
        description="Expressive zero-shot voice cloning across 10 languages with low-latency synthesis.",
        repo_ids=("Qwen/Qwen3-TTS-12Hz-0.6B-Base",),
        estimated_bytes=int(2.45 * 1024**3),
        languages="10 languages",
        requires_training=False,
    ),
    ModelSpec(
        id="qwen3-tts-1.7b",
        name="Qwen3-TTS 1.7B Base",
        engine="qwen3-tts-1.7b",
        description="Higher-fidelity 1.7B zero-shot voice cloning with richer prosody and timbre accuracy.",
        repo_ids=("Qwen/Qwen3-TTS-12Hz-1.7B-Base",),
        estimated_bytes=int(4.30 * 1024**3),
        languages="10 languages",
        requires_training=False,
    ),
    ModelSpec(
        id="qwen3-voicedesign",
        name="Qwen3-TTS 1.7B VoiceDesign",
        engine="qwen3-voicedesign",
        description="Generate custom voices directly from a text description (age, gender, tone, style) without a sample.",
        repo_ids=("Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign",),
        estimated_bytes=int(4.30 * 1024**3),
        languages="10 languages",
        requires_training=False,
    ),
    ModelSpec(
        id="whisper-large-v3-turbo",
        name="Whisper Large v3 Turbo (ASR)",
        engine="whisper-asr",
        description="High-accuracy local speech-to-text transcription with word-level timestamps for live transcript highlighting.",
        repo_ids=("openai/whisper-large-v3-turbo",),
        estimated_bytes=int(1.62 * 1024**3),
        languages="99 languages (Whisper)",
        requires_training=False,
    ),
)

MODEL_BY_ID: dict[str, ModelSpec] = {m.id: m for m in MODEL_CATALOG}


@dataclass
class DownloadState:
    status: str = "idle"  # idle | downloading | completed | cancelled | error
    downloaded_bytes: int = 0
    total_bytes: int = 0
    percent: float = 0.0
    speed_bps: float = 0.0
    eta_sec: float | None = None
    message: str = ""
    started_at: float = 0.0
    cancel_event: threading.Event = field(default_factory=threading.Event)


class ModelManager:
    """Manages AI model catalog, background downloads, progress/ETA, and cache deletion."""

    def __init__(self, voice_engine: Any) -> None:
        self._engine = voice_engine
        self._lock = threading.Lock()
        self._custom_path = Path(__file__).resolve().parent.parent / "custom_models.json"
        self._custom_specs: dict[str, ModelSpec] = self._load_custom_specs()
        self._downloads: dict[str, DownloadState] = {
            m.id: DownloadState() for m in (*MODEL_CATALOG, *self._custom_specs.values())
        }

    def _load_custom_specs(self) -> dict[str, ModelSpec]:
        if not self._custom_path.exists():
            return {}
        try:
            raw = json.loads(self._custom_path.read_text(encoding="utf-8"))
            out: dict[str, ModelSpec] = {}
            for item in raw:
                spec = ModelSpec(
                    id=item["id"],
                    name=item["name"],
                    engine=item.get("engine", "qwen3-tts"),
                    description=item.get("description", ""),
                    repo_ids=(item["repo_id"],),
                    estimated_bytes=int(item.get("estimated_bytes", int(2.5 * 1024**3))),
                    languages=item.get("languages", "Custom HF"),
                    requires_training=False,
                )
                out[spec.id] = spec
            return out
        except Exception:
            return {}

    def _save_custom_specs(self) -> None:
        payload = [
            {
                "id": s.id,
                "name": s.name,
                "engine": s.engine,
                "description": s.description,
                "repo_id": s.repo_ids[0],
                "estimated_bytes": s.estimated_bytes,
                "languages": s.languages,
            }
            for s in self._custom_specs.values()
        ]
        self._custom_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def _all_specs(self) -> list[ModelSpec]:
        return [*MODEL_CATALOG, *self._custom_specs.values()]

    def _get_spec(self, model_id: str) -> ModelSpec | None:
        return MODEL_BY_ID.get(model_id) or self._custom_specs.get(model_id)

    def add_custom_model(self, name: str, repo_id: str, adapter: str = "qwen3-clone", notes: str = "") -> dict:
        clean_name = name.strip()
        clean_repo = repo_id.strip()
        if not clean_name or "/" not in clean_repo:
            raise ValueError("Provide a display name and valid HuggingFace repo ID (e.g. Org/Model).")
        slug = re.sub(r"[^a-z0-9-]+", "-", clean_name.lower()).strip("-") or "custom-model"
        mid = f"custom-{slug}"
        if self._get_spec(mid):
            raise ValueError(f"Model '{mid}' already exists.")
        spec = ModelSpec(
            id=mid,
            name=clean_name,
            engine=adapter,
            description=notes.strip() or f"Custom HuggingFace model ({clean_repo})",
            repo_ids=(clean_repo,),
            estimated_bytes=int(2.5 * 1024**3),
            languages="Custom",
            requires_training=False,
        )
        with self._lock:
            self._custom_specs[mid] = spec
            self._downloads[mid] = DownloadState()
            self._save_custom_specs()
        return {"id": spec.id, "name": spec.name, "repo_id": clean_repo, "engine": adapter}

    def is_cached(self, model_id: str) -> bool:
        from core.voice_engine import (
            _dir_has_large_weights,
            is_f5_cached,
            is_qwen3_17b_cached,
            is_qwen3_cached,
            is_qwen3_voicedesign_cached,
        )

        if model_id == "f5-tts":
            return is_f5_cached()
        if model_id == "qwen3-tts":
            return is_qwen3_cached()
        if model_id == "qwen3-tts-1.7b":
            return is_qwen3_17b_cached()
        if model_id == "qwen3-voicedesign":
            return is_qwen3_voicedesign_cached()
        spec = self._get_spec(model_id)
        if spec:
            return any(_dir_has_large_weights(d, 50.0) for d in spec.cache_dirs())
        return False

    def is_loaded(self, model_id: str) -> bool:
        if model_id == "f5-tts":
            return self._engine.is_f5_loaded
        if model_id == "qwen3-tts":
            return self._engine.is_qwen3_loaded
        if model_id == "qwen3-tts-1.7b":
            return self._engine.is_qwen3_17b_loaded
        if model_id == "qwen3-voicedesign":
            return self._engine.is_qwen3_vd_loaded
        if model_id == "whisper-large-v3-turbo":
            from core.transcriber import is_transcriber_loaded

            return is_transcriber_loaded()
        return False

    def disk_bytes(self, spec: ModelSpec) -> int:
        return sum(_dir_size_bytes(d) for d in spec.cache_dirs())

    def list_models(self) -> list[dict]:
        items: list[dict] = []
        for spec in self._all_specs():
            with self._lock:
                st = self._downloads[spec.id]
                dl_info = {
                    "status": st.status,
                    "downloaded_bytes": st.downloaded_bytes,
                    "total_bytes": st.total_bytes or spec.estimated_bytes,
                    "percent": round(st.percent, 1),
                    "speed_bps": round(st.speed_bps, 1),
                    "eta_sec": round(st.eta_sec, 1) if st.eta_sec is not None else None,
                    "message": st.message,
                }
            cached = self.is_cached(spec.id)
            loaded = self.is_loaded(spec.id)
            disk_b = self.disk_bytes(spec)
            items.append(
                {
                    "id": spec.id,
                    "name": spec.name,
                    "engine": spec.engine,
                    "description": spec.description,
                    "languages": spec.languages,
                    "requires_training": spec.requires_training,
                    "estimated_bytes": spec.estimated_bytes,
                    "disk_bytes": disk_b,
                    "cached": cached,
                    "loaded": loaded,
                    "cache_paths": [str(d) for d in spec.cache_dirs()],
                    "download": dl_info,
                }
            )
        return items

    def start_download(self, model_ids: list[str]) -> list[str]:
        started: list[str] = []
        for mid in model_ids:
            spec = self._get_spec(mid)
            if not spec:
                raise ValueError(f"Unknown model id: {mid}")
            with self._lock:
                st = self._downloads[mid]
                if st.status == "downloading":
                    continue
                if self.is_cached(mid):
                    st.status = "completed"
                    st.percent = 100.0
                    st.message = "Already cached on disk."
                    continue
                st.status = "downloading"
                st.downloaded_bytes = self.disk_bytes(spec)
                st.total_bytes = spec.estimated_bytes
                st.percent = 0.0
                st.speed_bps = 0.0
                st.eta_sec = None
                st.message = "Preparing download..."
                st.started_at = time.perf_counter()
                st.cancel_event.clear()
            t = threading.Thread(target=self._run_download, args=(spec,), daemon=True)
            t.start()
            started.append(mid)
        return started

    def cancel_download(self, model_id: str) -> bool:
        if not self._get_spec(model_id):
            raise ValueError(f"Unknown model id: {model_id}")
        with self._lock:
            st = self._downloads[model_id]
            if st.status == "downloading":
                st.cancel_event.set()
                st.message = "Cancelling download..."
                return True
        return False

    def _compute_hf_repo_total(self, repo_id: str, allow_patterns: list[str] | None = None) -> int:
        try:
            from huggingface_hub import HfApi
            import fnmatch

            api = HfApi()
            tree = api.list_repo_tree(repo_id, recursive=True)
            total = 0
            for entry in tree:
                size = getattr(entry, "size", None)
                path = getattr(entry, "path", "")
                if size and path:
                    if allow_patterns and not any(fnmatch.fnmatch(path, pat) for pat in allow_patterns):
                        continue
                    total += int(size)
            return total
        except Exception:
            return 0

    def _monitor_download_progress(self, spec: ModelSpec, base_bytes: int, total_bytes: int, done_event: threading.Event) -> None:
        last_bytes = base_bytes
        last_time = time.perf_counter()
        ema_speed = 0.0
        while not done_event.is_set():
            time.sleep(0.35)
            cur_bytes = self.disk_bytes(spec)
            now = time.perf_counter()
            dt = max(0.05, now - last_time)
            delta = max(0, cur_bytes - last_bytes)
            inst_speed = delta / dt
            ema_speed = inst_speed if ema_speed == 0.0 else (0.35 * inst_speed + 0.65 * ema_speed)
            last_bytes = cur_bytes
            last_time = now

            with self._lock:
                st = self._downloads[spec.id]
                if st.cancel_event.is_set():
                    break
                eff_total = max(total_bytes, cur_bytes + 1)
                pct = min(99.5, (cur_bytes / eff_total) * 100.0) if eff_total > 0 else 0.0
                rem = max(0, eff_total - cur_bytes)
                eta = (rem / ema_speed) if ema_speed > 1024 else None
                st.downloaded_bytes = cur_bytes
                st.total_bytes = eff_total
                st.percent = pct
                st.speed_bps = ema_speed
                st.eta_sec = eta

    def _run_download(self, spec: ModelSpec) -> None:
        done_event = threading.Event()
        try:
            total_bytes = spec.estimated_bytes
            if spec.id == "f5-tts":
                t1 = self._compute_hf_repo_total("SWivid/F5-TTS", ["F5TTS_v1_Base/*"])
                t2 = self._compute_hf_repo_total("charactr/vocos-mel-24khz")
                if t1 + t2 > 0:
                    total_bytes = t1 + t2
            elif spec.id == "qwen3-tts":
                t1 = self._compute_hf_repo_total("Qwen/Qwen3-TTS-12Hz-0.6B-Base")
                if t1 > 0:
                    total_bytes = t1
            elif spec.id == "qwen3-tts-1.7b":
                t1 = self._compute_hf_repo_total("Qwen/Qwen3-TTS-12Hz-1.7B-Base")
                if t1 > 0:
                    total_bytes = t1
            elif spec.id == "qwen3-voicedesign":
                t1 = self._compute_hf_repo_total("Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign")
                if t1 > 0:
                    total_bytes = t1
            elif spec.id == "whisper-large-v3-turbo":
                t1 = self._compute_hf_repo_total(
                    "openai/whisper-large-v3-turbo",
                    ["*.safetensors", "*.json", "*.txt", "tokenizer*", "vocab*", "merges*"],
                )
                if t1 > 0:
                    total_bytes = t1

            with self._lock:
                st = self._downloads[spec.id]
                st.total_bytes = total_bytes
                st.message = f"Downloading {spec.name}..."

            base_bytes = self.disk_bytes(spec)
            monitor = threading.Thread(
                target=self._monitor_download_progress,
                args=(spec, base_bytes, total_bytes, done_event),
                daemon=True,
            )
            monitor.start()

            os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
            from huggingface_hub import file_download as hf_fd, snapshot_download

            # Pre-check symlink support on the main thread before snapshot_download
            # spawns worker threads (avoids huggingface_hub's WinError 1314 race).
            for cache_dir in spec.cache_dirs():
                cache_dir.mkdir(parents=True, exist_ok=True)
                hf_fd.are_symlinks_supported(str(cache_dir))

            if spec.id == "f5-tts":
                if not self._downloads[spec.id].cancel_event.is_set():
                    snapshot_download(repo_id="SWivid/F5-TTS", allow_patterns=["F5TTS_v1_Base/*"])
                if not self._downloads[spec.id].cancel_event.is_set():
                    snapshot_download(repo_id="charactr/vocos-mel-24khz")
            elif spec.id == "qwen3-tts":
                snapshot_download(repo_id="Qwen/Qwen3-TTS-12Hz-0.6B-Base")
            elif spec.id == "qwen3-tts-1.7b":
                snapshot_download(repo_id="Qwen/Qwen3-TTS-12Hz-1.7B-Base")
            elif spec.id == "qwen3-voicedesign":
                snapshot_download(repo_id="Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign")
            elif spec.id == "whisper-large-v3-turbo":
                snapshot_download(
                    repo_id="openai/whisper-large-v3-turbo",
                    ignore_patterns=["*.msgpack", "*.h5", "*.ot", "flax_*", "tf_*"],
                )
            elif spec.repo_ids:
                snapshot_download(repo_id=spec.repo_ids[0])

            done_event.set()
            monitor.join(timeout=1.0)

            with self._lock:
                st = self._downloads[spec.id]
                if st.cancel_event.is_set():
                    st.status = "cancelled"
                    st.speed_bps = 0.0
                    st.eta_sec = None
                    st.message = "Download cancelled."
                else:
                    final_bytes = self.disk_bytes(spec)
                    st.status = "completed"
                    st.downloaded_bytes = final_bytes
                    st.total_bytes = final_bytes or total_bytes
                    st.percent = 100.0
                    st.speed_bps = 0.0
                    st.eta_sec = 0.0
                    st.message = "Download complete."
        except Exception as exc:
            done_event.set()
            with self._lock:
                st = self._downloads[spec.id]
                st.status = "error"
                st.speed_bps = 0.0
                st.eta_sec = None
                st.message = str(exc)

    def delete_model(self, model_id: str) -> dict:
        spec = self._get_spec(model_id)
        if not spec:
            raise ValueError(f"Unknown model id: {model_id}")
        with self._lock:
            st = self._downloads[model_id]
            if st.status == "downloading":
                raise ValueError("Cancel the active download before deleting this model.")

        # Unload from GPU/RAM first so Windows file locks are released
        if self.is_loaded(model_id):
            self._engine.unload_all()

        removed_bytes = 0
        for d in spec.cache_dirs():
            if d.exists():
                removed_bytes += _dir_size_bytes(d)
                shutil.rmtree(d, ignore_errors=False)

        with self._lock:
            if model_id in self._custom_specs:
                del self._custom_specs[model_id]
                self._downloads.pop(model_id, None)
                self._save_custom_specs()
            else:
                self._downloads[model_id] = DownloadState(status="idle", message="Deleted from disk.")
        return {"deleted": model_id, "freed_bytes": removed_bytes}

    def load_model(self, model_id: str) -> dict:
        if model_id not in MODEL_BY_ID:
            raise ValueError(f"Unknown model id: {model_id}")
        if not self.is_cached(model_id):
            raise FileNotFoundError(f"Model '{model_id}' is not downloaded yet.")
        if model_id == "f5-tts":
            self._engine.ensure_f5_loaded()
        elif model_id == "qwen3-tts":
            self._engine.ensure_qwen3_loaded()
        elif model_id == "qwen3-tts-1.7b":
            self._engine.ensure_qwen3_17b_loaded()
        elif model_id == "qwen3-voicedesign":
            self._engine.ensure_qwen3_vd_loaded()
        return {"loaded": model_id, "device": self._engine.device}
