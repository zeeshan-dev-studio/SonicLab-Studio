"""Voice cloning & synthesis engine powered by F5-TTS and Qwen3-TTS."""

from __future__ import annotations

import gc
import math
import os
import re
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import librosa
import numpy as np
import soundfile as sf
import torch
import torchaudio

from core.audio_engine import FFMPEG_EXE, convert_to_engine_wav, export_mp3, save_wav

# Ensure PyTorch 2.9+ / torchaudio loads WAVs via soundfile without requiring FFmpeg shared DLLs
def _safe_torchaudio_load(uri, *args, **kwargs):
    data, sr = sf.read(str(uri), dtype="float32", always_2d=True)
    return torch.from_numpy(data.T.copy()), sr


torchaudio.load = _safe_torchaudio_load
os.environ["PATH"] = (
    str(Path(sys.executable).parent)
    + os.pathsep
    + str(Path(FFMPEG_EXE).parent)
    + os.pathsep
    + os.environ.get("PATH", "")
)

SUPPORTED_LANGUAGES = [
    {"code": "en", "name": "English"},
    {"code": "es", "name": "Spanish"},
    {"code": "fr", "name": "French"},
    {"code": "de", "name": "German"},
    {"code": "it", "name": "Italian"},
    {"code": "pt", "name": "Portuguese"},
    {"code": "hi", "name": "Hindi"},
    {"code": "ar", "name": "Arabic"},
    {"code": "zh-cn", "name": "Chinese (Simplified)"},
    {"code": "ja", "name": "Japanese"},
    {"code": "ko", "name": "Korean"},
    {"code": "tr", "name": "Turkish"},
    {"code": "ru", "name": "Russian"},
    {"code": "nl", "name": "Dutch"},
    {"code": "pl", "name": "Polish"},
    {"code": "cs", "name": "Czech"},
    {"code": "hu", "name": "Hungarian"},
]

def _dir_has_large_weights(path: Path, min_mb: float = 50.0) -> bool:
    """Return True if directory contains completed weight files >= min_mb."""
    if not path.exists():
        return False
    total = 0
    for f in path.rglob("*"):
        if f.is_file():
            if f.name.endswith(".incomplete"):
                return False
            total += f.stat().st_size
    return (total / (1024 * 1024)) >= min_mb


def is_f5_cached() -> bool:
    """Validate whether F5-TTS and Vocos weights are already stored locally."""
    hf_hub = Path.home() / ".cache" / "huggingface" / "hub"
    f5_ok = _dir_has_large_weights(hf_hub / "models--SWivid--F5-TTS", 200.0)
    vocos_ok = _dir_has_large_weights(hf_hub / "models--charactr--vocos-mel-24khz", 10.0)
    return f5_ok and vocos_ok


def is_qwen3_cached() -> bool:
    """Validate whether Qwen3-TTS 0.6B-Base weights are already stored locally."""
    hf_hub = Path.home() / ".cache" / "huggingface" / "hub"
    return _dir_has_large_weights(hf_hub / "models--Qwen--Qwen3-TTS-12Hz-0.6B-Base", 200.0)


def is_qwen3_17b_cached() -> bool:
    """Validate whether Qwen3-TTS 1.7B-Base weights are already stored locally."""
    hf_hub = Path.home() / ".cache" / "huggingface" / "hub"
    return _dir_has_large_weights(hf_hub / "models--Qwen--Qwen3-TTS-12Hz-1.7B-Base", 500.0)


def is_qwen3_voicedesign_cached() -> bool:
    """Validate whether Qwen3-TTS 1.7B-VoiceDesign weights are already stored locally."""
    hf_hub = Path.home() / ".cache" / "huggingface" / "hub"
    return _dir_has_large_weights(hf_hub / "models--Qwen--Qwen3-TTS-12Hz-1.7B-VoiceDesign", 500.0)


QWEN3_LANG_MAP = {
    "en": "English",
    "zh-cn": "Chinese",
    "ja": "Japanese",
    "ko": "Korean",
    "de": "German",
    "fr": "French",
    "ru": "Russian",
    "pt": "Portuguese",
    "es": "Spanish",
    "it": "Italian",
}


def sanitize_name(name: str, fallback: str = "voice") -> str:
    """Convert arbitrary user text into a safe filename stem."""
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", name.strip()).strip("_")
    return cleaned or fallback


