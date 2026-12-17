"""SonicLab Studio — FastAPI application server."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import shutil
import zipfile
from datetime import datetime
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from core.audio_engine import (
    SUPPORTED_AUDIO_EXTS,
    SUPPORTED_VIDEO_EXTS,
    AudioEditOptions,
    audio_stats,
    compute_waveform_peaks,
    crop_video,
    edit_audio,
    extract_audio_from_video,
    load_audio,
    save_wav,
    separate_speakers,
)
from core.model_manager import ModelManager
from core.voice_engine import (
    GenerationCancelledError,
    SUPPORTED_LANGUAGES,
    VoiceCloneEngine,
    is_f5_cached,
    is_qwen3_17b_cached,
    is_qwen3_cached,
    is_qwen3_voicedesign_cached,
    sanitize_name,
)

BASE_DIR = Path(__file__).resolve().parent
RAW_DIR = BASE_DIR / "audio_raw"
CLEANED_DIR = BASE_DIR / "audio_cleaned"
PROFILES_DIR = BASE_DIR / "voice_profiles"
OUTPUTS_DIR = BASE_DIR / "outputs"
VIDEO_CROPS_DIR = BASE_DIR / "video_crops"
FRONTEND_DIST_DIR = BASE_DIR / "frontend" / "dist"

for d in (RAW_DIR, CLEANED_DIR, PROFILES_DIR, OUTPUTS_DIR, VIDEO_CROPS_DIR):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="SonicLab Studio", version="1.0.0")
engine = VoiceCloneEngine()
model_manager = ModelManager(engine)

if (FRONTEND_DIST_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST_DIR / "assets")), name="frontend_assets")
app.mount("/media/raw", StaticFiles(directory=str(RAW_DIR)), name="raw_media")
app.mount("/media/cleaned", StaticFiles(directory=str(CLEANED_DIR)), name="cleaned_media")
app.mount("/media/profiles", StaticFiles(directory=str(PROFILES_DIR)), name="profiles_media")
app.mount("/media/outputs", StaticFiles(directory=str(OUTPUTS_DIR)), name="outputs_media")
app.mount("/media/videos", StaticFiles(directory=str(VIDEO_CROPS_DIR)), name="videos_media")


def _safe_path(directory: Path, filename: str) -> Path:
    """Prevent path traversal outside the target directory."""
    resolved = (directory / Path(filename).name).resolve()
    if resolved.parent != directory.resolve():
        raise HTTPException(status_code=400, detail="Invalid filename.")
    return resolved


def _list_files(directory: Path, exts: set[str] | None = None) -> list[dict]:
    items = []
    for p in sorted(directory.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
        if not p.is_file():
            continue
        if exts and p.suffix.lower() not in exts:
            continue
        stat = p.stat()
        items.append(
            {
                "name": p.name,
                "size_kb": round(stat.st_size / 1024, 1),
                "modified_at": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M"),
            }
        )
    return items


class EditAudioRequest(BaseModel):
    filename: str
    profile_name: str = ""
    output_name: str = "reference_cleaned"
    start_sec: float = 0.0
    end_sec: float | None = None
    apply_highpass: bool = True
    highpass_hz: int = 80
    apply_lowpass: bool = False
    lowpass_hz: int = 10000
    apply_denoise: bool = True
    denoise_strength: float = Field(0.75, ge=0.0, le=1.0)
    remove_silence: bool = True
    silence_top_db: int = Field(28, ge=10, le=60)
    pause_gap_sec: float = Field(0.25, ge=0.0, le=2.0)
    speed_factor: float = Field(1.0, ge=0.6, le=1.5)
    pitch_semitones: float = Field(0.0, ge=-6.0, le=6.0)
    fade_in_ms: int = Field(20, ge=0, le=500)
    fade_out_ms: int = Field(40, ge=0, le=500)
    target_peak_dbfs: float = Field(-1.0, ge=-12.0, le=-0.1)


class CropAudioRequest(BaseModel):
    filename: str
    start_sec: float = Field(0.0, ge=0.0)
    end_sec: float | None = None
    output_name: str = ""
    profile_name: str = ""
    save_to_profile: bool = True


class CreateProfileRequest(BaseModel):
    profile_name: str
    cleaned_filenames: list[str] = []
    raw_filenames: list[str] = []


class AddProfileSamplesRequest(BaseModel):
    cleaned_filenames: list[str] = []
    raw_filenames: list[str] = []


class RenameProfileRequest(BaseModel):
    new_name: str


class SynthesizeRequest(BaseModel):
    text: str
    profile_name: str = ""
    engine: str = "f5-tts"
    ref_text: str = ""
    voice_instruct: str = ""
    nfe_step: int = Field(24, ge=8, le=64)
    cfg_strength: float = Field(2.0, ge=0.5, le=5.0)
    output_name: str = ""
    language: str = "en"
    speed: float = Field(1.0, ge=0.6, le=1.5)
    temperature: float = Field(0.7, ge=0.1, le=1.0)
    repetition_penalty: float = Field(5.0, ge=1.0, le=10.0)
    pause_between_sentences: float = Field(0.25, ge=0.0, le=1.5)
    pitch_semitones: float = Field(0.0, ge=-6.0, le=6.0)
    output_format: str = "mp3"


class BatchSynthesizeRequest(BaseModel):
    lines: list[str]
    profile_name: str
    engine: str = "f5-tts"
    prefix: str = "batch_note"
    language: str = "en"
    speed: float = Field(1.0, ge=0.6, le=1.5)
    temperature: float = Field(0.7, ge=0.1, le=1.0)
    repetition_penalty: float = Field(5.0, ge=1.0, le=10.0)
    output_format: str = "mp3"


class ModelDownloadRequest(BaseModel):
    model_ids: list[str]


class ModelCancelRequest(BaseModel):
    model_id: str


@app.get("/")
@app.get("/models")
def serve_index() -> FileResponse:
    dist_index = FRONTEND_DIST_DIR / "index.html"
    if not dist_index.exists():
        raise HTTPException(status_code=503, detail="Frontend not built. Run 'npm run build' in frontend/.")
    return FileResponse(str(dist_index), headers={"Cache-Control": "no-cache"})


@app.get("/api/status")
def get_status() -> dict:
    return {
        "device": engine.device,
        "f5_loaded": engine.is_f5_loaded,
        "qwen3_loaded": engine.is_qwen3_loaded,
        "qwen3_17b_loaded": engine.is_qwen3_17b_loaded,
        "qwen3_vd_loaded": engine.is_qwen3_vd_loaded,
        "f5_cached": is_f5_cached(),
        "qwen3_cached": is_qwen3_cached(),
        "qwen3_17b_cached": is_qwen3_17b_cached(),
        "qwen3_vd_cached": is_qwen3_voicedesign_cached(),
        "stage": engine.stage,
        "languages": SUPPORTED_LANGUAGES,
        "counts": {
            "raw": len(_list_files(RAW_DIR, SUPPORTED_AUDIO_EXTS)),
            "cleaned": len(_list_files(CLEANED_DIR, {".wav"})),
            "profiles": len([d for d in PROFILES_DIR.iterdir() if d.is_dir()]),
            "outputs": len(_list_files(OUTPUTS_DIR, {".wav", ".mp3"})),
        },
    }


@app.get("/api/models")
def list_ai_models() -> dict:
    models = model_manager.list_models()
    return {
        "device": engine.device,
        "total_disk_bytes": sum(m["disk_bytes"] for m in models),
        "models": models,
    }


@app.get("/api/models/stream")
async def stream_ai_models() -> StreamingResponse:
    async def event_gen():
        while True:
            models = model_manager.list_models()
            payload = {
                "device": engine.device,
                "total_disk_bytes": sum(m["disk_bytes"] for m in models),
                "models": models,
            }
            yield f"data: {json.dumps(payload)}\n\n"
            if not any(m["download"]["status"] == "downloading" for m in models):
                break
            await asyncio.sleep(0.35)

    return StreamingResponse(event_gen(), media_type="text/event-stream")


@app.post("/api/models/download")
def download_ai_models(req: ModelDownloadRequest) -> dict:
    if not req.model_ids:
        raise HTTPException(status_code=400, detail="Select at least one model to download.")
    try:
        started = model_manager.start_download(req.model_ids)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"started": started, "models": model_manager.list_models()}


@app.post("/api/models/download/cancel")
def cancel_ai_model_download(req: ModelCancelRequest) -> dict:
    try:
        cancelled = model_manager.cancel_download(req.model_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"cancelled": cancelled}


@app.post("/api/models/{model_id}/load")
def load_ai_model(model_id: str) -> dict:
    try:
        return model_manager.load_model(model_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/api/models/{model_id}")
def delete_ai_model(model_id: str) -> dict:
    try:
        return model_manager.delete_model(model_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/models/unload")
def unload_models() -> dict:
    engine.unload_all()
    return {"status": "unloaded"}


@app.get("/api/audio/raw")
def list_raw_audio() -> list[dict]:
    return _list_files(RAW_DIR, SUPPORTED_AUDIO_EXTS)


@app.post("/api/audio/upload")
async def upload_raw_audio(file: UploadFile = File(...), profile_name: str = Form("")) -> dict:
    original = Path(file.filename or "recording.webm")
    ext = original.suffix.lower() if original.suffix.lower() in SUPPORTED_AUDIO_EXTS else ".webm"
    stem = sanitize_name(original.stem, f"mic_{datetime.now().strftime('%d_%b_%Y_%I_%M_%p')}")
    prof_prefix = sanitize_name(profile_name, "") if profile_name else ""
    if prof_prefix and not stem.lower().startswith(f"{prof_prefix.lower()}__"):
        stem = f"{prof_prefix}__{stem}"
    dest = _safe_path(RAW_DIR, f"{stem}{ext}")
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    dest.write_bytes(content)
    return {"filename": dest.name, "size_kb": round(len(content) / 1024, 1), "profile_name": prof_prefix}


@app.post("/api/video/extract")
async def extract_video_audio(
    file: UploadFile = File(...),
    profile_name: str = Form(""),
    output_format: str = Form("wav"),
    start_sec: float = Form(0.0),
    end_sec: str = Form(""),
    sample_rate: int = Form(24000),
    add_to_profile: bool = Form(False),
    separate_speakers_flag: bool = Form(False),
    num_speakers: int = Form(0),
) -> dict:
    original = Path(file.filename or "video.mp4")
    v_ext = original.suffix.lower() if original.suffix.lower() in SUPPORTED_VIDEO_EXTS else ".mp4"
    fmt = "mp3" if output_format.lower() == "mp3" else "wav"
    stem = sanitize_name(original.stem, f"video_{datetime.now().strftime('%d_%b_%Y_%I_%M_%p')}")
    prof_prefix = sanitize_name(profile_name, "") if profile_name else ""
    if prof_prefix and not stem.lower().startswith(f"{prof_prefix.lower()}__"):
        stem = f"{prof_prefix}__{stem}"

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded video file is empty.")

    tmp_video = RAW_DIR / f"_tmp_{datetime.now().strftime('%Y%m%d%H%M%S%f')}{v_ext}"
    dest_audio = _safe_path(RAW_DIR, f"{stem}.{fmt}")
    if dest_audio.exists():
        idx = 2
        while (_safe_path(RAW_DIR, f"{stem}_{idx}.{fmt}")).exists():
            idx += 1
        dest_audio = _safe_path(RAW_DIR, f"{stem}_{idx}.{fmt}")

    end_val = float(end_sec) if end_sec.strip() else None
    try:
        tmp_video.write_bytes(content)
        info = extract_audio_from_video(
            tmp_video,
            dest_audio,
            start_sec=max(0.0, float(start_sec)),
            end_sec=end_val,
            audio_format=fmt,
            sample_rate=sample_rate if sample_rate in (16000, 22050, 24000, 44100, 48000) else 24000,
        )
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        if tmp_video.exists():
            tmp_video.unlink()

    added_to_profile = None
    if add_to_profile and prof_prefix:
        p_dir = _profile_dir(prof_prefix)
        if p_dir.exists():
            samples_dir = p_dir / "samples"
            samples_dir.mkdir(parents=True, exist_ok=True)
            copied_name = _copy_sample_unique(dest_audio, samples_dir)
            added_to_profile = {"profile": p_dir.name, "sample": copied_name}

    speakers_list: list[dict] = []
    if separate_speakers_flag:
        sr_val = sample_rate if sample_rate in (16000, 22050, 24000, 44100, 48000) else 24000
        speakers_list = separate_speakers(
            dest_audio,
            RAW_DIR,
            base_stem=dest_audio.stem,
            num_speakers=num_speakers if num_speakers >= 1 else None,
            target_sr=sr_val,
        )
        for sp in speakers_list:
            sp["url"] = f"/media/raw/{sp['filename']}"

    return {
        **info,
        "url": f"/media/raw/{dest_audio.name}",
        "profile_name": prof_prefix,
        "added_to_profile": added_to_profile,
        "speakers": speakers_list,
    }


@app.post("/api/video/crop")
async def crop_video_endpoint(
    file: UploadFile = File(...),
    start_sec: float = Form(0.0),
    end_sec: str = Form(""),
) -> dict:
    original = Path(file.filename or "video.mp4")
    v_ext = original.suffix.lower() if original.suffix.lower() in SUPPORTED_VIDEO_EXTS else ".mp4"
    stem = sanitize_name(original.stem, f"video_{datetime.now().strftime('%d_%b_%Y_%I_%M_%p')}")
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded video file is empty.")

    tmp_video = VIDEO_CROPS_DIR / f"_tmp_{datetime.now().strftime('%Y%m%d%H%M%S%f')}{v_ext}"
    dest_video = _safe_path(VIDEO_CROPS_DIR, f"{stem}_cropped{v_ext}")
    if dest_video.exists():
        idx = 2
        while (_safe_path(VIDEO_CROPS_DIR, f"{stem}_cropped_{idx}{v_ext}")).exists():
            idx += 1
        dest_video = _safe_path(VIDEO_CROPS_DIR, f"{stem}_cropped_{idx}{v_ext}")

    end_val = float(end_sec) if end_sec.strip() else None
    try:
        tmp_video.write_bytes(content)
        info = crop_video(
            tmp_video,
            dest_video,
            start_sec=max(0.0, float(start_sec)),
            end_sec=end_val,
        )
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        if tmp_video.exists():
            tmp_video.unlink()

    return {
        **info,
        "url": f"/media/videos/{dest_video.name}",
    }


@app.get("/api/audio/inspect/{filename}")
def inspect_raw_audio(filename: str) -> dict:
    path = _safe_path(RAW_DIR, filename)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Raw audio file not found.")
    st = path.stat()
    cache_dir = RAW_DIR / ".inspect_cache"
    cache_file = cache_dir / f"{path.name}.{st.st_mtime_ns}.{st.st_size}.json"
    if cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            return {
                "filename": path.name,
                "url": f"/media/raw/{path.name}",
                "stats": cached["stats"],
                "peaks": cached["peaks"],
            }
        except Exception:
            pass

    audio, sr = load_audio(path, target_sr=22050)
    stats = audio_stats(audio, sr)
    peaks = compute_waveform_peaks(audio)
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        cache_file.write_text(json.dumps({"stats": stats, "peaks": peaks}), encoding="utf-8")
    except Exception:
        pass
    return {
        "filename": path.name,
        "url": f"/media/raw/{path.name}",
        "stats": stats,
        "peaks": peaks,
    }


@app.delete("/api/audio/raw/{filename}")
def delete_raw_audio(filename: str) -> dict:
    path = _safe_path(RAW_DIR, filename)
    if path.exists():
        path.unlink()
    cache_dir = RAW_DIR / ".inspect_cache"
    if cache_dir.exists():
        for cf in cache_dir.glob(f"{path.name}.*.json"):
            cf.unlink(missing_ok=True)
    return {"deleted": filename}


@app.get("/api/audio/cleaned")
def list_cleaned_audio() -> list[dict]:
    return _list_files(CLEANED_DIR, {".wav"})


@app.delete("/api/audio/cleaned/{filename}")
def delete_cleaned_audio(filename: str) -> dict:
    path = _safe_path(CLEANED_DIR, filename)
    if path.exists():
        path.unlink()
    return {"deleted": filename}


@app.post("/api/audio/edit")
def process_audio_edit(req: EditAudioRequest) -> dict:
    raw_path = _safe_path(RAW_DIR, req.filename)
    if not raw_path.exists():
        raise HTTPException(status_code=404, detail="Raw audio file not found.")

    raw_audio, raw_sr = load_audio(raw_path, target_sr=22050)
    opts = AudioEditOptions(
        start_sec=req.start_sec,
        end_sec=req.end_sec,
        apply_highpass=req.apply_highpass,
        highpass_hz=req.highpass_hz,
        apply_lowpass=req.apply_lowpass,
        lowpass_hz=req.lowpass_hz,
        apply_denoise=req.apply_denoise,
        denoise_strength=req.denoise_strength,
        remove_silence=req.remove_silence,
        silence_top_db=req.silence_top_db,
        pause_gap_sec=req.pause_gap_sec,
        speed_factor=req.speed_factor,
        pitch_semitones=req.pitch_semitones,
        fade_in_ms=req.fade_in_ms,
        fade_out_ms=req.fade_out_ms,
        target_peak_dbfs=req.target_peak_dbfs,
    )
    cleaned, sr = edit_audio(raw_audio, raw_sr, opts)
    out_stem = sanitize_name(req.output_name, "reference_cleaned")
    out_path = _safe_path(CLEANED_DIR, f"{out_stem}.wav")
    save_wav(out_path, cleaned, sr)

    added_to_profile = None
    if req.profile_name.strip():
        p_dir = _profile_dir(req.profile_name)
        if p_dir.exists():
            samples_dir = p_dir / "samples"
            samples_dir.mkdir(parents=True, exist_ok=True)
            dest = samples_dir / out_path.name
            if dest.exists():
                idx = 2
                while (samples_dir / f"{out_stem}_{idx}.wav").exists():
                    idx += 1
                dest = samples_dir / f"{out_stem}_{idx}.wav"
            shutil.copy2(out_path, dest)
            added_to_profile = {"profile": p_dir.name, "sample": dest.name}

    return {
        "filename": out_path.name,
        "url": f"/media/cleaned/{out_path.name}",
        "stats": audio_stats(cleaned, sr),
        "peaks": compute_waveform_peaks(cleaned),
        "added_to_profile": added_to_profile,
    }


@app.post("/api/audio/crop")
def crop_audio_endpoint(req: CropAudioRequest) -> dict:
    """Fast lossless-pipeline crop of a raw audio file without denoise/silence removal."""
    raw_path = _safe_path(RAW_DIR, req.filename)
    if not raw_path.exists():
        raise HTTPException(status_code=404, detail="Raw audio file not found.")

    raw_audio, raw_sr = load_audio(raw_path, target_sr=24000)
    opts = AudioEditOptions(
        start_sec=req.start_sec,
        end_sec=req.end_sec,
        apply_highpass=False,
        apply_lowpass=False,
        apply_denoise=False,
        remove_silence=False,
        speed_factor=1.0,
        pitch_semitones=0.0,
        fade_in_ms=5,
        fade_out_ms=5,
        target_sr=24000,
        target_peak_dbfs=-1.0,
    )
    try:
        cropped, sr = edit_audio(raw_audio, raw_sr, opts)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    default_stem = f"{raw_path.stem}_cropped"
    out_stem = sanitize_name(req.output_name, default_stem)
    out_path = _safe_path(CLEANED_DIR, f"{out_stem}.wav")
    save_wav(out_path, cropped, sr)

    added_to_profile = None
    if req.save_to_profile and req.profile_name.strip():
        p_dir = _profile_dir(req.profile_name)
        if p_dir.exists():
            samples_dir = p_dir / "samples"
            samples_dir.mkdir(parents=True, exist_ok=True)
            copied_name = _copy_sample_unique(out_path, samples_dir)
            added_to_profile = {"profile": p_dir.name, "sample": copied_name}

    return {
        "filename": out_path.name,
        "url": f"/media/cleaned/{out_path.name}",
        "stats": audio_stats(cropped, sr),
        "peaks": compute_waveform_peaks(cropped),
        "added_to_profile": added_to_profile,
    }


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _migrate_legacy_profiles() -> None:
    """Move any legacy top-level <name>.pt files into <name>/profile.pt."""
    for pt_file in list(PROFILES_DIR.glob("*.pt")):
        stem = sanitize_name(pt_file.stem, "my_voice")
        p_dir = PROFILES_DIR / stem
        samples_dir = p_dir / "samples"
        samples_dir.mkdir(parents=True, exist_ok=True)
        target_pt = p_dir / "profile.pt"
        if not target_pt.exists():
            shutil.move(str(pt_file), str(target_pt))
        else:
            pt_file.unlink()
        meta_path = p_dir / "meta.json"
        if not meta_path.exists():
            meta_path.write_text(
                json.dumps(
                    {
                        "name": stem,
                        "created_at": datetime.fromtimestamp(target_pt.stat().st_mtime).isoformat(timespec="seconds"),
                        "trained_at": datetime.fromtimestamp(target_pt.stat().st_mtime).isoformat(timespec="seconds"),
                        "trained_samples": [],
                        "legacy": True,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )


def _profile_dir(name: str) -> Path:
    stem = sanitize_name(name, "")
    if not stem:
        raise HTTPException(status_code=400, detail="Invalid profile name.")
    resolved = (PROFILES_DIR / stem).resolve()
    if resolved.parent != PROFILES_DIR.resolve():
        raise HTTPException(status_code=400, detail="Invalid profile name.")
    return resolved


def _read_profile_meta(p_dir: Path) -> dict:
    meta_path = p_dir / "meta.json"
    if meta_path.exists():
        try:
            return json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"name": p_dir.name, "created_at": datetime.now().isoformat(timespec="seconds"), "trained_samples": []}


def _write_profile_meta(p_dir: Path, meta: dict) -> None:
    (p_dir / "meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")


def _list_profile_samples(samples_dir: Path) -> list[Path]:
    return sorted(
        p for p in samples_dir.iterdir()
        if p.is_file() and p.suffix.lower() in SUPPORTED_AUDIO_EXTS
    )


def _profile_info(p_dir: Path) -> dict:
    meta = _read_profile_meta(p_dir)
    samples_dir = p_dir / "samples"
    samples_dir.mkdir(parents=True, exist_ok=True)
    current_samples = []
    current_sigs = []
    for sample_file in _list_profile_samples(samples_dir):
        sig = {"name": sample_file.name, "sha256": _file_sha256(sample_file)}
        current_sigs.append(sig)
        current_samples.append(
            {
                "name": sample_file.name,
                "size_kb": round(sample_file.stat().st_size / 1024, 1),
                "url": f"/media/profiles/{p_dir.name}/samples/{sample_file.name}",
            }
        )

    return {
        "name": p_dir.name,
        "ready": len(current_samples) > 0,
        "sample_count": len(current_samples),
        "samples": current_samples,
        "created_at": meta.get("created_at", ""),
    }


@app.get("/api/profiles")
def list_profiles() -> list[dict]:
    _migrate_legacy_profiles()
    dirs = [d for d in PROFILES_DIR.iterdir() if d.is_dir()]
    dirs.sort(key=lambda d: d.stat().st_mtime, reverse=True)
    return [_profile_info(d) for d in dirs]


@app.post("/api/profiles/create")
def create_profile(req: CreateProfileRequest) -> dict:
    _migrate_legacy_profiles()
    p_dir = _profile_dir(req.profile_name)
    if p_dir.exists():
        raise HTTPException(status_code=400, detail=f"Profile '{p_dir.name}' already exists.")
    samples_dir = p_dir / "samples"
    samples_dir.mkdir(parents=True, exist_ok=True)
    meta = {
        "name": p_dir.name,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "trained_at": "",
        "trained_samples": [],
    }
    _write_profile_meta(p_dir, meta)
    for fname in req.cleaned_filenames:
        src = _safe_path(CLEANED_DIR, fname)
        if src.exists():
            shutil.copy2(src, samples_dir / src.name)
    for fname in req.raw_filenames:
        src = _safe_path(RAW_DIR, fname)
        if src.exists():
            shutil.copy2(src, samples_dir / src.name)
    return _profile_info(p_dir)


def _copy_sample_unique(src: Path, samples_dir: Path) -> str:
    dest = samples_dir / src.name
    if dest.exists():
        idx = 2
        while (samples_dir / f"{src.stem}_{idx}{src.suffix}").exists():
            idx += 1
        dest = samples_dir / f"{src.stem}_{idx}{src.suffix}"
    shutil.copy2(src, dest)
    return dest.name


@app.post("/api/profiles/{name}/samples")
def add_profile_samples(name: str, req: AddProfileSamplesRequest) -> dict:
    p_dir = _profile_dir(name)
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Profile not found.")
    samples_dir = p_dir / "samples"
    samples_dir.mkdir(parents=True, exist_ok=True)
    added = []
    for fname in req.cleaned_filenames:
        src = _safe_path(CLEANED_DIR, fname)
        if not src.exists():
            raise HTTPException(status_code=404, detail=f"Cleaned WAV not found: {fname}")
        added.append(_copy_sample_unique(src, samples_dir))
    for fname in req.raw_filenames:
        src = _safe_path(RAW_DIR, fname)
        if not src.exists():
            raise HTTPException(status_code=404, detail=f"Raw audio not found: {fname}")
        added.append(_copy_sample_unique(src, samples_dir))
    return {"added": added, "profile": _profile_info(p_dir)}


@app.delete("/api/profiles/{name}/samples/{sample_name}")
def delete_profile_sample(name: str, sample_name: str) -> dict:
    p_dir = _profile_dir(name)
    samples_dir = p_dir / "samples"
    target = _safe_path(samples_dir, sample_name)
    if target.exists():
        target.unlink()
    return {"deleted": sample_name, "profile": _profile_info(p_dir)}


@app.post("/api/profiles/{name}/rename")
def rename_profile(name: str, req: RenameProfileRequest) -> dict:
    old_dir = _profile_dir(name)
    if not old_dir.exists():
        raise HTTPException(status_code=404, detail="Profile not found.")
    new_dir = _profile_dir(req.new_name)
    if new_dir == old_dir:
        return _profile_info(old_dir)
    if new_dir.exists():
        raise HTTPException(status_code=400, detail=f"Profile '{new_dir.name}' already exists.")
    old_dir.rename(new_dir)
    meta = _read_profile_meta(new_dir)
    meta["name"] = new_dir.name
    _write_profile_meta(new_dir, meta)
    return _profile_info(new_dir)


@app.delete("/api/profiles/{name}")
def delete_profile(name: str) -> dict:
    p_dir = _profile_dir(name)
    if p_dir.exists():
        shutil.rmtree(p_dir)
    return {"deleted": p_dir.name}


@app.post("/api/tts/generate")
def generate_tts(req: SynthesizeRequest) -> dict:
    _migrate_legacy_profiles()
    try:
        if req.engine == "qwen3-voicedesign":
            res = engine.synthesize_qwen3_voicedesign(
                text=req.text,
                instruct=req.voice_instruct,
                output_dir=OUTPUTS_DIR,
                language=req.language,
                output_name=req.output_name,
                speed=req.speed,
                temperature=req.temperature,
                repetition_penalty=req.repetition_penalty,
                pause_between_sentences=req.pause_between_sentences,
                pitch_semitones=req.pitch_semitones,
                output_format=req.output_format,
            )
        else:
            p_dir = _profile_dir(req.profile_name)
            profile_path = p_dir / "profile.pt"
            if req.engine == "f5-tts":
                sample_paths = _list_profile_samples(p_dir / "samples")
                res = engine.synthesize_f5(
                    text=req.text,
                    sample_paths=sample_paths,
                    output_dir=OUTPUTS_DIR,
                    ref_text=req.ref_text,
                    output_name=req.output_name,
                    speed=req.speed,
                    nfe_step=req.nfe_step,
                    cfg_strength=req.cfg_strength,
                    pitch_semitones=req.pitch_semitones,
                    output_format=req.output_format,
                )
            elif req.engine in ("qwen3-tts", "qwen3-tts-1.7b"):
                sample_paths = _list_profile_samples(p_dir / "samples")
                res = engine.synthesize_qwen3(
                    text=req.text,
                    sample_paths=sample_paths,
                    output_dir=OUTPUTS_DIR,
                    ref_text=req.ref_text,
                    language=req.language,
                    output_name=req.output_name,
                    speed=req.speed,
                    temperature=req.temperature,
                    repetition_penalty=req.repetition_penalty,
                    pause_between_sentences=req.pause_between_sentences,
                    pitch_semitones=req.pitch_semitones,
                    output_format=req.output_format,
                    model_size="1.7b" if req.engine == "qwen3-tts-1.7b" else "0.6b",
                )
            else:
                raise HTTPException(
                    status_code=400,
                    detail=f"Unsupported engine '{req.engine}'. Choose f5-tts, qwen3-tts, qwen3-tts-1.7b, or qwen3-voicedesign.",
                )
    except GenerationCancelledError as exc:
        raise HTTPException(status_code=499, detail=str(exc)) from exc
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        **res,
        "urls": {f: f"/media/outputs/{f}" for f in res["files"]},
    }


@app.post("/api/tts/cancel")
def cancel_tts() -> dict:
    engine.request_cancel()
    return {"status": "stopping"}


@app.post("/api/tts/batch")
def generate_tts_batch(req: BatchSynthesizeRequest) -> dict:
    lines = [line.strip() for line in req.lines if line.strip()]
    if not lines:
        raise HTTPException(status_code=400, detail="Provide at least one non-empty line.")
    _migrate_legacy_profiles()
    p_dir = _profile_dir(req.profile_name)
    sample_paths = _list_profile_samples(p_dir / "samples")
    if not sample_paths:
        raise HTTPException(
            status_code=400,
            detail=f"Profile '{req.profile_name}' has no voice samples yet. Add samples first.",
        )
    prefix = sanitize_name(req.prefix, "batch")

    engine.clear_cancel()
    results = []
    for idx, line in enumerate(lines, start=1):
        if engine.is_cancelled():
            break
        try:
            if req.engine in ("qwen3-tts", "qwen3-tts-1.7b"):
                res = engine.synthesize_qwen3(
                    text=line,
                    sample_paths=sample_paths,
                    output_dir=OUTPUTS_DIR,
                    language=req.language,
                    output_name=f"{prefix}_{idx:02d}",
                    speed=req.speed,
                    temperature=req.temperature,
                    repetition_penalty=req.repetition_penalty,
                    output_format=req.output_format,
                    model_size="1.7b" if req.engine == "qwen3-tts-1.7b" else "0.6b",
                )
            else:
                res = engine.synthesize_f5(
                    text=line,
                    sample_paths=sample_paths,
                    output_dir=OUTPUTS_DIR,
                    output_name=f"{prefix}_{idx:02d}",
                    speed=req.speed,
                    output_format=req.output_format,
                )
            results.append({**res, "text": line, "urls": {f: f"/media/outputs/{f}" for f in res["files"]}})
        except GenerationCancelledError:
            break
    return {"count": len(results), "items": results, "cancelled": engine.is_cancelled()}


@app.get("/api/outputs")
def list_outputs() -> list[dict]:
    items = _list_files(OUTPUTS_DIR, {".wav", ".mp3"})
    for item in items:
        item["url"] = f"/media/outputs/{item['name']}"
    return items


@app.post("/api/outputs/zip")
def download_outputs_zip(filenames: list[str]) -> StreamingResponse:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in filenames:
            p = _safe_path(OUTPUTS_DIR, name)
            if p.exists():
                zf.write(p, arcname=p.name)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": "attachment; filename=voice_notes_batch.zip"},
    )


@app.delete("/api/outputs/{filename}")
def delete_output(filename: str) -> dict:
    path = _safe_path(OUTPUTS_DIR, filename)
    if path.exists():
        path.unlink()
    return {"deleted": filename}


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "7860"))
    uvicorn.run("app:app", host="127.0.0.1", port=port, reload=False)
