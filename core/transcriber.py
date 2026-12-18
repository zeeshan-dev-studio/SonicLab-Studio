"""Local Whisper ASR transcription with word-level timestamps."""

from __future__ import annotations

import gc
import hashlib
import json
import re
import threading
import time
from pathlib import Path
from typing import Any

from core.audio_engine import load_audio

DEFAULT_ASR_MODEL = "openai/whisper-large-v3-turbo"

_ASR_LOCK = threading.Lock()
_ASR_PIPE: Any = None
_ASR_MODEL_ID: str | None = None


def _pick_asr_device_and_dtype() -> tuple[str, Any]:
    import torch

    if hasattr(torch, "xpu") and torch.xpu.is_available():
        return "xpu:0", torch.float16
    if torch.cuda.is_available():
        return "cuda:0", torch.float16
    return "cpu", torch.float32


def is_transcriber_loaded() -> bool:
    return _ASR_PIPE is not None


def unload_transcriber() -> None:
    """Release cached Whisper ASR pipeline from memory."""
    global _ASR_PIPE, _ASR_MODEL_ID
    with _ASR_LOCK:
        _ASR_PIPE = None
        _ASR_MODEL_ID = None
        gc.collect()
        try:
            import torch

            if hasattr(torch, "xpu") and torch.xpu.is_available():
                torch.xpu.empty_cache()
            elif torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass


def _get_asr_pipeline(model_id: str = DEFAULT_ASR_MODEL, force_cpu: bool = False) -> Any:
    global _ASR_PIPE, _ASR_MODEL_ID
    with _ASR_LOCK:
        if _ASR_PIPE is not None and _ASR_MODEL_ID == model_id and not force_cpu:
            return _ASR_PIPE

        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, pipeline

        if force_cpu:
            device, torch_dtype = "cpu", torch.float32
        else:
            device, torch_dtype = _pick_asr_device_and_dtype()

        model = AutoModelForSpeechSeq2Seq.from_pretrained(
            model_id,
            torch_dtype=torch_dtype,
            low_cpu_mem_usage=True,
        )
        model.to(device)
        processor = AutoProcessor.from_pretrained(model_id)

        _ASR_PIPE = pipeline(
            "automatic-speech-recognition",
            model=model,
            tokenizer=processor.tokenizer,
            feature_extractor=processor.feature_extractor,
            torch_dtype=torch_dtype,
            device=device,
            chunk_length_s=30,
            batch_size=1,
        )
        _ASR_MODEL_ID = model_id
        return _ASR_PIPE


def _is_oom_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "out_of_device_memory" in msg or "out of memory" in msg or "out of device memory" in msg


def _run_asr(asr: Any, audio_16k: Any) -> dict[str, Any]:
    try:
        return asr({"raw": audio_16k, "sampling_rate": 16000}, return_timestamps="word")
    except Exception as exc:
        if _is_oom_error(exc):
            raise
        return asr({"raw": audio_16k, "sampling_rate": 16000}, return_timestamps=True)


def _estimate_words_in_span(text: str, start: float, end: float) -> list[dict[str, Any]]:
    tokens = [t for t in re.split(r"\s+", text.strip()) if t]
    if not tokens:
        return []
    span = max(0.05, end - start)
    weights = [max(1, len(re.sub(r"[^\w]", "", t))) + (2 if re.search(r"[.!?,;:]$", t) else 0) for t in tokens]
    total_w = sum(weights) or len(tokens)
    cursor = start
    out: list[dict[str, Any]] = []
    for tok, w in zip(tokens, weights):
        dur = span * (w / total_w)
        out.append({"word": tok, "start": round(cursor, 3), "end": round(cursor + dur, 3)})
        cursor += dur
    return out


def _cache_key_path(audio_path: Path, cache_dir: Path, model_id: str) -> Path:
    st = audio_path.stat()
    raw = f"{audio_path.resolve()}|{st.st_size}|{int(st.st_mtime)}|{model_id}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]
    return cache_dir / f"{digest}.json"


