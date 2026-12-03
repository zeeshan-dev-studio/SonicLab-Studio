"""XTTS-v2 voice profile learning and text-to-speech synthesis engine."""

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

MODEL_NAME = "tts_models/multilingual/multi-dataset/xtts_v2"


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


def is_xtts_cached() -> bool:
    """Validate whether XTTS-v2 weights are already stored locally."""
    tts_dir = Path(os.environ.get("LOCALAPPDATA", "")) / "tts" / "tts_models--multilingual--multi-dataset--xtts_v2"
    hf_dir = Path.home() / ".cache" / "huggingface" / "hub" / "models--tts-hub--XTTS-v2"
    return _dir_has_large_weights(tts_dir, 200.0) or _dir_has_large_weights(hf_dir, 200.0)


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


def split_into_chunks(text: str, max_chars: int = 220) -> list[str]:
    """Split long text on sentence boundaries so XTTS-v2 synthesizes cleanly."""
    sentences = re.split(r"(?<=[.!?])\s+", text.strip())
    chunks: list[str] = []
    current = ""
    for sent in sentences:
        sent = sent.strip()
        if not sent:
            continue
        if len(current) + len(sent) + 1 <= max_chars:
            current = f"{current} {sent}".strip()
        else:
            if current:
                chunks.append(current)
            current = sent
    if current:
        chunks.append(current)
    return chunks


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
    """Thread-safe lazy loader and inference wrapper for XTTS-v2, F5-TTS, and Qwen3-TTS."""

    def __init__(self) -> None:
        self.device = detect_best_device()
        self._lock = threading.Lock()
        self._cancel_event = threading.Event()
        self._tts = None
        self._xtts_model = None
        self._f5_model = None
        self._qwen3_model = None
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
        if keep != "xtts":
            self._tts = None
            self._xtts_model = None
        if keep != "f5":
            self._f5_model = None
        if keep != "qwen3":
            self._qwen3_model = None
        self._clear_device_cache()

    @property
    def is_loaded(self) -> bool:
        return self._xtts_model is not None

    @property
    def is_f5_loaded(self) -> bool:
        return self._f5_model is not None

    @property
    def is_qwen3_loaded(self) -> bool:
        return self._qwen3_model is not None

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

            dtype = torch.bfloat16 if self.device == "cuda" else torch.float32
            self._qwen3_model = Qwen3TTSModel.from_pretrained(
                "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
                device_map=self.device,
                dtype=dtype,
            )
            return self._qwen3_model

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

    def ensure_loaded(self):
        """Load XTTS-v2 on first use."""
        if self._xtts_model is not None:
            return self._xtts_model
        with self._lock:
            if self._xtts_model is not None:
                return self._xtts_model
            self.unload_all(keep="xtts")
            self.stage = "Loading XTTS-v2 model..."
            os.environ["COQUI_TOS_AGREED"] = "1"
            from TTS.api import TTS

            self._tts = TTS(MODEL_NAME).to(self.device)
            self._xtts_model = self._tts.synthesizer.tts_model
            return self._xtts_model

    def learn_voice_profile(self, sample_paths: list[Path], profile_path: Path) -> dict:
        """Extract speaker latents from one or more cleaned WAVs and save as a reusable .pt profile."""
        if not sample_paths:
            raise ValueError("At least one audio sample is required to train a voice profile.")
        t0 = time.perf_counter()
        try:
            model = self.ensure_loaded()
            cache_dir = profile_path.parent / ".engine_cache" / "xtts"
            self.stage = f"Converting {len(sample_paths)} sample(s) to 22.05 kHz WAV..."
            xtts_wavs = [
                str(convert_to_engine_wav(p, cache_dir / f"{p.stem}.wav", target_sr=22050))
                for p in sample_paths
            ]
            max_dur = max(30, int(math.ceil(max(sf.info(w).duration for w in xtts_wavs))))
            self.stage = f"Extracting voice pattern from {len(xtts_wavs)} sample(s) (full length)..."
            with self._lock:
                gpt_cond_latent, speaker_embedding = model.get_conditioning_latents(
                    audio_path=xtts_wavs,
                    gpt_cond_len=min(60, max_dur),
                    gpt_cond_chunk_len=6,
                    max_ref_length=max_dur,
                )
        finally:
            self.stage = "Idle"
        profile_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "gpt_cond_latent": gpt_cond_latent.cpu(),
            "speaker_embedding": speaker_embedding.cpu(),
            "source_samples": [p.name for p in sample_paths],
            "created_at": datetime.now().isoformat(timespec="seconds"),
        }
        torch.save(payload, profile_path)
        return {
            "name": profile_path.parent.name,
            "source_samples": payload["source_samples"],
            "created_at": payload["created_at"],
            "elapsed_sec": round(time.perf_counter() - t0, 2),
        }

    def synthesize(
        self,
        text: str,
        profile_path: Path,
        output_dir: Path,
        output_name: str = "",
        language: str = "en",
        speed: float = 1.0,
        temperature: float = 0.7,
        repetition_penalty: float = 5.0,
        pause_between_sentences: float = 0.25,
        pitch_semitones: float = 0.0,
        output_format: str = "mp3",
    ) -> dict:
        """Synthesize text into WAV/MP3 using a saved voice profile."""
        if not text.strip():
            raise ValueError("Text cannot be empty.")
        if not profile_path.exists():
            raise FileNotFoundError(f"Voice profile not found: {profile_path.name}")

        t0 = time.perf_counter()
        self.clear_cancel()
        try:
            model = self.ensure_loaded()
            profile = torch.load(profile_path, map_location=self.device, weights_only=True)
            gpt_latent = profile["gpt_cond_latent"].to(self.device)
            spk_emb = profile["speaker_embedding"].to(self.device)

            chunks = split_into_chunks(text)
            sample_rate = 24000
            gap = np.zeros(int(pause_between_sentences * sample_rate), dtype=np.float32)
            parts: list[np.ndarray] = []

            with self._lock:
                for idx, chunk in enumerate(chunks):
                    if self.is_cancelled():
                        raise GenerationCancelledError("Generation stopped by user.")
                    self.stage = f"XTTS-v2 synthesizing chunk {idx + 1}/{len(chunks)}..."
                    out = model.inference(
                        text=chunk,
                        language=language,
                        gpt_cond_latent=gpt_latent,
                        speaker_embedding=spk_emb,
                        temperature=float(temperature),
                        repetition_penalty=float(repetition_penalty),
                        top_k=30,
                        top_p=0.80,
                        speed=float(speed),
                        enable_text_splitting=True,
                    )
                    wav = np.asarray(out["wav"], dtype=np.float32)
                    parts.append(wav)
                    if idx < len(chunks) - 1 and gap.size > 0:
                        parts.append(gap)

            self.stage = "Encoding output audio..."
            full_audio = np.concatenate(parts)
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
            stem = build_output_stem(output_name, profile_path.parent.name, "xtts", settings_tag)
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
            "chunks": len(chunks),
            "elapsed_sec": round(time.perf_counter() - t0, 2),
            "engine": "xtts-v2",
        }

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

            with self._lock:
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
    ) -> dict:
        """Synthesize text using Qwen3-TTS 0.6B-Base zero-shot voice cloning."""
        if not text.strip():
            raise ValueError("Text cannot be empty.")
        if not sample_paths:
            raise FileNotFoundError(
                "Qwen3-TTS needs at least one cleaned WAV sample inside this profile's samples/ folder."
            )

        t0 = time.perf_counter()
        self.clear_cancel()
        try:
            qwen3 = self.ensure_qwen3_loaded()
            src_sample = sample_paths[0]
            cache_dir = src_sample.parent.parent / ".engine_cache" / "qwen3"
            self.stage = f"Converting {src_sample.name} to 24 kHz WAV..."
            ref_wav = convert_to_engine_wav(src_sample, cache_dir / f"{src_sample.stem}_24k.wav", target_sr=24000)
            clean_ref_text = ref_text.strip()
            qwen_lang = QWEN3_LANG_MAP.get(language.lower(), "Auto")
            self.stage = "Qwen3-TTS synthesizing speech..."

            with self._lock:
                wavs, sr = qwen3.generate_voice_clone(
                    text=text.strip(),
                    language=qwen_lang,
                    ref_audio=str(ref_wav),
                    ref_text=clean_ref_text or None,
                    x_vector_only_mode=not bool(clean_ref_text),
                    temperature=max(0.1, float(temperature)),
                    repetition_penalty=max(1.0, float(repetition_penalty)),
                )

            if self.is_cancelled():
                raise GenerationCancelledError("Generation stopped by user.")
            self.stage = "Encoding output audio..."
            full_audio = np.asarray(wavs[0], dtype=np.float32).squeeze()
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
            profile_name = src_sample.parent.parent.name if src_sample.parent.name == "samples" else "voice"
            stem = build_output_stem(output_name, profile_name, "qwen3", settings_tag)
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
            "engine": "qwen3-tts",
        }