def _fmt_num(val: float, decimals: int = 2) -> str:
    return f"{val:.{decimals}f}".replace(".", "-")


def build_output_stem(
    output_name: str,
    profile_name: str,
    engine_tag: str,
    settings_tag: str,
) -> str:
    """Build a descriptive, filesystem-safe output stem including profile, engine, and settings."""
    prof = sanitize_name(profile_name, "voice")
    stamp = datetime.now().strftime("%d_%b_%Y_%I_%M_%p")
    if output_name.strip():
        custom = sanitize_name(output_name, "clip")
        return f"{custom}_{prof}_{engine_tag}_{settings_tag}"
    return f"{prof}_{engine_tag}_{settings_tag}_{stamp}"


class GenerationCancelledError(Exception):
    """Raised when the user cancels an active TTS synthesis."""


def detect_best_device() -> str:
    """Select CUDA (NVIDIA), XPU (Intel Arc GPU), or CPU."""
    if torch.cuda.is_available():
        return "cuda"
    if hasattr(torch, "xpu") and torch.xpu.is_available():
        return "xpu"
    return "cpu"


class VoiceCloneEngine:
    """Thread-safe lazy loader and inference wrapper for F5-TTS and Qwen3-TTS."""

    def __init__(self) -> None:
        self.device = detect_best_device()
        self._lock = threading.Lock()
        self._cancel_event = threading.Event()
        self._f5_model = None
        self._qwen3_model = None
        self._qwen3_17b_model = None
        self._qwen3_vd_model = None
        self._qwen3_prompt_cache: dict[tuple, Any] = {}
        self.stage: str = "Idle"

    def request_cancel(self) -> None:
        """Signal active synthesis loops to stop at the earliest safe point."""
        self._cancel_event.set()
        if self.stage != "Idle":
            self.stage = "Stopping..."

    def clear_cancel(self) -> None:
        self._cancel_event.clear()

    def is_cancelled(self) -> bool:
        return self._cancel_event.is_set()

    def _clear_device_cache(self) -> None:
        gc.collect()
        if self.device == "xpu" and hasattr(torch, "xpu"):
            torch.xpu.empty_cache()
        elif self.device == "cuda":
            torch.cuda.empty_cache()

    def unload_all(self, keep: str | None = None) -> None:
        """Unload models from memory (optionally keeping one active) and free GPU/RAM."""
        if keep != "f5":
            self._f5_model = None
        if keep != "qwen3":
            self._qwen3_model = None
        if keep != "qwen3-1.7b":
            self._qwen3_17b_model = None
        if keep != "qwen3-vd":
            self._qwen3_vd_model = None
        if keep is None:
            self._qwen3_prompt_cache.clear()
        self._clear_device_cache()

    def _qwen3_dtype(self) -> torch.dtype:
        if self.device == "cuda":
            return torch.bfloat16
        if self.device == "xpu":
            return torch.float16
        return torch.float32

    @property
    def is_f5_loaded(self) -> bool:
        return self._f5_model is not None

    @property
    def is_qwen3_loaded(self) -> bool:
        return self._qwen3_model is not None

    @property
    def is_qwen3_17b_loaded(self) -> bool:
        return self._qwen3_17b_model is not None

    @property
    def is_qwen3_vd_loaded(self) -> bool:
        return self._qwen3_vd_model is not None

    def ensure_qwen3_loaded(self):
        """Load Qwen3-TTS 0.6B-Base on first use."""
        if self._qwen3_model is not None:
            return self._qwen3_model
        with self._lock:
            if self._qwen3_model is not None:
                return self._qwen3_model
            self.unload_all(keep="qwen3")
            self.stage = (
                "Loading Qwen3-TTS from local cache..."
                if is_qwen3_cached()
                else "Downloading & loading Qwen3-TTS 0.6B model..."
            )
            from qwen_tts import Qwen3TTSModel

            dtype = self._qwen3_dtype()
            self._qwen3_model = Qwen3TTSModel.from_pretrained(
                "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
                device_map=self.device,
                dtype=dtype,
            )
            return self._qwen3_model

    def ensure_qwen3_17b_loaded(self):
        """Load Qwen3-TTS 1.7B-Base on first use."""
        if self._qwen3_17b_model is not None:
            return self._qwen3_17b_model
        with self._lock:
            if self._qwen3_17b_model is not None:
                return self._qwen3_17b_model
            self.unload_all(keep="qwen3-1.7b")
            self.stage = (
                "Loading Qwen3-TTS 1.7B Base from local cache..."
                if is_qwen3_17b_cached()
                else "Downloading & loading Qwen3-TTS 1.7B Base model..."
            )
            from qwen_tts import Qwen3TTSModel

            dtype = self._qwen3_dtype()
            self._qwen3_17b_model = Qwen3TTSModel.from_pretrained(
                "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
                device_map=self.device,
                dtype=dtype,
            )
            return self._qwen3_17b_model

    def ensure_qwen3_vd_loaded(self):
        """Load Qwen3-TTS 1.7B-VoiceDesign on first use."""
        if self._qwen3_vd_model is not None:
            return self._qwen3_vd_model
        with self._lock:
            if self._qwen3_vd_model is not None:
                return self._qwen3_vd_model
            self.unload_all(keep="qwen3-vd")
            self.stage = (
                "Loading Qwen3-TTS 1.7B VoiceDesign from local cache..."
                if is_qwen3_voicedesign_cached()
                else "Downloading & loading Qwen3-TTS 1.7B VoiceDesign model..."
            )
            from qwen_tts import Qwen3TTSModel

            dtype = self._qwen3_dtype()
            self._qwen3_vd_model = Qwen3TTSModel.from_pretrained(
                "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign",
                device_map=self.device,
                dtype=dtype,
            )
            return self._qwen3_vd_model

    def ensure_f5_loaded(self):
        """Load F5-TTS on first use."""
        if self._f5_model is not None:
            return self._f5_model
        with self._lock:
            if self._f5_model is not None:
                return self._f5_model
            self.unload_all(keep="f5")
            self.stage = (
                "Loading F5-TTS from local cache..."
                if is_f5_cached()
                else "Downloading & loading F5-TTS model..."
            )
            from f5_tts.api import F5TTS

            self._f5_model = F5TTS(model="F5TTS_v1_Base", device=self.device)
            return self._f5_model

    def synthesize_f5(
        self,
        text: str,
        sample_paths: list[Path],
        output_dir: Path,
        ref_text: str = "",
        output_name: str = "",
        speed: float = 1.0,
        nfe_step: int = 24,
        cfg_strength: float = 2.0,
        pitch_semitones: float = 0.0,
        output_format: str = "mp3",
    ) -> dict:
        """Synthesize text using F5-TTS flow-matching conditioned directly on the reference WAV."""
        if not text.strip():
            raise ValueError("Text cannot be empty.")
        if not sample_paths:
            raise FileNotFoundError(
                "F5-TTS needs at least one cleaned WAV sample inside this profile's samples/ folder."
            )

        t0 = time.perf_counter()
        self.clear_cancel()
        try:
            f5 = self.ensure_f5_loaded()
            src_sample = sample_paths[0]
            cache_dir = src_sample.parent.parent / ".engine_cache" / "f5"
            self.stage = f"Converting {src_sample.name} to 24 kHz WAV..."
            ref_wav = convert_to_engine_wav(src_sample, cache_dir / f"{src_sample.stem}_24k.wav", target_sr=24000)
            self.stage = (
                f"F5-TTS synthesizing (NFE {nfe_step})..."
                if ref_text.strip()
                else f"F5-TTS transcribing reference & synthesizing (NFE {nfe_step})..."
            )

            with self._lock, torch.inference_mode():
                wav, sr, _ = f5.infer(
                    ref_file=str(ref_wav),
                    ref_text=ref_text.strip(),
                    gen_text=text.strip(),
                    nfe_step=int(nfe_step),
                    cfg_strength=float(cfg_strength),
                    speed=float(speed),
                )

            if self.is_cancelled():
                raise GenerationCancelledError("Generation stopped by user.")
            self.stage = "Encoding output audio..."
            full_audio = np.asarray(wav, dtype=np.float32).squeeze()
            sample_rate = int(sr)
            if abs(pitch_semitones) > 1e-3:
                full_audio = librosa.effects.pitch_shift(
                    full_audio, sr=sample_rate, n_steps=float(pitch_semitones)
                ).astype(np.float32)

            peak = float(np.max(np.abs(full_audio))) if full_audio.size else 0.0
            if peak > 0:
                full_audio = (full_audio / peak) * (10.0 ** (-1.0 / 20.0))

            settings_tag = (
                f"nfe{int(nfe_step)}_spd{_fmt_num(speed)}_cfg{_fmt_num(cfg_strength, 1)}"
                f"_p{_fmt_num(pitch_semitones, 1)}"
            )
            profile_name = src_sample.parent.parent.name if src_sample.parent.name == "samples" else "voice"
            stem = build_output_stem(output_name, profile_name, "f5", settings_tag)
            wav_path = output_dir / f"{stem}.wav"
            mp3_path = output_dir / f"{stem}.mp3"

            save_wav(wav_path, full_audio, sample_rate)
            files: list[str] = []
            if output_format in ("both", "mp3"):
                export_mp3(wav_path, mp3_path)
                files.append(mp3_path.name)
            if output_format in ("both", "wav"):
                files.append(wav_path.name)
            elif output_format == "mp3" and wav_path.exists():
                wav_path.unlink()
        finally:
            self.stage = "Idle"

        return {
            "stem": stem,
            "files": files,
            "primary_file": files[0],
            "duration_sec": round(len(full_audio) / sample_rate, 2),
            "chunks": 1,
            "elapsed_sec": round(time.perf_counter() - t0, 2),
            "engine": "f5-tts",
        }

    def _finalize_qwen3_audio(
        self,
        raw_wav,
        sr: int,
        output_dir: Path,
        output_name: str,
        profile_name: str,
        engine_tag: str,
        engine_name: str,
        language: str,
        speed: float,
        temperature: float,
        repetition_penalty: float,
        pause_between_sentences: float,
        pitch_semitones: float,
        output_format: str,
        t0: float,
    ) -> dict:
        self.stage = "Encoding output audio..."
        full_audio = np.asarray(raw_wav, dtype=np.float32).squeeze()
        sample_rate = int(sr)
        if abs(speed - 1.0) > 1e-3:
            full_audio = librosa.effects.time_stretch(full_audio, rate=float(speed)).astype(np.float32)
        if abs(pitch_semitones) > 1e-3:
            full_audio = librosa.effects.pitch_shift(
                full_audio, sr=sample_rate, n_steps=float(pitch_semitones)
            ).astype(np.float32)

        peak = float(np.max(np.abs(full_audio))) if full_audio.size else 0.0
        if peak > 0:
            full_audio = (full_audio / peak) * (10.0 ** (-1.0 / 20.0))

        settings_tag = (
            f"{sanitize_name(language, 'en')}_spd{_fmt_num(speed)}_tmp{_fmt_num(temperature)}"
            f"_rep{_fmt_num(repetition_penalty, 1)}_pau{_fmt_num(pause_between_sentences)}_p{_fmt_num(pitch_semitones, 1)}"
        )
        stem = build_output_stem(output_name, profile_name, engine_tag, settings_tag)
        wav_path = output_dir / f"{stem}.wav"
        mp3_path = output_dir / f"{stem}.mp3"

        save_wav(wav_path, full_audio, sample_rate)
        files: list[str] = []
        if output_format in ("both", "mp3"):
            export_mp3(wav_path, mp3_path)
            files.append(mp3_path.name)
        if output_format in ("both", "wav"):
            files.append(wav_path.name)
        elif output_format == "mp3" and wav_path.exists():
            wav_path.unlink()

        return {
            "stem": stem,
            "files": files,
            "primary_file": files[0],
            "duration_sec": round(len(full_audio) / sample_rate, 2),
            "chunks": 1,
            "elapsed_sec": round(time.perf_counter() - t0, 2),
            "engine": engine_name,
        }

    def synthesize_qwen3(
        self,
        text: str,
        sample_paths: list[Path],
        output_dir: Path,
        ref_text: str = "",
        language: str = "en",
        output_name: str = "",
        speed: float = 1.0,
        temperature: float = 0.7,
        repetition_penalty: float = 5.0,
        pause_between_sentences: float = 0.25,
        pitch_semitones: float = 0.0,
        output_format: str = "mp3",
        model_size: str = "0.6b",
    ) -> dict:
        """Synthesize text using Qwen3-TTS (0.6B or 1.7B Base) zero-shot voice cloning."""
        if not text.strip():
            raise ValueError("Text cannot be empty.")
        if not sample_paths:
            raise FileNotFoundError(
                "Qwen3-TTS needs at least one cleaned WAV sample inside this profile's samples/ folder."
            )

        is_17b = model_size == "1.7b"
        t0 = time.perf_counter()
        self.clear_cancel()
        try:
            qwen3 = self.ensure_qwen3_17b_loaded() if is_17b else self.ensure_qwen3_loaded()
            src_sample = sample_paths[0]
            cache_dir = src_sample.parent.parent / ".engine_cache" / "qwen3"
            self.stage = f"Converting {src_sample.name} to 24 kHz WAV..."
            ref_wav = convert_to_engine_wav(src_sample, cache_dir / f"{src_sample.stem}_24k.wav", target_sr=24000)
            clean_ref_text = ref_text.strip()
            qwen_lang = QWEN3_LANG_MAP.get(language.lower(), "Auto")
            prompt_key = (model_size, str(ref_wav), ref_wav.stat().st_mtime_ns, clean_ref_text)

            with self._lock, torch.inference_mode():
                cached_prompt = self._qwen3_prompt_cache.get(prompt_key)
                if cached_prompt is None:
                    self.stage = "Encoding Qwen3-TTS voice clone prompt..."
                    cached_prompt = qwen3.create_voice_clone_prompt(
                        ref_audio=str(ref_wav),
                        ref_text=clean_ref_text or None,
                        x_vector_only_mode=not bool(clean_ref_text),
                    )
                    self._qwen3_prompt_cache[prompt_key] = cached_prompt
                self.stage = "Qwen3-TTS 1.7B synthesizing speech..." if is_17b else "Qwen3-TTS synthesizing speech..."
                wavs, sr = qwen3.generate_voice_clone(
                    text=text.strip(),
                    language=qwen_lang,
                    voice_clone_prompt=cached_prompt,
                    temperature=max(0.1, float(temperature)),
                    repetition_penalty=max(1.0, float(repetition_penalty)),
                )

            if self.is_cancelled():
                raise GenerationCancelledError("Generation stopped by user.")
            profile_name = src_sample.parent.parent.name if src_sample.parent.name == "samples" else "voice"
            return self._finalize_qwen3_audio(
                wavs[0],
                sr,
                output_dir=output_dir,
                output_name=output_name,
                profile_name=profile_name,
                engine_tag="qwen3_17b" if is_17b else "qwen3",
                engine_name="qwen3-tts-1.7b" if is_17b else "qwen3-tts",
                language=language,
                speed=speed,
                temperature=temperature,
                repetition_penalty=repetition_penalty,
                pause_between_sentences=pause_between_sentences,
                pitch_semitones=pitch_semitones,
                output_format=output_format,
                t0=t0,
            )
        finally:
            self.stage = "Idle"

    def synthesize_qwen3_voicedesign(
        self,
        text: str,
        instruct: str,
        output_dir: Path,
        language: str = "en",
        output_name: str = "",
        speed: float = 1.0,
        temperature: float = 0.7,
        repetition_penalty: float = 5.0,
        pause_between_sentences: float = 0.25,
        pitch_semitones: float = 0.0,
        output_format: str = "mp3",
    ) -> dict:
        """Synthesize speech from a natural-language voice description using Qwen3-TTS 1.7B VoiceDesign."""
        if not text.strip():
            raise ValueError("Text cannot be empty.")
        if not instruct.strip():
            raise ValueError("Voice description (instruct) is required for VoiceDesign.")

        t0 = time.perf_counter()
        self.clear_cancel()
        try:
            qwen3_vd = self.ensure_qwen3_vd_loaded()
            qwen_lang = QWEN3_LANG_MAP.get(language.lower(), "Auto")
            self.stage = "Qwen3-TTS VoiceDesign synthesizing speech..."

            with self._lock, torch.inference_mode():
                wavs, sr = qwen3_vd.generate_voice_design(
                    text=text.strip(),
                    instruct=instruct.strip(),
                    language=qwen_lang,
                    temperature=max(0.1, float(temperature)),
                    repetition_penalty=max(1.0, float(repetition_penalty)),
                )

            if self.is_cancelled():
                raise GenerationCancelledError("Generation stopped by user.")
            return self._finalize_qwen3_audio(
                wavs[0],
                sr,
                output_dir=output_dir,
                output_name=output_name,
                profile_name="voicedesign",
                engine_tag="qwen3_vd",
                engine_name="qwen3-voicedesign",
                language=language,
                speed=speed,
                temperature=temperature,
                repetition_penalty=repetition_penalty,
                pause_between_sentences=pause_between_sentences,
                pitch_semitones=pitch_semitones,
                output_format=output_format,
                t0=t0,
            )
        finally:
            self.stage = "Idle"
