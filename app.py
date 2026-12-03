"""Local Voice Cloning Studio — FastAPI application server."""

from __future__ import annotations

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
    AudioEditOptions,
    audio_stats,
    compute_waveform_peaks,
    edit_audio,
    load_audio,
    save_wav,
)
from core.voice_engine import (
    GenerationCancelledError,
    SUPPORTED_LANGUAGES,
    VoiceCloneEngine,
    is_f5_cached,
    is_qwen3_cached,
    is_xtts_cached,
    sanitize_name,
)

BASE_DIR = Path(__file__).resolve().parent
RAW_DIR = BASE_DIR / "audio_raw"
CLEANED_DIR = BASE_DIR / "audio_cleaned"
PROFILES_DIR = BASE_DIR / "voice_profiles"
OUTPUTS_DIR = BASE_DIR / "outputs"
STATIC_DIR = BASE_DIR / "static"

for d in (RAW_DIR, CLEANED_DIR, PROFILES_DIR, OUTPUTS_DIR, STATIC_DIR):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Voice Cloning Studio", version="1.0.0")
engine = VoiceCloneEngine()

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/media/raw", StaticFiles(directory=str(RAW_DIR)), name="raw_media")
app.mount("/media/cleaned", StaticFiles(directory=str(CLEANED_DIR)), name="cleaned_media")
app.mount("/media/profiles", StaticFiles(directory=str(PROFILES_DIR)), name="profiles_media")
app.mount("/media/outputs", StaticFiles(directory=str(OUTPUTS_DIR)), name="outputs_media")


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


class CreateProfileRequest(BaseModel):
    profile_name: str
    cleaned_filenames: list[str] = []
    raw_filenames: list[str] = []


class AddProfileSamplesRequest(BaseModel):
    cleaned_filenames: list[str] = []
    raw_filenames: list[str] = []


class RenameProfileRequest(BaseModel):
    new_name: str


class TrainProfileRequest(BaseModel):
    force: bool = False
    sample_names: list[str] | None = None


class SynthesizeRequest(BaseModel):
    text: str
    profile_name: str
    engine: str = "xtts-v2"
    ref_text: str = ""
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
    prefix: str = "batch_note"
    language: str = "en"
    speed: float = Field(1.0, ge=0.6, le=1.5)
    temperature: float = Field(0.7, ge=0.1, le=1.0)
    repetition_penalty: float = Field(5.0, ge=1.0, le=10.0)
    output_format: str = "mp3"


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/api/status")
def get_status() -> dict:
    return {
        "device": engine.device,
        "model_loaded": engine.is_loaded,
        "f5_loaded": engine.is_f5_loaded,
        "qwen3_loaded": engine.is_qwen3_loaded,
        "xtts_cached": is_xtts_cached(),
        "f5_cached": is_f5_cached(),
        "qwen3_cached": is_qwen3_cached(),
        "stage": engine.stage,
        "languages": SUPPORTED_LANGUAGES,
        "counts": {
            "raw": len(_list_files(RAW_DIR, SUPPORTED_AUDIO_EXTS)),
            "cleaned": len(_list_files(CLEANED_DIR, {".wav"})),
            "profiles": len([d for d in PROFILES_DIR.iterdir() if d.is_dir()]),
            "outputs": len(_list_files(OUTPUTS_DIR, {".wav", ".mp3"})),
        },
    }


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


@app.get("/api/audio/inspect/{filename}")
def inspect_raw_audio(filename: str) -> dict:
    path = _safe_path(RAW_DIR, filename)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Raw audio file not found.")
    audio, sr = load_audio(path, target_sr=22050)
    return {
        "filename": path.name,
        "url": f"/media/raw/{path.name}",
        "stats": audio_stats(audio, sr),
        "peaks": compute_waveform_peaks(audio),
    }


@app.delete("/api/audio/raw/{filename}")
def delete_raw_audio(filename: str) -> dict:
    path = _safe_path(RAW_DIR, filename)
    if path.exists():
        path.unlink()
    return {"deleted": filename}


@app.get("/api/audio/cleaned")
def list_cleaned_audio() -> list[dict]:
    return _list_files(CLEANED_DIR, {".wav"})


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

    pt_exists = (p_dir / "profile.pt").exists()
    trained_sigs = meta.get("trained_samples", [])
    up_to_date = pt_exists and (
        (bool(current_sigs) and current_sigs == trained_sigs)
        or (not current_sigs and bool(meta.get("legacy")))
    )
    return {
        "name": p_dir.name,
        "trained": pt_exists,
        "up_to_date": up_to_date,
        "sample_count": len(current_samples),
        "samples": current_samples,
        "created_at": meta.get("created_at", ""),
        "trained_at": meta.get("trained_at", ""),
        "legacy": bool(meta.get("legacy")) and not current_sigs,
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


@app.post("/api/profiles/{name}/train")
def train_profile(name: str, req: TrainProfileRequest) -> dict:
    p_dir = _profile_dir(name)
    if not p_dir.exists():
        raise HTTPException(status_code=404, detail="Profile not found.")
    info = _profile_info(p_dir)
    all_samples = _list_profile_samples(p_dir / "samples")
    if req.sample_names is not None:
        selected_set = set(req.sample_names)
        sample_paths = [p for p in all_samples if p.name in selected_set]
    else:
        sample_paths = all_samples

    if not sample_paths:
        raise HTTPException(status_code=400, detail="Select at least one voice sample before training.")

    selected_sigs = [{"name": p.name, "sha256": _file_sha256(p)} for p in sample_paths]
    meta = _read_profile_meta(p_dir)
    if (p_dir / "profile.pt").exists() and selected_sigs == meta.get("trained_samples", []) and not req.force:
        return {"skipped": True, "reason": "Already trained with all selected samples.", "profile": info}

    res = engine.learn_voice_profile(sample_paths, p_dir / "profile.pt")
    meta["trained_at"] = res["created_at"]
    meta["trained_samples"] = selected_sigs
    meta.pop("legacy", None)
    _write_profile_meta(p_dir, meta)
    return {"skipped": False, "elapsed_sec": res["elapsed_sec"], "profile": _profile_info(p_dir)}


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
    p_dir = _profile_dir(req.profile_name)
    profile_path = p_dir / "profile.pt"
    try:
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
        elif req.engine == "qwen3-tts":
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
            )
        else:
            res = engine.synthesize(
                text=req.text,
                profile_path=profile_path,
                output_dir=OUTPUTS_DIR,
                output_name=req.output_name,
                language=req.language,
                speed=req.speed,
                temperature=req.temperature,
                repetition_penalty=req.repetition_penalty,
                pause_between_sentences=req.pause_between_sentences,
                pitch_semitones=req.pitch_semitones,
                output_format=req.output_format,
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
    profile_path = _profile_dir(req.profile_name) / "profile.pt"
    if not profile_path.exists():
        raise HTTPException(
            status_code=400,
            detail=f"Profile '{req.profile_name}' is not XTTS-trained yet. Train it in Tab 1 first.",
        )
    prefix = sanitize_name(req.prefix, "batch")

    engine.clear_cancel()
    results = []
    for idx, line in enumerate(lines, start=1):
        if engine.is_cancelled():
            break
        try:
            res = engine.synthesize(
                text=line,
                profile_path=profile_path,
                output_dir=OUTPUTS_DIR,
                output_name=f"{prefix}_{idx:02d}",
                language=req.language,
                speed=req.speed,
                temperature=req.temperature,
                repetition_penalty=req.repetition_penalty,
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
