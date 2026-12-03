"""Comprehensive test suite for Local Voice Cloning Studio."""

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
from core.voice_engine import build_output_stem, split_into_chunks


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

    def test_split_into_chunks(self):
        text = "First sentence. Second sentence! Third very important sentence? Fourth."
        chunks = split_into_chunks(text, max_chars=40)
        self.assertGreaterEqual(len(chunks), 2)
        self.assertTrue(all(len(c) <= 45 for c in chunks))

    def test_build_output_stem_includes_profile_engine_and_settings(self):
        stem = build_output_stem("", "Zeeshan_s_voice", "f5", "nfe24_spd1-00_cfg2-0_p0-0")
        self.assertRegex(stem, r"^Zeeshan_s_voice_f5_nfe24_spd1-00_cfg2-0_p0-0_\d{2}_[A-Za-z]{3}_\d{4}_\d{2}_\d{2}_(AM|PM)$")
        custom = build_output_stem("My Intro", "Zeeshan", "xtts", "en_spd1-00_tmp0-70")
        self.assertEqual(custom, "My_Intro_Zeeshan_xtts_en_spd1-00_tmp0-70")


class TestStudioAPI(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="vc_studio_test_"))
        self.raw_dir = self.tmp / "audio_raw"
        self.cleaned_dir = self.tmp / "audio_cleaned"
        self.profiles_dir = self.tmp / "voice_profiles"
        self.outputs_dir = self.tmp / "outputs"
        for d in (self.raw_dir, self.cleaned_dir, self.profiles_dir, self.outputs_dir):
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
        ]
        for p in self.patches:
            p.start()

        self.client = TestClient(studio_app.app)

    def tearDown(self):
        for p in self.patches:
            p.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_static_and_status(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(self.client.get("/static/styles.css").status_code, 200)
        self.assertEqual(self.client.get("/static/app.js").status_code, 200)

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
        self.assertFalse(cr.json()["up_to_date"])

        # Add take2
        add = self.client.post(
            "/api/profiles/Zeeshan/samples",
            json={"cleaned_filenames": ["take2.wav"]},
        )
        self.assertEqual(add.status_code, 200)
        self.assertEqual(add.json()["profile"]["sample_count"], 2)

        # Mock engine.learn_voice_profile so test runs fast without downloading/running XTTS weights
        def fake_learn(sample_paths, profile_path):
            self.assertEqual(len(sample_paths), 2)
            torch.save({"gpt_cond_latent": torch.zeros(1, 32, 1024), "speaker_embedding": torch.zeros(1, 512, 1)}, profile_path)
            return {"name": profile_path.parent.name, "source_samples": [p.name for p in sample_paths], "created_at": "2026-12-02T20:00:00", "elapsed_sec": 0.42}

        with patch.object(studio_app.engine, "learn_voice_profile", side_effect=fake_learn) as mock_learn:
            # First train runs on both combined samples
            tr1 = self.client.post("/api/profiles/Zeeshan/train", json={"force": False})
            self.assertEqual(tr1.status_code, 200)
            self.assertFalse(tr1.json()["skipped"])
            self.assertTrue(tr1.json()["profile"]["up_to_date"])
            self.assertEqual(mock_learn.call_count, 1)

            # Second train with same samples is skipped automatically
            tr2 = self.client.post("/api/profiles/Zeeshan/train", json={"force": False})
            self.assertEqual(tr2.status_code, 200)
            self.assertTrue(tr2.json()["skipped"])
            self.assertEqual(mock_learn.call_count, 1)

        # Deleting a sample marks profile as needing training again
        ds = self.client.delete("/api/profiles/Zeeshan/samples/take2.wav")
        self.assertEqual(ds.status_code, 200)
        self.assertEqual(ds.json()["profile"]["sample_count"], 1)
        self.assertFalse(ds.json()["profile"]["up_to_date"])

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
        # Create a dummy trained profile
        p_dir = self.profiles_dir / "DemoVoice"
        p_dir.mkdir(parents=True, exist_ok=True)
        torch.save({"gpt_cond_latent": torch.zeros(1, 32, 1024), "speaker_embedding": torch.zeros(1, 512, 1)}, p_dir / "profile.pt")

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

        # Add a dummy sample WAV for F5-TTS routing check
        samples_dir = p_dir / "samples"
        samples_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(self.raw_dir / "sample_voice.wav", samples_dir / "ref.wav")

        with patch.object(studio_app.engine, "synthesize", side_effect=fake_synth), patch.object(
            studio_app.engine, "synthesize_f5", side_effect=fake_synth
        ) as mock_f5, patch.object(studio_app.engine, "synthesize_qwen3", side_effect=fake_synth) as mock_qwen3:
            gen = self.client.post(
                "/api/tts/generate",
                json={"text": "Hello world", "profile_name": "DemoVoice", "output_name": "hello_take"},
            )
            self.assertEqual(gen.status_code, 200)
            self.assertEqual(gen.json()["primary_file"], "hello_take.mp3")

            gen_f5 = self.client.post(
                "/api/tts/generate",
                json={
                    "text": "Hello F5",
                    "profile_name": "DemoVoice",
                    "engine": "f5-tts",
                    "ref_text": "Sample text",
                    "output_name": "hello_f5",
                },
            )
            self.assertEqual(gen_f5.status_code, 200)
            self.assertEqual(mock_f5.call_count, 1)

            # F5-TTS also works on an untrained profile (no profile.pt, only samples/*.wav)
            self.client.post("/api/profiles/create", json={"profile_name": "UntrainedF5"})
            untrained_samples = self.profiles_dir / "UntrainedF5" / "samples"
            shutil.copy2(self.raw_dir / "sample_voice.wav", untrained_samples / "clip.wav")
            gen_f5_untrained = self.client.post(
                "/api/tts/generate",
                json={"text": "Zero shot", "profile_name": "UntrainedF5", "engine": "f5-tts", "output_name": "f5_zero"},
            )
            self.assertEqual(gen_f5_untrained.status_code, 200)
            self.assertEqual(mock_f5.call_count, 2)

            gen_qwen3 = self.client.post(
                "/api/tts/generate",
                json={"text": "Hello Qwen3", "profile_name": "UntrainedF5", "engine": "qwen3-tts", "output_name": "qwen3_zero"},
            )
            self.assertEqual(gen_qwen3.status_code, 200)
            self.assertEqual(mock_qwen3.call_count, 1)

            batch = self.client.post(
                "/api/tts/batch",
                json={"lines": ["Line one", "Line two"], "profile_name": "DemoVoice", "prefix": "bclip"},
            )
            self.assertEqual(batch.status_code, 200)
            self.assertEqual(batch.json()["count"], 2)

            bad_batch = self.client.post(
                "/api/tts/batch",
                json={"lines": ["Line one"], "profile_name": "UntrainedF5", "prefix": "bad"},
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


if __name__ == "__main__":
    unittest.main()
