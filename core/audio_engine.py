"""Audio loading, editing, analysis, and export utilities powered by imageio-ffmpeg and librosa."""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path

import imageio_ffmpeg
import librosa
import noisereduce as nr
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

FFMPEG_EXE = imageio_ffmpeg.get_ffmpeg_exe()
SUPPORTED_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac", ".webm", ".wma"}
SUPPORTED_VIDEO_EXTS = {".mp4", ".mkv", ".mov", ".avi", ".webm", ".flv", ".wmv", ".m4v", ".mpeg", ".mpg", ".3gp"}


@dataclass
class AudioEditOptions:
    """Parameters for cleaning and shaping a raw voice sample."""

    start_sec: float = 0.0
    end_sec: float | None = None
    apply_highpass: bool = True
    highpass_hz: int = 80
    apply_lowpass: bool = False
    lowpass_hz: int = 10000
    apply_denoise: bool = True
    denoise_strength: float = 0.75
    remove_silence: bool = True
    silence_top_db: int = 28
    pause_gap_sec: float = 0.25
    speed_factor: float = 1.0
    pitch_semitones: float = 0.0
    fade_in_ms: int = 20
    fade_out_ms: int = 40
    target_sr: int = 22050
    target_peak_dbfs: float = -1.0


def load_audio(path: Path, target_sr: int = 22050) -> tuple[np.ndarray, int]:
    """Decode any audio format into a mono float32 array using bundled ffmpeg."""
    if not path.exists():
        raise FileNotFoundError(f"Audio file not found: {path}")

    cmd = [
        FFMPEG_EXE,
        "-v",
        "error",
        "-i",
        str(path),
        "-ac",
        "1",
        "-ar",
        str(target_sr),
        "-f",
        "f32le",
        "-",
    ]
    res = subprocess.run(cmd, capture_output=True, check=True)
    audio = np.frombuffer(res.stdout, dtype=np.float32).copy()
    if audio.size == 0:
        raise ValueError(f"Decoded audio is empty: {path.name}")
    return np.clip(audio, -1.0, 1.0), target_sr


def export_mp3(wav_path: Path, mp3_path: Path, bitrate: str = "192k") -> None:
    """Convert a WAV file to MP3 using bundled ffmpeg."""
    subprocess.run(
        [FFMPEG_EXE, "-y", "-v", "error", "-i", str(wav_path), "-b:a", bitrate, str(mp3_path)],
        check=True,
    )