def save_cached_transcript(
    audio_path: Path,
    transcript: dict[str, Any],
    cache_dir: Path | None,
    model_id: str = DEFAULT_ASR_MODEL,
) -> None:
    """Persist a transcript JSON into cache_dir for instant future lookup."""
    if cache_dir is None or not audio_path.exists():
        return
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        cpath = _cache_key_path(audio_path, cache_dir, model_id)
        cpath.write_text(json.dumps(transcript, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def slice_transcript_for_spans(
    main_transcript: dict[str, Any],
    source_spans: list[dict[str, float]],
    duration_sec: float,
) -> dict[str, Any]:
    """Map word timestamps from the full audio transcript onto a separated speaker clip."""
    words_in = main_transcript.get("words") or []
    mapped_words: list[dict[str, Any]] = []
    for w in words_in:
        w_start = float(w.get("start", 0.0))
        w_end = float(w.get("end", w_start))
        mid = 0.5 * (w_start + w_end)
        for sp in source_spans:
            if (sp["orig_start"] - 0.08) <= mid <= (sp["orig_end"] + 0.08):
                offset = max(0.0, w_start - sp["orig_start"])
                new_start = min(sp["dst_end"], sp["dst_start"] + offset)
                new_end = min(sp["dst_end"], new_start + max(0.08, w_end - w_start))
                mapped_words.append({
                    "word": w["word"],
                    "start": round(new_start, 3),
                    "end": round(new_end, 3),
                })
                break

    full_text = " ".join(w["word"] for w in mapped_words).strip()
    segments = [{"text": full_text, "start": 0.0, "end": round(duration_sec, 3)}] if full_text else []
    return {
        "text": full_text,
        "segments": segments,
        "words": mapped_words,
        "duration_sec": round(duration_sec, 2),
        "model": main_transcript.get("model", DEFAULT_ASR_MODEL),
        "elapsed_sec": 0.0,
        "cached": True,
    }


def get_cached_transcript(
    audio_path: Path,
    cache_dir: Path | None,
    model_id: str = DEFAULT_ASR_MODEL,
) -> dict[str, Any] | None:
    """Return cached transcript JSON if present and up to date, else None."""
    if cache_dir is None or not audio_path.exists():
        return None
    cpath = _cache_key_path(audio_path, cache_dir, model_id)
    if not cpath.exists():
        return None
    try:
        cached = json.loads(cpath.read_text(encoding="utf-8"))
        cached["cached"] = True
        return cached
    except Exception:
        return None


def transcribe_audio(
    audio_path: Path,
    cache_dir: Path | None = None,
    model_id: str = DEFAULT_ASR_MODEL,
) -> dict[str, Any]:
    """Transcribe audio with Whisper and return text, segments, and word timestamps."""
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    cached = get_cached_transcript(audio_path, cache_dir, model_id)
    if cached is not None:
        return cached

    t0 = time.perf_counter()
    audio_16k, sr = load_audio(audio_path, target_sr=16000)
    duration_sec = round(len(audio_16k) / float(sr), 2)

    asr = _get_asr_pipeline(model_id)
    try:
        raw_out = _run_asr(asr, audio_16k)
    except Exception as exc:
        if not _is_oom_error(exc):
            raise
        unload_transcriber()
        asr = _get_asr_pipeline(model_id, force_cpu=True)
        raw_out = _run_asr(asr, audio_16k)

    full_text = str(raw_out.get("text", "")).strip()
    chunks = raw_out.get("chunks") or []

    words: list[dict[str, Any]] = []
    segments: list[dict[str, Any]] = []

    if chunks:
        # Whisper "word" chunks have single words; segment chunks have phrases
        is_word_level = all(len(str(c.get("text", "")).strip().split()) <= 2 for c in chunks)
        if is_word_level:
            cur_seg_words: list[str] = []
            seg_start: float | None = None
            seg_end: float = 0.0
            for ch in chunks:
                tok = str(ch.get("text", "")).strip()
                if not tok:
                    continue
                ts = ch.get("timestamp") or (0.0, 0.0)
                st = float(ts[0]) if ts[0] is not None else seg_end
                en = float(ts[1]) if ts[1] is not None else min(duration_sec, st + 0.35)
                if en < st:
                    en = st + 0.1
                words.append({"word": tok, "start": round(st, 3), "end": round(en, 3)})
                if seg_start is None:
                    seg_start = st
                cur_seg_words.append(tok)
                seg_end = en
                if re.search(r"[.!?]$", tok) or len(cur_seg_words) >= 14:
                    segments.append({
                        "text": " ".join(cur_seg_words),
                        "start": round(seg_start, 3),
                        "end": round(seg_end, 3),
                    })
                    cur_seg_words = []
                    seg_start = None
            if cur_seg_words and seg_start is not None:
                segments.append({
                    "text": " ".join(cur_seg_words),
                    "start": round(seg_start, 3),
                    "end": round(seg_end, 3),
                })
        else:
            last_end = 0.0
            for ch in chunks:
                txt = str(ch.get("text", "")).strip()
                if not txt:
                    continue
                ts = ch.get("timestamp") or (last_end, duration_sec)
                st = float(ts[0]) if ts[0] is not None else last_end
                en = float(ts[1]) if ts[1] is not None else duration_sec
                if en <= st:
                    en = min(duration_sec, st + 0.5)
                segments.append({"text": txt, "start": round(st, 3), "end": round(en, 3)})
                words.extend(_estimate_words_in_span(txt, st, en))
                last_end = en

    if not words and full_text:
        words = _estimate_words_in_span(full_text, 0.0, max(0.5, duration_sec))
        segments = [{"text": full_text, "start": 0.0, "end": round(duration_sec, 3)}]

    result = {
        "text": full_text,
        "segments": segments,
        "words": words,
        "duration_sec": duration_sec,
        "model": model_id,
        "elapsed_sec": round(time.perf_counter() - t0, 2),
        "cached": False,
    }

    if cache_dir is not None:
        try:
            cpath = _cache_key_path(audio_path, cache_dir, model_id)
            cpath.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
        except Exception:
            pass

    return result
