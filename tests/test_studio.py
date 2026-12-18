"""Comprehensive test suite for SonicLab Studio."""

from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import torch
from fastapi.testclient import TestClient

import app as studio_app
from core.audio_engine import AudioEditOptions, audio_stats, compute_waveform_peaks, convert_to_engine_wav, edit_audio, save_wav
from core.voice_engine import build_output_stem


class TestAudioEngine(unittest.TestCase):
    def test_edit_audio_pipeline_and_stats(self):
        sr = 22050
        t = np.linspace(0, 2.0, sr * 2, endpoint=False, dtype=np.float32)
        # 0.5s silence + 1.0s tone + 0.5s silence
        tone = 0.25 * np.sin(2 * np.pi * 220 * t[:sr])
        raw = np.concatenate([np.zeros(sr // 2, dtype=np.float32), tone, np.zeros(sr // 2, dtype=np.float32)])

        opts = AudioEditOptions(
            start_sec=0.0,
            end_sec=2.0,
            apply_highpass=True,
            highpass_hz=80,
            apply_lowpass=True,
            lowpass_hz=8000,
            apply_denoise=True,
            denoise_strength=0.5,
            remove_silence=True,
            silence_top_db=28,
            speed_factor=1.1,
            pitch_semitones=1.0,
            target_peak_dbfs=-1.0,
        )
        cleaned, out_sr = edit_audio(raw, sr, opts)
        self.assertEqual(out_sr, 22050)
        self.assertGreater(len(cleaned), 0)
        stats = audio_stats(cleaned, out_sr)
        self.assertAlmostEqual(stats["peak_dbfs"], -1.0, delta=0.2)
        peaks = compute_waveform_peaks(cleaned, num_bars=60)
        self.assertEqual(len(peaks), 60)

    def test_edit_audio_invalid_range(self):
        audio = np.zeros(22050, dtype=np.float32)
        with self.assertRaises(ValueError):
            edit_audio(audio, 22050, AudioEditOptions(start_sec=1.0, end_sec=0.5))

    def test_convert_to_engine_wav(self):
        sr = 44100
        t = np.linspace(0, 0.5, sr // 2, endpoint=False, dtype=np.float32)
        wav = (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src.wav"
            dst = Path(tmp) / "out_24k.wav"
            save_wav(src, wav, sr)
            convert_to_engine_wav(src, dst, target_sr=24000)
            self.assertTrue(dst.exists())

    def test_build_output_stem_includes_profile_engine_and_settings(self):
        stem = build_output_stem("", "Zeeshan_s_voice", "f5", "nfe24_spd1-00_cfg2-0_p0-0")
        self.assertRegex(stem, r"^Zeeshan_s_voice_\d{2}_[A-Za-z]{3}_\d{2}_\d{2}_\d{2}_(AM|PM)$")
        custom = build_output_stem("My Intro", "Zeeshan", "xtts", "en_spd1-00_tmp0-70")
        self.assertEqual(custom, "My_Intro")


class TestStudioAPI(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="vc_studio_test_"))
        self.raw_dir = self.tmp / "audio_raw"
        self.cleaned_dir = self.tmp / "audio_cleaned"
        self.profiles_dir = self.tmp / "voice_profiles"
        self.outputs_dir = self.tmp / "outputs"
        self.video_crops_dir = self.tmp / "video_crops"
        for d in (self.raw_dir, self.cleaned_dir, self.profiles_dir, self.outputs_dir, self.video_crops_dir):
            d.mkdir(parents=True, exist_ok=True)

        # Create a 1.5s sample WAV in raw_dir
        sr = 22050
        t = np.linspace(0, 1.5, int(sr * 1.5), endpoint=False, dtype=np.float32)
        wav = (0.3 * np.sin(2 * np.pi * 240 * t)).astype(np.float32)
        save_wav(self.raw_dir / "sample_voice.wav", wav, sr)

        self.patches = [
            patch.object(studio_app, "RAW_DIR", self.raw_dir),
            patch.object(studio_app, "CLEANED_DIR", self.cleaned_dir),
            patch.object(studio_app, "PROFILES_DIR", self.profiles_dir),
            patch.object(studio_app, "OUTPUTS_DIR", self.outputs_dir),
            patch.object(studio_app, "VIDEO_CROPS_DIR", self.video_crops_dir),
            patch.object(studio_app.model_manager, "_custom_path", self.tmp / "custom_models.json"),
        ]
        for p in self.patches:
            p.start()

        self.client = TestClient(studio_app.app)

    def tearDown(self):
        for p in self.patches:
            p.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_static_and_status(self):
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertIn("SonicLab Studio", r.text)

        res = self.client.get("/api/status")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("device", data)
        self.assertEqual(len(data["languages"]), 17)
        self.assertEqual(data["counts"]["raw"], 1)

    def test_upload_inspect_edit_and_delete_audio(self):
        # Create a profile first so upload & edit can associate with it
        self.client.post("/api/profiles/create", json={"profile_name": "Zeeshan"})

        # Upload a WAV tagged with profile_name
        wav_bytes = (self.raw_dir / "sample_voice.wav").read_bytes()
        up = self.client.post(
            "/api/audio/upload",
            data={"profile_name": "Zeeshan"},
            files={"file": ("uploaded_clip.wav", wav_bytes, "audio/wav")},
        )
        self.assertEqual(up.status_code, 200)
        self.assertEqual(up.json()["filename"], "Zeeshan__uploaded_clip.wav")

        # Inspect
        insp = self.client.get("/api/audio/inspect/Zeeshan__uploaded_clip.wav")
        self.assertEqual(insp.status_code, 200)
        self.assertGreater(insp.json()["stats"]["duration_sec"], 1.0)
        self.assertGreater(len(insp.json()["peaks"]), 10)

        # Edit and auto-save into profile's samples/
        ed = self.client.post(
            "/api/audio/edit",
            json={
                "filename": "Zeeshan__uploaded_clip.wav",
                "profile_name": "Zeeshan",
                "output_name": "cleaned_one",
                "apply_denoise": True,
                "denoise_strength": 0.5,
                "remove_silence": False,
            },
        )
        self.assertEqual(ed.status_code, 200)
        self.assertEqual(ed.json()["filename"], "cleaned_one.wav")
        self.assertTrue((self.cleaned_dir / "cleaned_one.wav").exists())
        self.assertTrue((self.profiles_dir / "Zeeshan" / "samples" / "cleaned_one.wav").exists())

    def test_extract_audio_from_video(self):
        import subprocess
        from core.audio_engine import FFMPEG_EXE

        self.client.post("/api/profiles/create", json={"profile_name": "Zeeshan"})
        video_path = self.tmp / "clip.mp4"
        subprocess.run(
            [
                FFMPEG_EXE, "-y",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2",
                "-c:a", "aac", "-b:a", "128k",
                str(video_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        res = self.client.post(
            "/api/video/extract",
            data={
                "profile_name": "Zeeshan",
                "output_format": "wav",
                "start_sec": "0",
                "end_sec": "1.0",
                "add_to_profile": "true",
            },
            files={"file": ("clip.mp4", video_path.read_bytes(), "video/mp4")},
        )
        self.assertEqual(res.status_code, 200)
        payload = res.json()
        self.assertTrue(payload["filename"].startswith("Zeeshan__"))
        self.assertTrue(payload["filename"].endswith(".wav"))
        self.assertTrue(payload["added_to_profile"])
        self.assertGreater(payload["duration_sec"], 0.5)
        self.assertTrue((self.raw_dir / payload["filename"]).exists())
        self.assertTrue((self.profiles_dir / "Zeeshan" / "samples" / payload["filename"]).exists())

        # Delete raw
        dl = self.client.delete("/api/audio/raw/Zeeshan__uploaded_clip.wav")
        self.assertEqual(dl.status_code, 200)
        self.assertFalse((self.raw_dir / "Zeeshan__uploaded_clip.wav").exists())

    def test_multi_sample_profile_lifecycle_and_smart_train(self):
        # Prepare two cleaned WAVs
        shutil.copy2(self.raw_dir / "sample_voice.wav", self.cleaned_dir / "take1.wav")
        shutil.copy2(self.raw_dir / "sample_voice.wav", self.cleaned_dir / "take2.wav")

        # Create profile with take1
        cr = self.client.post(
            "/api/profiles/create",
            json={"profile_name": "Zeeshan", "cleaned_filenames": ["take1.wav"]},
        )
        self.assertEqual(cr.status_code, 200, cr.text)
        self.assertEqual(cr.json()["name"], "Zeeshan")
        self.assertEqual(cr.json()["sample_count"], 1)
        self.assertTrue(cr.json()["ready"])

        # Add take2
        add = self.client.post(
            "/api/profiles/Zeeshan/samples",
            json={"cleaned_filenames": ["take2.wav"]},
        )
        self.assertEqual(add.status_code, 200)
        self.assertEqual(add.json()["profile"]["sample_count"], 2)

        # Delete a sample
        ds = self.client.delete("/api/profiles/Zeeshan/samples/take2.wav")
        self.assertEqual(ds.status_code, 200)
        self.assertEqual(ds.json()["profile"]["sample_count"], 1)
        self.assertTrue(ds.json()["profile"]["ready"])

        # Rename profile
        ren = self.client.post("/api/profiles/Zeeshan/rename", json={"new_name": "Zeeshan_Pro"})
        self.assertEqual(ren.status_code, 200)
        self.assertEqual(ren.json()["name"], "Zeeshan_Pro")
        self.assertFalse((self.profiles_dir / "Zeeshan").exists())
        self.assertTrue((self.profiles_dir / "Zeeshan_Pro").exists())

        # Delete profile
        dp = self.client.delete("/api/profiles/Zeeshan_Pro")
        self.assertEqual(dp.status_code, 200)
        self.assertFalse((self.profiles_dir / "Zeeshan_Pro").exists())

    def test_tts_generate_batch_zip_and_delete(self):
        # Create a profile with a sample WAV
        self.client.post("/api/profiles/create", json={"profile_name": "DemoVoice"})
        samples_dir = self.profiles_dir / "DemoVoice" / "samples"
        shutil.copy2(self.raw_dir / "sample_voice.wav", samples_dir / "ref.wav")

        def fake_synth(**kwargs):
            stem = kwargs["output_name"] or "generated_clip"
            out_dir = kwargs["output_dir"]
            (out_dir / f"{stem}.mp3").write_bytes(b"FAKE_MP3")
            (out_dir / f"{stem}.wav").write_bytes(b"FAKE_WAV")
            return {
                "stem": stem,
                "files": [f"{stem}.mp3", f"{stem}.wav"],
                "primary_file": f"{stem}.mp3",
                "duration_sec": 2.5,
                "chunks": 1,
                "elapsed_sec": 0.3,
            }

        with patch.object(studio_app.engine, "synthesize_f5", side_effect=fake_synth) as mock_f5, patch.object(
            studio_app.engine, "synthesize_qwen3", side_effect=fake_synth
        ) as mock_qwen3, patch.object(
            studio_app.engine, "synthesize_qwen3_voicedesign", side_effect=fake_synth
        ) as mock_vd:
            gen_f5 = self.client.post(
                "/api/tts/generate",
                json={
                    "text": "Hello F5",
                    "profile_name": "DemoVoice",
                    "engine": "f5-tts",
                    "ref_text": "Sample text",
                    "output_name": "hello_take",
                },
            )
            self.assertEqual(gen_f5.status_code, 200)
            self.assertEqual(gen_f5.json()["primary_file"], "hello_take.mp3")
            self.assertEqual(mock_f5.call_count, 1)

            gen_qwen3 = self.client.post(
                "/api/tts/generate",
                json={"text": "Hello Qwen3", "profile_name": "DemoVoice", "engine": "qwen3-tts", "output_name": "qwen3_zero"},
            )
            self.assertEqual(gen_qwen3.status_code, 200)
            self.assertEqual(mock_qwen3.call_count, 1)

            gen_vd = self.client.post(
                "/api/tts/generate",
                json={
                    "text": "Hello VoiceDesign",
                    "engine": "qwen3-voicedesign",
                    "voice_instruct": "Warm calm narrator",
                    "output_name": "vd_take",
                },
            )
            self.assertEqual(gen_vd.status_code, 200)
            self.assertEqual(mock_vd.call_count, 1)

            batch = self.client.post(
                "/api/tts/batch",
                json={"lines": ["Line one", "Line two"], "profile_name": "DemoVoice", "engine": "f5-tts", "prefix": "bclip"},
            )
            self.assertEqual(batch.status_code, 200)
            self.assertEqual(batch.json()["count"], 2)

            self.client.post("/api/profiles/create", json={"profile_name": "EmptyProf"})
            bad_batch = self.client.post(
                "/api/tts/batch",
                json={"lines": ["Line one"], "profile_name": "EmptyProf", "prefix": "bad"},
            )
            self.assertEqual(bad_batch.status_code, 400)

        # Output library & ZIP download
        outs = self.client.get("/api/outputs").json()
        self.assertGreaterEqual(len(outs), 3)
        z = self.client.post("/api/outputs/zip", json=["hello_take.mp3", "bclip_01.mp3"])
        self.assertEqual(z.status_code, 200)
        self.assertEqual(z.headers["content-type"], "application/zip")

        # Delete output
        d_out = self.client.delete("/api/outputs/hello_take.mp3")
        self.assertEqual(d_out.status_code, 200)
        self.assertFalse((self.outputs_dir / "hello_take.mp3").exists())

        # Cancel endpoint
        c_res = self.client.post("/api/tts/cancel")
        self.assertEqual(c_res.status_code, 200)
        self.assertEqual(c_res.json()["status"], "stopping")

    def test_ai_models_endpoints(self):
        # /models serves the studio UI
        page = self.client.get("/models")
        self.assertEqual(page.status_code, 200)
        self.assertIn("SonicLab Studio", page.text)

        # List models
        res = self.client.get("/api/models")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("models", data)
        ids = {m["id"] for m in data["models"]}
        self.assertTrue({"f5-tts", "qwen3-tts", "qwen3-tts-1.7b", "qwen3-voicedesign"}.issubset(ids))
        for m in data["models"]:
            self.assertIn("estimated_bytes", m)
            self.assertIn("disk_bytes", m)
            self.assertIn("download", m)

        # Empty download selection returns 400
        bad_dl = self.client.post("/api/models/download", json={"model_ids": []})
        self.assertEqual(bad_dl.status_code, 400)

        # Unknown model cancel/delete returns 400
        bad_cancel = self.client.post("/api/models/download/cancel", json={"model_id": "nope"})
        self.assertEqual(bad_cancel.status_code, 400)
        bad_del = self.client.delete("/api/models/nope")
        self.assertEqual(bad_del.status_code, 400)

    def test_crop_audio_endpoint(self):
        wav_bytes = (self.raw_dir / "sample_voice.wav").read_bytes()
        up = self.client.post(
            "/api/audio/upload",
            files={"file": ("crop_src.wav", wav_bytes, "audio/wav")},
        )
        self.assertEqual(up.status_code, 200)
        fname = up.json()["filename"]

        crop_res = self.client.post(
            "/api/audio/crop",
            json={
                "filename": fname,
                "start_sec": 0.4,
                "end_sec": 1.4,
                "output_name": "cropped_clip",
                "save_to_profile": False,
            },
        )
        self.assertEqual(crop_res.status_code, 200)
        cdata = crop_res.json()
        self.assertEqual(cdata["filename"], "cropped_clip.wav")
        self.assertAlmostEqual(cdata["stats"]["duration_sec"], 1.0, delta=0.1)
        self.assertTrue((self.cleaned_dir / "cropped_clip.wav").exists())

    def test_crop_video_endpoint(self):
        import subprocess
        from core.audio_engine import FFMPEG_EXE

        video_path = self.tmp / "crop_src.mp4"
        subprocess.run(
            [
                FFMPEG_EXE, "-y",
                "-f", "lavfi", "-i", "color=c=black:s=160x120:d=2.0",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2.0",
                "-c:a", "aac", "-shortest",
                str(video_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with video_path.open("rb") as f:
            res = self.client.post(
                "/api/video/crop",
                data={"start_sec": "0.2", "end_sec": "1.2"},
                files={"file": ("crop_src.mp4", f, "video/mp4")},
            )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertTrue(data["filename"].startswith("crop_src_cropped"))
        self.assertTrue(data["url"].startswith("/media/videos/"))
        self.assertTrue((self.video_crops_dir / data["filename"]).exists())

    def test_separate_speakers_from_video(self):
        import subprocess
        from core.audio_engine import FFMPEG_EXE

        sr = 24000
        # Build a 2-speaker audio track: 1.0s low-pitch (130 Hz) + 0.6s silence + 1.0s high-pitch (320 Hz)
        t = np.linspace(0, 1.0, sr, endpoint=False, dtype=np.float32)
        spk1 = 0.35 * np.sin(2 * np.pi * 130 * t)
        spk2 = 0.35 * np.sin(2 * np.pi * 320 * t)
        sil = np.zeros(int(0.6 * sr), dtype=np.float32)
        combo = np.concatenate([spk1, sil, spk2]).astype(np.float32)
        wav_path = self.tmp / "two_speakers.wav"
        save_wav(wav_path, combo, sr)

        video_path = self.tmp / "two_speakers.mp4"
        subprocess.run(
            [
                FFMPEG_EXE, "-y",
                "-f", "lavfi", "-i", "color=c=black:s=160x120:d=2.6",
                "-i", str(wav_path),
                "-c:a", "aac", "-shortest",
                str(video_path),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        with video_path.open("rb") as f:
            res = self.client.post(
                "/api/video/extract",
                data={
                    "output_format": "wav",
                    "separate_speakers_flag": "true",
                    "num_speakers": "2",
                },
                files={"file": ("panel_clip.mp4", f, "video/mp4")},
            )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertTrue((self.raw_dir / data["filename"]).exists())
        self.assertEqual(len(data["speakers"]), 2)
        for sp in data["speakers"]:
            self.assertTrue((self.raw_dir / sp["filename"]).exists())
            self.assertTrue(sp["url"].startswith("/media/raw/"))

    def test_profile_metadata_upload_dialogue_and_custom_model(self):
        # Create profile with role, accent & transcript
        cr = self.client.post(
            "/api/profiles/create",
            json={
                "profile_name": "HostVoice",
                "role": "Podcast Host",
                "accent": "Indian English",
                "transcript": "Hello everyone welcome back.",
            },
        )
        self.assertEqual(cr.status_code, 200)
        self.assertEqual(cr.json()["role"], "Podcast Host")
        self.assertEqual(cr.json()["transcript"], "Hello everyone welcome back.")

        # Direct sample upload with auto_clean=false
        wav_bytes = (self.raw_dir / "sample_voice.wav").read_bytes()
        up = self.client.post(
            "/api/profiles/HostVoice/upload",
            data={"auto_clean": "false"},
            files={"file": ("host_clip.wav", wav_bytes, "audio/wav")},
        )
        self.assertEqual(up.status_code, 200)
        self.assertEqual(up.json()["profile"]["sample_count"], 1)

        # Multi-speaker dialogue endpoint
        def fake_synth(**kwargs):
            stem = kwargs["output_name"] or "dlg"
            out_dir = kwargs["output_dir"]
            save_wav(out_dir / f"{stem}.wav", np.zeros(12000, dtype=np.float32), 24000)
            return {
                "stem": stem,
                "files": [f"{stem}.wav"],
                "primary_file": f"{stem}.wav",
                "duration_sec": 0.5,
                "chunks": 1,
                "elapsed_sec": 0.1,
                "engine": "f5-tts",
            }

        with patch.object(studio_app.engine, "synthesize_f5", side_effect=fake_synth):
            dlg = self.client.post(
                "/api/tts/dialogue",
                json={
                    "lines": [
                        {"profile_name": "HostVoice", "text": "Line one"},
                        {"profile_name": "HostVoice", "text": "Line two"},
                    ],
                    "engine": "f5-tts",
                    "output_format": "wav",
                },
            )
            self.assertEqual(dlg.status_code, 200)
            self.assertEqual(dlg.json()["count"], 2)
            self.assertEqual(len(dlg.json()["segments"]), 2)

        # Custom model registration & cleanup
        cm = self.client.post(
            "/api/models/custom",
            json={"name": "Test Custom Model", "repo_id": "Org/Test-Model", "adapter": "qwen3-tts"},
        )
        self.assertEqual(cm.status_code, 200)
        cid = cm.json()["model"]["id"]
        del_cm = self.client.delete(f"/api/models/{cid}")
        self.assertEqual(del_cm.status_code, 200)

    def test_transcribe_media_endpoint(self):
        fake_res = {
            "text": "Hello world",
            "segments": [{"text": "Hello world", "start": 0.0, "end": 1.2}],
            "words": [
                {"word": "Hello", "start": 0.0, "end": 0.5},
                {"word": "world", "start": 0.6, "end": 1.2},
            ],
            "duration_sec": 1.2,
            "model": "openai/whisper-large-v3-turbo",
            "elapsed_sec": 0.3,
            "cached": False,
        }
        with patch.object(studio_app, "transcribe_audio", return_value=fake_res) as mock_tr:
            res = self.client.post("/api/audio/transcribe", json={"media_url": "/media/raw/sample_voice.wav"})
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertEqual(data["text"], "Hello world")
            self.assertEqual(len(data["words"]), 2)
            mock_tr.assert_called_once()

        with patch.object(studio_app, "get_cached_transcript", return_value=fake_res):
            cached_res = self.client.get("/api/audio/transcript?media_url=/media/raw/sample_voice.wav")
            self.assertEqual(cached_res.status_code, 200)
            self.assertTrue(cached_res.json()["found"])
            self.assertEqual(cached_res.json()["transcript"]["text"], "Hello world")

        bad = self.client.post("/api/audio/transcribe", json={"media_url": "/etc/passwd"})
        self.assertEqual(bad.status_code, 400)


if __name__ == "__main__":
    unittest.main()