def compute_waveform_peaks(audio: np.ndarray, num_bars: int = 240) -> list[float]:
    """Downsample audio amplitude into normalized peak bars for UI visualization."""
    if audio.size == 0:
        return []
    step = max(1, len(audio) // num_bars)
    trimmed = audio[: step * min(num_bars, len(audio) // step)]
    if trimmed.size == 0:
        return [float(np.max(np.abs(audio)))]
    bars = np.max(np.abs(trimmed.reshape(-1, step)), axis=1)
    return [round(float(x), 4) for x in bars]


def audio_stats(audio: np.ndarray, sr: int) -> dict[str, float | int]:
    """Return duration, sample rate, and peak/RMS dBFS metrics."""
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    rms = float(np.sqrt(np.mean(np.square(audio)))) if audio.size else 0.0
    peak_db = round(20.0 * np.log10(max(peak, 1e-9)), 2)
    rms_db = round(20.0 * np.log10(max(rms, 1e-9)), 2)
    return {
        "duration_sec": round(len(audio) / sr, 2),
        "sample_rate": sr,
        "peak_dbfs": peak_db,
        "rms_dbfs": rms_db,
    }


def _extract_noise_clip(y: np.ndarray, sr: int, window_sec: float = 0.4) -> np.ndarray | None:
    """Find the quietest non-silent window to use as the room-noise floor profile."""
    win = int(window_sec * sr)
    if len(y) < win * 2:
        return None
    hop = max(1, win // 2)
    best_rms = float("inf")
    best_slice = None
    for start in range(0, len(y) - win + 1, hop):
        seg = y[start : start + win]
        rms = float(np.sqrt(np.mean(np.square(seg))))
        if 1e-6 < rms < best_rms:
            best_rms = rms
            best_slice = seg
    return best_slice


def _denoise_audio(y: np.ndarray, sr: int, strength: float) -> np.ndarray:
    """Two-stage spectral noise reduction using an auto-detected room-noise floor."""
    s = float(np.clip(strength, 0.0, 1.0))
    if s <= 0 or y.size == 0:
        return y

    y_noise = _extract_noise_clip(y, sr)

    # Stage 1: Stationary reduction targets constant fan/AC/mic hiss using the noise floor
    out = nr.reduce_noise(
        y=y,
        sr=sr,
        y_noise=y_noise,
        stationary=True,
        prop_decrease=s,
        n_std_thresh_stationary=max(0.8, 1.8 - 0.8 * s),
        n_fft=1024,
    ).astype(np.float32)

    # Stage 2: Gentle non-stationary pass cleans varying room/ambient noise
    if s >= 0.35:
        out = nr.reduce_noise(
            y=out,
            sr=sr,
            stationary=False,
            prop_decrease=min(0.85, s * 0.65),
            n_fft=1024,
        ).astype(np.float32)

    return out


def _apply_fades(y: np.ndarray, sr: int, fade_in_ms: int, fade_out_ms: int) -> np.ndarray:
    """Apply smooth linear fade-in and fade-out to avoid clicks."""
    n = len(y)
    if fade_in_ms > 0:
        fi = min(n // 2, int(sr * fade_in_ms / 1000))
        if fi > 0:
            y[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    if fade_out_ms > 0:
        fo = min(n // 2, int(sr * fade_out_ms / 1000))
        if fo > 0:
            y[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)
    return y


def edit_audio(audio: np.ndarray, sr: int, opts: AudioEditOptions) -> tuple[np.ndarray, int]:
    """Run the full non-destructive audio editing pipeline."""
    start_idx = max(0, int(opts.start_sec * sr))
    end_idx = len(audio) if opts.end_sec is None or opts.end_sec <= 0 else min(len(audio), int(opts.end_sec * sr))
    if end_idx <= start_idx:
        raise ValueError("End time must be greater than start time.")

    y = audio[start_idx:end_idx].copy()

    if sr != opts.target_sr:
        y = librosa.resample(y, orig_sr=sr, target_sr=opts.target_sr)
        sr = opts.target_sr

    if opts.apply_highpass and 0 < opts.highpass_hz < sr // 2:
        sos = butter(4, opts.highpass_hz, btype="highpass", fs=sr, output="sos")
        y = sosfilt(sos, y).astype(np.float32)

    if opts.apply_lowpass and 0 < opts.lowpass_hz < sr // 2:
        sos = butter(4, opts.lowpass_hz, btype="lowpass", fs=sr, output="sos")
        y = sosfilt(sos, y).astype(np.float32)

    if opts.apply_denoise and opts.denoise_strength > 0:
        y = _denoise_audio(y, sr, opts.denoise_strength)

    if opts.remove_silence and y.size > 0:
        intervals = librosa.effects.split(y, top_db=opts.silence_top_db)
        if len(intervals) > 0:
            gap = np.zeros(int(opts.pause_gap_sec * sr), dtype=np.float32)
            chunks = []
            for idx, (s, e) in enumerate(intervals):
                chunks.append(y[s:e])
                if idx < len(intervals) - 1 and gap.size > 0:
                    chunks.append(gap)
            y = np.concatenate(chunks)

    if abs(opts.speed_factor - 1.0) > 1e-3:
        y = librosa.effects.time_stretch(y, rate=float(opts.speed_factor)).astype(np.float32)

    if abs(opts.pitch_semitones) > 1e-3:
        y = librosa.effects.pitch_shift(y, sr=sr, n_steps=float(opts.pitch_semitones)).astype(np.float32)

    y = _apply_fades(y, sr, opts.fade_in_ms, opts.fade_out_ms)

    peak = float(np.max(np.abs(y))) if y.size else 0.0
    if peak > 0:
        target_amp = 10.0 ** (opts.target_peak_dbfs / 20.0)
        y = (y / peak) * target_amp

    return y.astype(np.float32), sr


def save_wav(path: Path, audio: np.ndarray, sr: int) -> None:
    """Write float32 audio to a WAV file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), audio, sr)


def convert_to_engine_wav(src_path: Path, dest_wav: Path, target_sr: int) -> Path:
    """Convert any raw/cleaned audio file to a normalized mono WAV at the engine's native sample rate."""
    if dest_wav.exists() and dest_wav.stat().st_mtime >= src_path.stat().st_mtime:
        return dest_wav
    dest_wav.parent.mkdir(parents=True, exist_ok=True)
    audio, sr = load_audio(src_path, target_sr=target_sr)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 0:
        audio = (audio / peak) * (10.0 ** (-1.0 / 20.0))
    save_wav(dest_wav, audio.astype(np.float32), sr)
    return dest_wav


def extract_audio_from_video(
    video_path: Path,
    dest_audio: Path,
    start_sec: float = 0.0,
    end_sec: float | None = None,
    audio_format: str = "wav",
    sample_rate: int = 24000,
) -> dict:
    """Extract audio track from any video file into WAV or MP3 using bundled ffmpeg."""
    if not video_path.exists():
        raise FileNotFoundError(f"Video file not found: {video_path}")
    if end_sec is not None and end_sec <= start_sec:
        raise ValueError("End time must be greater than start time.")

    dest_audio.parent.mkdir(parents=True, exist_ok=True)
    cmd = [FFMPEG_EXE, "-y", "-v", "error"]
    if start_sec > 0:
        cmd.extend(["-ss", str(start_sec)])
    if end_sec is not None and end_sec > 0:
        cmd.extend(["-to", str(end_sec)])
    cmd.extend(["-i", str(video_path), "-vn", "-ac", "1", "-ar", str(sample_rate)])
    if audio_format == "mp3":
        cmd.extend(["-b:a", "192k"])
    cmd.append(str(dest_audio))

    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not dest_audio.exists() or dest_audio.stat().st_size == 0:
        err_msg = (res.stderr or "").strip() or "No audio stream found in video file."
        raise ValueError(f"Video audio extraction failed: {err_msg}")

    extracted, sr = load_audio(dest_audio, target_sr=sample_rate)
    return {
        "filename": dest_audio.name,
        "duration_sec": round(len(extracted) / sr, 2),
        "sample_rate": sr,
        "size_kb": round(dest_audio.stat().st_size / 1024, 1),
    }


def crop_video(
    video_path: Path,
    dest_video: Path,
    start_sec: float = 0.0,
    end_sec: float | None = None,
) -> dict:
    """Trim/crop a video file between start_sec and end_sec using bundled ffmpeg."""
    if not video_path.exists():
        raise FileNotFoundError(f"Video file not found: {video_path}")
    if end_sec is not None and end_sec <= start_sec:
        raise ValueError("End time must be greater than start time.")

    dest_video.parent.mkdir(parents=True, exist_ok=True)
    cmd = [FFMPEG_EXE, "-y", "-v", "error"]
    if start_sec > 0:
        cmd.extend(["-ss", str(start_sec)])
    cmd.extend(["-i", str(video_path)])
    if end_sec is not None and end_sec > 0:
        cmd.extend(["-t", str(round(end_sec - max(0.0, start_sec), 3))])
    cmd.extend(["-c", "copy", "-avoid_negative_ts", "make_zero", str(dest_video)])

    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not dest_video.exists() or dest_video.stat().st_size == 0:
        err_msg = (res.stderr or "").strip() or "Video crop failed."
        raise ValueError(f"Video crop failed: {err_msg}")

    return {
        "filename": dest_video.name,
        "size_kb": round(dest_video.stat().st_size / 1024, 1),
    }


def _speaker_feature_vector(seg: np.ndarray, sr: int) -> np.ndarray:
    """Extract a compact speaker-identity embedding (MFCC + pitch + spectral stats)."""
    mfcc = librosa.feature.mfcc(y=seg, sr=sr, n_mfcc=20)
    mfcc_mean = np.mean(mfcc, axis=1)
    mfcc_std = np.std(mfcc, axis=1)

    try:
        f0 = librosa.yin(seg, fmin=65.0, fmax=420.0, sr=sr)
        voiced = f0[(f0 > 70.0) & (f0 < 400.0)]
        f0_med = float(np.median(voiced)) if voiced.size else 150.0
        f0_iqr = float(np.percentile(voiced, 75) - np.percentile(voiced, 25)) if voiced.size > 4 else 20.0
    except Exception:
        f0_med, f0_iqr = 150.0, 20.0

    cent = float(np.mean(librosa.feature.spectral_centroid(y=seg, sr=sr)))
    vec = np.concatenate([mfcc_mean, mfcc_std, np.array([f0_med / 50.0, f0_iqr / 20.0, cent / 1000.0], dtype=np.float32)])
    return vec.astype(np.float32)


def separate_speakers(
    audio_path: Path,
    out_dir: Path,
    base_stem: str,
    num_speakers: int | None = None,
    target_sr: int = 24000,
) -> list[dict]:
    """Analyze speaking patterns in an audio file and export one WAV per detected speaker."""
    from scipy.cluster.hierarchy import fcluster, linkage
    from scipy.spatial.distance import pdist

    y, sr = load_audio(audio_path, target_sr=target_sr)
    intervals = librosa.effects.split(y, top_db=28)
    if len(intervals) == 0:
        return []

    # Merge tiny pauses (< 0.35s) and drop very short blips (< 0.35s)
    merged: list[tuple[int, int]] = []
    min_gap = int(0.35 * sr)
    min_len = int(0.35 * sr)
    for s, e in intervals:
        if merged and (s - merged[-1][1]) < min_gap:
            merged[-1] = (merged[-1][0], e)
        else:
            merged.append((int(s), int(e)))

    # Sub-window long segments (> 3.5s) into ~2.5s windows to capture speaker turns
    max_win = int(3.5 * sr)
    step_win = int(2.5 * sr)
    segments: list[np.ndarray] = []
    seg_spans: list[tuple[float, float]] = []
    for s, e in merged:
        if (e - s) < min_len:
            continue
        if (e - s) <= max_win:
            segments.append(y[s:e])
            seg_spans.append((s / sr, e / sr))
        else:
            pos = s
            while pos < e:
                end_pos = min(e, pos + step_win)
                if (end_pos - pos) >= min_len:
                    segments.append(y[pos:end_pos])
                    seg_spans.append((pos / sr, end_pos / sr))
                elif segments:
                    segments[-1] = np.concatenate([segments[-1], y[pos:end_pos]])
                    seg_spans[-1] = (seg_spans[-1][0], end_pos / sr)
                pos = end_pos

    if not segments:
        return []

    if len(segments) == 1 or num_speakers == 1:
        labels = [1] * len(segments)
    else:
        feats = np.vstack([_speaker_feature_vector(seg, sr) for seg in segments])
        std = np.std(feats, axis=0)
        std[std < 1e-6] = 1.0
        feats_norm = (feats - np.mean(feats, axis=0)) / std

        dists = pdist(feats_norm, metric="cosine")
        dists = np.nan_to_num(dists, nan=0.0, posinf=1.0, neginf=0.0)
        z = linkage(dists, method="average")

        if num_speakers and num_speakers >= 2:
            k = min(num_speakers, len(segments))
            labels = list(fcluster(z, t=k, criterion="maxclust"))
        else:
            # Auto-detect speaker count via cosine distance threshold
            labels = list(fcluster(z, t=0.45, criterion="distance"))
            # Cap at 6 speakers for clean UX
            if len(set(labels)) > 6:
                labels = list(fcluster(z, t=6, criterion="maxclust"))

    # Group segments by speaker ordered by first appearance
    order: list[int] = []
    grouped: dict[int, list[tuple[np.ndarray, tuple[float, float]]]] = {}
    for lbl, seg, sp_span in zip(labels, segments, seg_spans):
        if lbl not in grouped:
            order.append(lbl)
            grouped[lbl] = []
        grouped[lbl].append((seg, sp_span))

    gap_sec = 0.2
    gap = np.zeros(int(gap_sec * sr), dtype=np.float32)
    out_dir.mkdir(parents=True, exist_ok=True)
    speakers_out: list[dict] = []

    for idx, lbl in enumerate(order, start=1):
        items = grouped[lbl]
        parts: list[np.ndarray] = []
        source_spans: list[dict[str, float]] = []
        dst_cursor = 0.0
        for s_i, (seg, (orig_s, orig_e)) in enumerate(items):
            seg_dur = len(seg) / float(sr)
            source_spans.append({
                "orig_start": round(orig_s, 3),
                "orig_end": round(orig_e, 3),
                "dst_start": round(dst_cursor, 3),
                "dst_end": round(dst_cursor + seg_dur, 3),
            })
            dst_cursor += seg_dur
            parts.append(_apply_fades(seg.copy(), sr, 10, 10))
            if s_i < len(items) - 1:
                parts.append(gap)
                dst_cursor += gap_sec
        combined = np.concatenate(parts).astype(np.float32)
        peak = float(np.max(np.abs(combined))) if combined.size else 0.0
        if peak > 0:
            combined = (combined / peak) * (10.0 ** (-1.0 / 20.0))

        dest_path = out_dir / f"{base_stem}_speaker_{idx}.wav"
        if dest_path.exists():
            n = 2
            while (out_dir / f"{base_stem}_speaker_{idx}_{n}.wav").exists():
                n += 1
            dest_path = out_dir / f"{base_stem}_speaker_{idx}_{n}.wav"

        save_wav(dest_path, combined, sr)
        speakers_out.append(
            {
                "speaker_label": f"Speaker {idx}",
                "filename": dest_path.name,
                "duration_sec": round(len(combined) / sr, 2),
                "segment_count": len(items),
                "size_kb": round(dest_path.stat().st_size / 1024, 1),
                "peaks": compute_waveform_peaks(combined, num_bars=120),
                "source_spans": source_spans,
            }
        )

    return speakers_out
