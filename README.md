# SonicLab Studio

A full-featured, local, offline-capable **SonicLab Studio** web application powered by **FastAPI**, **Coqui XTTS-v2**, **F5-TTS**, and **Qwen3-TTS**. Edit any raw audio file (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.flac`) or record from your microphone, learn and save multiple voice profiles, and generate single or batch voice notes in 17 languages.

---

## Quick Launch

Double-click **[launch_studio.bat](launch_studio.bat)**, or run in PowerShell:

```powershell
.\.venv\Scripts\python.exe app.py
```

Then open **http://127.0.0.1:7860** in your browser.

---

## Studio Features

1. **Voice Profiles (`1. Voice Profiles`)**
   - Create, rename, or delete named profiles and store **multiple cleaned `.wav` samples** per person.
   - **XTTS-v2 Training**: Click **Train** to extract combined speaker embeddings (`profile.pt`). Already-trained profiles skip retraining automatically unless samples change.
   - **F5-TTS (Zero-Shot)**: Does **not** require a training step — any profile with at least 1 cleaned `.wav` sample is immediately ready for F5-TTS in Tab 3.
2. **Record & Edit Audio (`2. Record & Edit Audio`)**
   - Select your target Voice Profile first, then upload any audio format (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.flac`, `.webm`), **extract audio from any video** (`.mp4`, `.mkv`, `.mov`, `.avi`, `.webm`, etc. with optional start/end trimming to WAV or MP3), or **record directly from your microphone** (auto-stamped with date/time).
   - Visual **Before & After** waveforms with duration, sample rate, peak dBFS, and RMS dBFS stats.
   - Non-destructive editing: Start/End trim, High-Pass filter, Low-Pass filter, 2-stage noise-floor denoise, silence removal, speed control, pitch shift (semitones), fade-in/out, and peak normalization. Cleaned WAVs save directly into the selected profile.
3. **Voice Generator (`3. Voice Generator`)**
   - Choose between **XTTS-v2** (fast, 17 languages), **F5-TTS** (flow-matching, strongest native accent & pronunciation mimicry), and **Qwen3-TTS** (`0.6B-Base`, expressive zero-shot cloning).
   - Live backend stage tracking + `Xm Ys` / `Xh Ym Zs` progress timer.
   - **Generated Results & Comparison**: Preview **Latest Take** and A/B compare **Previous Takes** with parameter tags, custom dark/light **Studio Audio Players**, Download, and Delete buttons.
4. **Batch & Output Library (`4. Batch & Library`)**
   - Generate multiple voice clips from a multi-line script and download them together as a **ZIP archive**.
   - Browse, play, download, or delete all generated voice notes in `outputs/`.
5. **Dark & Light Glassmorphism Theme**:
   - Toggle between **🌙 Dark** and **☀️ Light** modes in the topbar (persisted in `localStorage`).

---

## Project Structure

```text
SonicLab Studio/
├── .venv/                  # Python 3.12 virtual environment
├── core/
│   ├── audio_engine.py     # ffmpeg decoding, filtering, denoising, pitch/speed, WAV/MP3 export
│   └── voice_engine.py     # XTTS-v2 loader, profile extraction, chunked TTS synthesis
├── static/
│   ├── index.html          # Studio UI
│   ├── styles.css          # Dark-mode Studio theme
│   └── app.js              # Frontend logic, waveform canvas, mic recorder
├── app.py                  # FastAPI server
├── launch_studio.bat       # One-click Windows launcher
├── voice_cloning.ipynb     # Original notebook workflow
├── audio_raw/              # Raw recordings
├── audio_cleaned/          # Edited reference WAVs
├── voice_profiles/         # Saved .pt voice embeddings
├── outputs/                # Generated voice notes (.wav / .mp3)
├── requirements.txt        # Pinned Python dependencies
└── README.md               # Documentation
```

---

## Environment Setup (Fresh Machine)

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
```
