const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function applyTheme(theme) {
  const t = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", t);
  localStorage.setItem("vc_theme", t);
  const btn = $("theme-toggle-btn");
  if (btn) btn.textContent = t === "light" ? "🌙 Dark" : "☀️ Light";
}

applyTheme(localStorage.getItem("vc_theme") || "dark");
if ($("theme-toggle-btn")) {
  $("theme-toggle-btn").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(cur === "dark" ? "light" : "dark");
  });
}

if ($("unload-models-btn")) {
  $("unload-models-btn").addEventListener("click", async () => {
    try {
      await api("/api/models/unload", { method: "POST" });
      await refreshStatus();
      showToast("Unloaded models and freed GPU/RAM.");
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

const PLAY_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>';
const PAUSE_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
const VOL_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const MUTE_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';

function fmtClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function upgradeAudioElement(audio) {
  if (!audio || audio.dataset.upgraded) return;
  audio.dataset.upgraded = "1";
  audio.controls = false;
  audio.classList.add("native-hidden");

  const wrap = document.createElement("div");
  wrap.className = "studio-player";
  wrap.innerHTML = `
    <button type="button" class="sp-play" aria-label="Play/Pause">${PLAY_SVG}</button>
    <span class="sp-time">0:00 / 0:00</span>
    <input type="range" class="sp-seek" min="0" max="100" step="0.1" value="0" aria-label="Seek" />
    <button type="button" class="sp-mute" aria-label="Mute/Unmute">${VOL_SVG}</button>
  `;
  audio.insertAdjacentElement("afterend", wrap);

  const playBtn = wrap.querySelector(".sp-play");
  const timeEl = wrap.querySelector(".sp-time");
  const seekEl = wrap.querySelector(".sp-seek");
  const muteBtn = wrap.querySelector(".sp-mute");

  const syncTime = () => {
    const dur = audio.duration || 0;
    const cur = audio.currentTime || 0;
    timeEl.textContent = `${fmtClock(cur)} / ${fmtClock(dur)}`;
    if (dur > 0 && !seekEl._dragging) {
      seekEl.value = ((cur / dur) * 100).toFixed(1);
    }
  };

  playBtn.onclick = () => {
    if (!audio.getAttribute("src")) return;
    if (audio.paused) {
      document.querySelectorAll("audio").forEach((other) => {
        if (other !== audio && !other.paused) other.pause();
      });
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  };

  muteBtn.onclick = () => {
    audio.muted = !audio.muted;
    muteBtn.innerHTML = audio.muted ? MUTE_SVG : VOL_SVG;
  };

  seekEl.addEventListener("input", () => {
    seekEl._dragging = true;
    const dur = audio.duration || 0;
    if (dur > 0) audio.currentTime = (parseFloat(seekEl.value) / 100) * dur;
  });
  seekEl.addEventListener("change", () => {
    seekEl._dragging = false;
  });

  audio.addEventListener("play", () => (playBtn.innerHTML = PAUSE_SVG));
  audio.addEventListener("pause", () => (playBtn.innerHTML = PLAY_SVG));
  audio.addEventListener("ended", () => {
    playBtn.innerHTML = PLAY_SVG;
    seekEl.value = "0";
  });
  audio.addEventListener("loadedmetadata", syncTime);
  audio.addEventListener("timeupdate", syncTime);
}

function upgradeAllAudioPlayers() {
  document.querySelectorAll("audio").forEach(upgradeAudioElement);
}

new MutationObserver(upgradeAllAudioPlayers).observe(document.body, { childList: true, subtree: true });

let lastBatchFiles = [];
let allProfiles = [];
let genHistory = JSON.parse(localStorage.getItem("vc_gen_history") || "[]");
let xttsLoaded = false;
let f5Loaded = false;
let qwen3Loaded = false;
let xttsCached = false;
let f5Cached = false;
let qwen3Cached = false;
let mediaRecorder = null;
let recordedChunks = [];
let micTimerId = null;
let micSeconds = 0;

function formatDuration(sec) {
  if (sec == null || Number.isNaN(Number(sec))) return "N/A";
  const total = Math.max(0, Number(sec));
  if (total < 60) return `${total.toFixed(1)}s`;
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  }
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

function startProgress(prefix, labelText, pollStage = true) {
  const box = $(`${prefix}-progress-box`);
  const label = $(`${prefix}-progress-label`);
  const timer = $(`${prefix}-progress-timer`);
  const fill = $(`${prefix}-progress-fill`);
  box.classList.remove("hidden");
  label.textContent = labelText;
  timer.textContent = "0.0s";
  fill.style.width = "5%";

  const startedAt = performance.now();
  const id = setInterval(() => {
    const elapsed = (performance.now() - startedAt) / 1000;
    timer.textContent = formatDuration(elapsed);
    const pct = Math.min(92, 5 + 87 * (1 - Math.exp(-elapsed / 12)));
    fill.style.width = `${pct.toFixed(1)}%`;
  }, 100);

  let pollId = null;
  if (pollStage) {
    pollId = setInterval(async () => {
      try {
        const s = await api("/api/status");
        if (s.stage && s.stage !== "Idle") {
          label.textContent = s.stage;
        }
      } catch (_) {}
    }, 900);
  }
  return { id, pollId, startedAt };
}

function finishProgress(prefix, tracker, doneText, isError = false) {
  clearInterval(tracker.id);
  if (tracker.pollId) clearInterval(tracker.pollId);
  const label = $(`${prefix}-progress-label`);
  const timer = $(`${prefix}-progress-timer`);
  const fill = $(`${prefix}-progress-fill`);
  const elapsed = (performance.now() - tracker.startedAt) / 1000;
  timer.textContent = formatDuration(elapsed);
  fill.style.width = isError ? "0%" : "100%";
  label.textContent = doneText;
}

function showToast(msg, isError = false) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.classList.remove("hidden");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add("hidden"), 4000);
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}

function drawWaveform(canvasId, peaks, color = "#3b82f6") {
  const canvas = $(canvasId);
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!peaks || !peaks.length) return;

  const barW = w / peaks.length;
  ctx.fillStyle = color;
  peaks.forEach((p, i) => {
    const barH = Math.max(2, p * (h - 8));
    const x = i * barW;
    const y = (h - barH) / 2;
    ctx.fillRect(x, y, Math.max(1, barW - 1), barH);
  });
}

// Tabs
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

// Range label bindings
const bindRange = (id, labelId, fmt) => {
  $(id).addEventListener("input", () => {
    $(labelId).textContent = fmt(parseFloat($(id).value));
  });
};
bindRange("edit-denoise", "val-denoise", (v) => `${Math.round(v * 100)}%`);
bindRange("edit-silence-db", "val-silence-db", (v) => `${v} dB`);
bindRange("edit-speed", "val-edit-speed", (v) => `${v.toFixed(2)}x`);
bindRange("edit-pitch", "val-edit-pitch", (v) => `${v.toFixed(1)} st`);
bindRange("gen-speed", "val-gen-speed", (v) => `${v.toFixed(2)}x`);
bindRange("gen-temp", "val-gen-temp", (v) => v.toFixed(2));
bindRange("gen-rep", "val-gen-rep", (v) => v.toFixed(1));
bindRange("gen-pause", "val-gen-pause", (v) => `${v.toFixed(2)}s`);
bindRange("gen-pitch", "val-gen-pitch", (v) => `${v.toFixed(1)} st`);
bindRange("gen-nfe-step", "val-gen-nfe", (v) => `${v}`);

function formatDateTimeStamp(date = new Date()) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n) => String(n).padStart(2, "0");
  const dd = pad(date.getDate());
  const mon = months[date.getMonth()];
  const yyyy = date.getFullYear();
  const h24 = date.getHours();
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h12 = pad(h24 % 12 || 12);
  const mm = pad(date.getMinutes());
  return `${dd}_${mon}_${yyyy}_${h12}_${mm}_${ampm}`;
}

function updateOutputFilenamePreview() {
  const el = $("gen-filename-preview");
  if (!el) return;
  const eng = $("gen-engine-select").value;
  const prof = ($("gen-profile-select").value || "profile").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "voice";
  const lang = ($("gen-language-select").value || "en").replace(/[^a-zA-Z0-9_-]+/g, "_");
  const spd = parseFloat($("gen-speed").value || 1).toFixed(2).replace(".", "-");
  const tmp = parseFloat($("gen-temp").value || 0.7).toFixed(2).replace(".", "-");
  const rep = parseFloat($("gen-rep").value || 5).toFixed(1).replace(".", "-");
  const pau = parseFloat($("gen-pause").value || 0.25).toFixed(2).replace(".", "-");
  const pitch = parseFloat($("gen-pitch").value || 0).toFixed(1).replace(".", "-");
  const nfe = parseInt($("gen-nfe-step").value || 24, 10);
  const fmt = $("gen-format").value;
  const ext = fmt === "both" ? ".mp3 / .wav" : `.${fmt}`;

  let tag = "";
  if (eng === "f5-tts") {
    tag = `f5_nfe${nfe}_spd${spd}_cfg2-0_p${pitch}`;
  } else if (eng === "qwen3-tts") {
    tag = `qwen3_${lang}_spd${spd}_tmp${tmp}_rep${rep}_pau${pau}_p${pitch}`;
  } else {
    tag = `xtts_${lang}_spd${spd}_tmp${tmp}_rep${rep}_pau${pau}_p${pitch}`;
  }

  const custom = $("gen-filename").value.trim().replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  const stem = custom ? `${custom}_${prof}_${tag}` : `${prof}_${tag}_${formatDateTimeStamp()}`;
  el.textContent = `${stem}${ext}`;
}

["gen-engine-select", "gen-profile-select", "gen-language-select", "gen-format"].forEach((id) => {
  $(id).addEventListener("change", updateOutputFilenamePreview);
});
["gen-speed", "gen-temp", "gen-rep", "gen-pause", "gen-pitch", "gen-nfe-step", "gen-filename"].forEach((id) => {
  $(id).addEventListener("input", updateOutputFilenamePreview);
});

$("gen-engine-select").addEventListener("change", () => {
  const eng = $("gen-engine-select").value;
  const isF5 = eng === "f5-tts";
  const isQwen3 = eng === "qwen3-tts";
  $("f5-options-box").classList.toggle("hidden", !(isF5 || isQwen3));
  $("nfe-step-field").classList.toggle("hidden", !isF5);
  $("xtts-lang-field").classList.toggle("hidden", isF5);
  syncGeneratorProfiles();
});

$("gen-text").addEventListener("input", () => {
  $("char-count").textContent = $("gen-text").value.length;
});
$("char-count").textContent = $("gen-text").value.length;

async function refreshStatus() {
  const s = await api("/api/status");
  xttsLoaded = Boolean(s.model_loaded);
  f5Loaded = Boolean(s.f5_loaded);
  qwen3Loaded = Boolean(s.qwen3_loaded);
  xttsCached = Boolean(s.xtts_cached);
  f5Cached = Boolean(s.f5_cached);
  qwen3Cached = Boolean(s.qwen3_cached);
  $("device-badge").textContent = `Device: ${s.device.toUpperCase()}`;
  const mb = $("model-badge");
  const loadedNames = [
    xttsLoaded ? "XTTS-v2" : null,
    f5Loaded ? "F5-TTS" : null,
    qwen3Loaded ? "Qwen3-TTS" : null,
  ].filter(Boolean);
  mb.textContent = loadedNames.length ? `Loaded: ${loadedNames.join(" + ")}` : "Model: Standby";
  mb.classList.toggle("ok", loadedNames.length > 0);

  const langSel = $("gen-language-select");
  if (!langSel.options.length) {
    s.languages.forEach((l) => {
      const opt = new Option(`${l.name} (${l.code})`, l.code);
      langSel.add(opt);
    });
  }
}

async function refreshRawFiles(selectName = null) {
  const files = await api("/api/audio/raw");
  const sel = $("raw-file-select");
  sel.innerHTML = "";
  files.forEach((f) => sel.add(new Option(`${f.name} (${f.size_kb} KB • ${f.modified_at})`, f.name)));
  if (selectName) sel.value = selectName;
  if (sel.value) {
    await inspectRaw(sel.value);
  } else {
    $("raw-stats").textContent = "No file loaded";
    $("edit-output-name").value = "reference_cleaned";
    drawWaveform("raw-wave-canvas", []);
    $("raw-audio-player").removeAttribute("src");
  }
}

async function inspectRaw(filename) {
  if (!filename) return;
  const stem = filename.replace(/\.[^.]+$/, "");
  $("edit-output-name").value = `${stem}_cleaned`;
  const data = await api(`/api/audio/inspect/${encodeURIComponent(filename)}`);
  $("raw-stats").textContent = `${data.stats.duration_sec}s | ${data.stats.sample_rate} Hz | Peak ${data.stats.peak_dbfs} dBFS`;
  drawWaveform("raw-wave-canvas", data.peaks, "#3b82f6");
  $("raw-audio-player").src = `${data.url}?t=${Date.now()}`;
}

$("inspect-raw-btn").addEventListener("click", () => inspectRaw($("raw-file-select").value));

$("delete-raw-btn").addEventListener("click", async () => {
  const filename = $("raw-file-select").value;
  if (!filename) return showToast("No recording selected to delete.", true);
  if (!confirm(`Delete raw recording "${filename}"?`)) return;
  try {
    await api(`/api/audio/raw/${encodeURIComponent(filename)}`, { method: "DELETE" });
    showToast(`Deleted recording: ${filename}`);
    await refreshRawFiles();
    await refreshStatus();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("raw-upload-input").addEventListener("change", async (e) => {
  const profileName = $("editor-profile-select").value;
  if (!profileName) {
    e.target.value = "";
    return showToast("Create or select a Voice Profile first before uploading audio.", true);
  }
  const file = e.target.files[0];
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  form.append("profile_name", profileName);
  try {
    const res = await api("/api/audio/upload", { method: "POST", body: form });
    showToast(`Uploaded ${res.filename} for profile "${profileName}"`);
    await refreshRawFiles(res.filename);
  } catch (err) {
    showToast(err.message, true);
  }
});

$("go-create-profile-btn").addEventListener("click", () => {
  document.querySelector('.tab[data-tab="profiles"]').click();
  $("profile-name-input").focus();
});

// Microphone Recording
$("mic-record-btn").addEventListener("click", async () => {
  const btn = $("mic-record-btn");
  if (mediaRecorder && mediaRecorder.state === "recording") {
    mediaRecorder.stop();
    clearInterval(micTimerId);
    btn.textContent = "Record Microphone";
    $("mic-timer").textContent = "";
    return;
  }
  const profileName = $("editor-profile-select").value;
  if (!profileName) {
    return showToast("Create or select a Voice Profile first before recording.", true);
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (ev) => ev.data.size && recordedChunks.push(ev.data);
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(recordedChunks, { type: "audio/webm" });
      const form = new FormData();
      form.append("file", blob, `mic_${formatDateTimeStamp()}.webm`);
      form.append("profile_name", profileName);
      const res = await api("/api/audio/upload", { method: "POST", body: form });
      showToast(`Saved mic recording: ${res.filename} under "${profileName}"`);
      await refreshRawFiles(res.filename);
    };
    mediaRecorder.start();
    micSeconds = 0;
    btn.textContent = "Stop Recording";
    $("mic-timer").textContent = "0s";
    micTimerId = setInterval(() => {
      micSeconds += 1;
      $("mic-timer").textContent = `${micSeconds}s`;
    }, 1000);
  } catch (err) {
    showToast(`Microphone error: ${err.message}`, true);
  }
});

// Apply Audio Edits
$("apply-edit-btn").addEventListener("click", async () => {
  const filename = $("raw-file-select").value;
  const profileName = $("editor-profile-select").value;
  if (!profileName) return showToast("Create or select a Voice Profile first.", true);
  if (!filename) return showToast("Select or upload a raw audio file first.", true);
  const btn = $("apply-edit-btn");
  btn.disabled = true;
  btn.textContent = "Processing...";
  try {
    const endVal = $("edit-end").value.trim();
    const res = await api("/api/audio/edit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename,
        profile_name: profileName,
        output_name: $("edit-output-name").value || "reference_cleaned",
        start_sec: parseFloat($("edit-start").value) || 0,
        end_sec: endVal ? parseFloat(endVal) : null,
        apply_highpass: $("chk-highpass").checked,
        highpass_hz: parseInt($("edit-highpass-hz").value, 10) || 80,
        apply_lowpass: $("chk-lowpass").checked,
        apply_denoise: $("chk-denoise").checked,
        denoise_strength: parseFloat($("edit-denoise").value),
        remove_silence: $("chk-silence").checked,
        silence_top_db: parseInt($("edit-silence-db").value, 10),
        speed_factor: parseFloat($("edit-speed").value),
        pitch_semitones: parseFloat($("edit-pitch").value),
      }),
    });
    $("cleaned-stats").textContent = `${res.stats.duration_sec}s | ${res.stats.sample_rate} Hz | Peak ${res.stats.peak_dbfs} dBFS`;
    drawWaveform("cleaned-wave-canvas", res.peaks, "#10b981");
    $("cleaned-audio-player").src = `${res.url}?t=${Date.now()}`;
    $("send-to-learn-btn").disabled = false;
    await refreshCleanedFiles();
    await refreshProfiles(profileName);
    const profMsg = res.added_to_profile
      ? `Saved "${res.added_to_profile.sample}" to profile "${res.added_to_profile.profile}"`
      : `Saved cleaned sample: ${res.filename}`;
    showToast(profMsg);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Apply Edits & Save to Profile";
  }
});

$("send-to-learn-btn").addEventListener("click", () => {
  document.querySelector('.tab[data-tab="profiles"]').click();
});

async function refreshCleanedFiles() {
  const [rawFiles, cleanedFiles] = await Promise.all([api("/api/audio/raw"), api("/api/audio/cleaned")]);
  const box = $("cleaned-checkboxes");
  if (!rawFiles.length && !cleanedFiles.length) {
    box.innerHTML = '<div class="muted small">No recordings yet. Upload or record in Tab 2 first.</div>';
    return;
  }
  box.innerHTML = "";
  rawFiles.forEach((f) => {
    const row = document.createElement("div");
    row.className = "check-item";
    row.innerHTML = `
      <label><input type="checkbox" class="sample-src-chk" data-kind="raw" value="${f.name}" /> <code>RAW</code> ${f.name}</label>
      <span class="muted small">${f.size_kb} KB</span>
    `;
    box.appendChild(row);
  });
  cleanedFiles.forEach((f) => {
    const row = document.createElement("div");
    row.className = "check-item";
    row.innerHTML = `
      <label><input type="checkbox" class="sample-src-chk" data-kind="cleaned" value="${f.name}" /> <code>CLEANED</code> ${f.name}</label>
      <span class="muted small">${f.size_kb} KB</span>
    `;
    box.appendChild(row);
  });
}

function syncGeneratorProfiles(selectName = null) {
  const eng = $("gen-engine-select").value;
  const isZeroShot = eng === "f5-tts" || eng === "qwen3-tts";
  const eligible = allProfiles.filter((p) => (isZeroShot ? p.sample_count > 0 : p.trained));
  const genSel = $("gen-profile-select");
  const prevGen = genSel.value;
  genSel.innerHTML = "";
  eligible.forEach((p) => {
    const suffix = isZeroShot && !p.trained ? `${p.sample_count} samples • zero-shot ready` : `${p.sample_count || 1} samples`;
    genSel.add(new Option(`${p.name} (${suffix})`, p.name));
  });
  if (selectName && eligible.some((p) => p.name === selectName)) genSel.value = selectName;
  else if (prevGen && eligible.some((p) => p.name === prevGen)) genSel.value = prevGen;
  updateOutputFilenamePreview();
}

async function refreshProfiles(selectName = null) {
  const profiles = await api("/api/profiles");
  allProfiles = profiles;
  const box = $("profiles-list");
  box.innerHTML = profiles.length ? "" : '<div class="muted">No voice profiles saved yet. Create one on the left.</div>';

  // Target profile selectors (Tab 1 & Tab 2)
  ["target-profile-select", "editor-profile-select"].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = "";
    profiles.forEach((p) => sel.add(new Option(p.name, p.name)));
    if (selectName) sel.value = selectName;
    else if (prev && profiles.some((p) => p.name === prev)) sel.value = prev;
  });

  const hasProfiles = profiles.length > 0;
  $("mic-record-btn").disabled = !hasProfiles;
  $("raw-upload-input").disabled = !hasProfiles;
  $("editor-profile-hint").textContent = hasProfiles
    ? "Recordings and cleaned WAVs are saved under the selected profile."
    : "No profiles yet — click '+ New Profile' to create one first.";

  // Generator (engine-aware) & Batch (XTTS-trained) dropdowns
  syncGeneratorProfiles(selectName);
  const trainedProfiles = profiles.filter((p) => p.trained);
  const batchSel = $("batch-profile-select");
  const prevBatch = batchSel.value;
  batchSel.innerHTML = "";
  trainedProfiles.forEach((p) => batchSel.add(new Option(`${p.name} (${p.sample_count || 1} samples)`, p.name)));
  if (selectName && trainedProfiles.some((p) => p.name === selectName)) batchSel.value = selectName;
  else if (prevBatch && trainedProfiles.some((p) => p.name === prevBatch)) batchSel.value = prevBatch;

  profiles.forEach((p) => {
    const item = document.createElement("div");
    item.className = "list-item";

    let badgeHtml = '<span class="badge">No Samples</span>';
    if (p.up_to_date) badgeHtml = '<span class="badge ok">Trained &amp; Up to Date</span>';
    else if (p.sample_count > 0) badgeHtml = '<span class="badge warn">Needs Training</span>';

    const trainLabel = p.up_to_date ? "Trained ✓" : `Train (${p.sample_count} sample${p.sample_count === 1 ? "" : "s"})`;
    const trainBtnClass = p.up_to_date ? "btn secondary small" : "btn primary small";
    const trainDisabled = p.sample_count === 0 || p.up_to_date ? "disabled" : "";

    item.innerHTML = `
      <div class="list-item-top">
        <div class="row">
          <strong>${p.name}</strong>
          ${badgeHtml}
        </div>
        <div class="row">
          <button class="${trainBtnClass} train-prof-btn" ${trainDisabled}>${trainLabel}</button>
          ${p.trained || p.sample_count > 0 ? '<button class="btn secondary small use-prof-btn">Use</button>' : ""}
          <button class="btn secondary small ren-prof-btn">Rename</button>
          <button class="btn danger small del-prof-btn">Delete</button>
        </div>
      </div>
      <div class="muted small">
        Samples: ${p.sample_count}${p.legacy ? " (legacy profile)" : ""} | Trained: ${p.trained_at || "Not yet"}
      </div>
      <div class="sample-list"></div>
    `;

    const sampleBox = item.querySelector(".sample-list");
    if (!p.samples.length) {
      sampleBox.innerHTML = p.legacy
        ? '<div class="muted small">Legacy trained profile. Add new WAV samples above if you want to retrain with multiple voices.</div>'
        : '<div class="muted small">No voice samples yet. Select cleaned WAVs on the left and click "Add Selected Samples".</div>';
    } else {
      p.samples.forEach((s) => {
        const sRow = document.createElement("div");
        sRow.className = "sample-row";
        sRow.innerHTML = `
          <div class="sample-row-top">
            <label class="row" style="cursor:pointer;">
              <input type="checkbox" class="prof-sample-chk" value="${s.name}" checked />
              <span>${s.name} <span class="muted small">(${s.size_kb} KB)</span></span>
            </label>
            <button class="btn danger small del-sample-btn">Delete Voice</button>
          </div>
          <audio controls src="${s.url}?t=${Date.now()}"></audio>
        `;
        sRow.querySelector(".prof-sample-chk").onchange = () => {
          const checkedCount = item.querySelectorAll(".prof-sample-chk:checked").length;
          const tBtn = item.querySelector(".train-prof-btn");
          tBtn.disabled = checkedCount === 0;
          tBtn.className = checkedCount > 0 ? "btn primary small train-prof-btn" : "btn secondary small train-prof-btn";
          tBtn.textContent = `Train (${checkedCount} sample${checkedCount === 1 ? "" : "s"})`;
        };
        sRow.querySelector(".del-sample-btn").onclick = async () => {
          await api(`/api/profiles/${encodeURIComponent(p.name)}/samples/${encodeURIComponent(s.name)}`, {
            method: "DELETE",
          });
          showToast(`Removed ${s.name} from ${p.name}`);
          await refreshProfiles(p.name);
        };
        sampleBox.appendChild(sRow);
      });
    }

    item.querySelector(".train-prof-btn").onclick = async () => {
      const selectedSamples = Array.from(item.querySelectorAll(".prof-sample-chk:checked")).map((c) => c.value);
      if (!selectedSamples.length) {
        return showToast("Select at least one voice sample to train.", true);
      }
      const btn = item.querySelector(".train-prof-btn");
      btn.disabled = true;
      btn.textContent = "Training...";
      const tracker = startProgress("learn", `Combining ${selectedSamples.length} sample(s) for "${p.name}"...`);
      try {
        const res = await api(`/api/profiles/${encodeURIComponent(p.name)}/train`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force: false, sample_names: selectedSamples }),
        });
        if (res.skipped) {
          finishProgress("learn", tracker, res.reason);
          showToast(res.reason);
        } else {
          finishProgress("learn", tracker, `Trained "${p.name}" in ${res.elapsed_sec}s`);
          showToast(`Trained "${p.name}" using ${selectedSamples.length} sample(s)!`);
        }
        await refreshProfiles(p.name);
        await refreshStatus();
      } catch (err) {
        finishProgress("learn", tracker, "Training failed", true);
        showToast(err.message, true);
        await refreshProfiles(p.name);
      }
    };

    const useBtn = item.querySelector(".use-prof-btn");
    if (useBtn) {
      useBtn.onclick = () => {
        if (!p.trained && p.sample_count > 0) {
          $("gen-engine-select").value = "f5-tts";
          $("gen-engine-select").dispatchEvent(new Event("change"));
        }
        $("gen-profile-select").value = p.name;
        if (p.trained) $("batch-profile-select").value = p.name;
        document.querySelector('.tab[data-tab="generator"]').click();
      };
    }

    item.querySelector(".ren-prof-btn").onclick = async () => {
      const newName = prompt(`Rename profile "${p.name}" to:`, p.name);
      if (!newName || newName.trim() === p.name) return;
      try {
        const updated = await api(`/api/profiles/${encodeURIComponent(p.name)}/rename`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ new_name: newName.trim() }),
        });
        showToast(`Renamed profile to "${updated.name}"`);
        await refreshProfiles(updated.name);
      } catch (err) {
        showToast(err.message, true);
      }
    };

    item.querySelector(".del-prof-btn").onclick = async () => {
      if (!confirm(`Delete profile "${p.name}" and all its stored voice samples?`)) return;
      await api(`/api/profiles/${encodeURIComponent(p.name)}`, { method: "DELETE" });
      showToast(`Deleted profile ${p.name}`);
      await refreshProfiles();
      await refreshStatus();
    };

    box.appendChild(item);
  });
}

function getCheckedSampleSources() {
  const cleaned = [];
  const raw = [];
  document.querySelectorAll(".sample-src-chk:checked").forEach((c) => {
    if (c.dataset.kind === "raw") raw.push(c.value);
    else cleaned.push(c.value);
  });
  return { cleaned, raw };
}

$("create-profile-btn").addEventListener("click", async () => {
  const name = $("profile-name-input").value.trim();
  if (!name) return showToast("Enter a profile name first.", true);
  const { cleaned, raw } = getCheckedSampleSources();
  try {
    const created = await api("/api/profiles/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile_name: name, cleaned_filenames: cleaned, raw_filenames: raw }),
    });
    $("profile-name-input").value = "";
    showToast(`Created profile "${created.name}"`);
    await refreshProfiles(created.name);
    await refreshStatus();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("add-samples-btn").addEventListener("click", async () => {
  const target = $("target-profile-select").value;
  if (!target) return showToast("Create or select a profile first.", true);
  const { cleaned, raw } = getCheckedSampleSources();
  if (!cleaned.length && !raw.length) return showToast("Check at least one audio file to add.", true);
  try {
    const res = await api(`/api/profiles/${encodeURIComponent(target)}/samples`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cleaned_filenames: cleaned, raw_filenames: raw }),
    });
    document.querySelectorAll(".sample-src-chk:checked").forEach((c) => (c.checked = false));
    showToast(`Added ${res.added.length} sample(s) to "${target}".`);
    await refreshProfiles(target);
  } catch (err) {
    showToast(err.message, true);
  }
});

async function deleteHistoryTake(index) {
  const entry = genHistory[index];
  if (!entry) return;
  if (!confirm(`Delete "${entry.primary_file}" and its files?`)) return;
  const filenames = Object.keys(entry.urls || {});
  for (const fname of filenames) {
    try {
      await api(`/api/outputs/${encodeURIComponent(fname)}`, { method: "DELETE" });
    } catch (_) {}
  }
  genHistory.splice(index, 1);
  localStorage.setItem("vc_gen_history", JSON.stringify(genHistory));
  if (genHistory.length) {
    showLatestTake(genHistory[0], genHistory.length);
  } else {
    $("gen-result-box").classList.add("hidden");
    $("gen-result-empty").classList.remove("hidden");
  }
  renderGenHistory();
  await refreshOutputs();
  await refreshStatus();
  showToast(`Deleted ${entry.primary_file}`);
}

function showLatestTake(entry, totalCount) {
  $("gen-result-empty").classList.add("hidden");
  $("gen-result-box").classList.remove("hidden");
  $("gen-latest-badge").textContent = `Latest Take (#${totalCount}): ${entry.primary_file}`;
  const timeStr = entry.elapsed_sec != null ? formatDuration(entry.elapsed_sec) : "N/A";
  $("gen-result-meta").textContent = `Engine: ${entry.engine || "xtts-v2"} | Audio: ${entry.duration_sec}s | Speed: ${entry.speed}x | Generated in ${timeStr}`;
  $("gen-result-text").textContent = entry.textPreview || "";
  $("gen-audio-player").src = `${entry.urls[entry.primary_file]}?t=${entry.ts || Date.now()}`;
  const links = $("gen-download-links");
  links.innerHTML = "";
  Object.entries(entry.urls).forEach(([fname, url]) => {
    const a = document.createElement("a");
    a.className = "btn secondary small";
    a.href = url;
    a.download = fname;
    a.textContent = `Download ${fname}`;
    links.appendChild(a);
  });
  const delBtn = document.createElement("button");
  delBtn.className = "btn danger small";
  delBtn.textContent = "Delete";
  delBtn.onclick = () => deleteHistoryTake(0);
  links.appendChild(delBtn);
}

function renderGenHistory() {
  const section = $("gen-history-section");
  const list = $("gen-history-list");
  const clearBtn = $("clear-history-btn");
  // Previous takes = all entries after the latest one (index 0 is shown in Latest Take)
  const previous = genHistory.slice(1);
  if (!previous.length) {
    section.classList.add("hidden");
    clearBtn.classList.add("hidden");
    list.innerHTML = "";
    return;
  }
  section.classList.remove("hidden");
  clearBtn.classList.remove("hidden");
  list.innerHTML = "";
  previous.forEach((item, idx) => {
    const historyIndex = idx + 1;
    const takeNum = genHistory.length - 1 - idx;
    const div = document.createElement("div");
    div.className = "list-item";
    const timeStr = item.elapsed_sec != null ? formatDuration(item.elapsed_sec) : "N/A";
    const dlLinks = Object.entries(item.urls)
      .map(([fn, u]) => `<a class="btn secondary small" href="${u}" download="${fn}">${fn.split(".").pop().toUpperCase()}</a>`)
      .join("");
    div.innerHTML = `
      <div class="list-item-top">
        <strong>Take #${takeNum}: ${escapeHtml(item.primary_file)}</strong>
        <div class="row">
          ${dlLinks}
          <button class="btn danger small del-take-btn">Delete</button>
        </div>
      </div>
      <div class="tag-row">
        <span class="tag">Engine: ${escapeHtml(item.engine || "xtts-v2")}</span>
        <span class="tag">Profile: ${escapeHtml(item.profile)}</span>
        <span class="tag">Speed: ${item.speed}x</span>
        <span class="tag">Tone Var: ${item.temperature}</span>
        <span class="tag">Rep: ${item.repetition_penalty}</span>
        <span class="tag">Pitch: ${item.pitch} st</span>
        <span class="tag">Audio: ${item.duration_sec}s</span>
        <span class="tag">Time: ${timeStr}</span>
      </div>
      <div class="muted small">${escapeHtml(item.textPreview)}</div>
      <audio controls src="${item.urls[item.primary_file]}?t=${item.ts}"></audio>
    `;
    div.querySelector(".del-take-btn").onclick = () => deleteHistoryTake(historyIndex);
    list.appendChild(div);
  });
}

$("clear-history-btn").addEventListener("click", () => {
  genHistory = genHistory.slice(0, 1);
  localStorage.setItem("vc_gen_history", JSON.stringify(genHistory));
  renderGenHistory();
  showToast("Cleared previous comparison takes.");
});

let genAbortController = null;
let batchAbortController = null;

$("stop-generate-btn").addEventListener("click", async () => {
  if (genAbortController) genAbortController.abort();
  try {
    await fetch("/api/tts/cancel", { method: "POST" });
  } catch (_) {}
});

$("stop-batch-btn").addEventListener("click", async () => {
  if (batchAbortController) batchAbortController.abort();
  try {
    await fetch("/api/tts/cancel", { method: "POST" });
  } catch (_) {}
});

// Generate Single Voice Note
$("generate-btn").addEventListener("click", async () => {
  const engineName = $("gen-engine-select").value;
  const profile = $("gen-profile-select").value;
  const text = $("gen-text").value.trim();
  if (!profile) return showToast("Learn or select a voice profile first.", true);
  if (!text) return showToast("Enter text to synthesize.", true);

  const speed = parseFloat($("gen-speed").value);
  const temperature = parseFloat($("gen-temp").value);
  const repetition_penalty = parseFloat($("gen-rep").value);
  const pitch_semitones = parseFloat($("gen-pitch").value);
  const nfe_step = parseInt($("gen-nfe-step").value, 10) || 24;
  const ref_text = $("gen-ref-text").value.trim();

  const btn = $("generate-btn");
  const stopBtn = $("stop-generate-btn");
  btn.disabled = true;
  btn.textContent = "Generating Voice Note...";
  stopBtn.classList.remove("hidden");
  genAbortController = new AbortController();

  const initialMsg =
    engineName === "f5-tts"
      ? f5Loaded
        ? `F5-TTS synthesizing (NFE ${nfe_step})...`
        : f5Cached
          ? "Loading F5-TTS from local cache..."
          : "Downloading & loading F5-TTS model..."
      : engineName === "qwen3-tts"
        ? qwen3Loaded
          ? "Qwen3-TTS synthesizing speech..."
          : qwen3Cached
            ? "Loading Qwen3-TTS from local cache..."
            : "Downloading & loading Qwen3-TTS 0.6B model..."
        : xttsLoaded
          ? "XTTS-v2 synthesizing speech..."
          : xttsCached
            ? "Loading XTTS-v2 from local cache..."
            : "Downloading & loading XTTS-v2 model...";
  const tracker = startProgress("gen", initialMsg, true);
  try {
    const res = await api("/api/tts/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: genAbortController.signal,
      body: JSON.stringify({
        text,
        profile_name: profile,
        engine: engineName,
        ref_text,
        nfe_step,
        output_name: $("gen-filename").value.trim(),
        language: $("gen-language-select").value,
        speed,
        temperature,
        repetition_penalty,
        pause_between_sentences: parseFloat($("gen-pause").value),
        pitch_semitones,
        output_format: $("gen-format").value,
      }),
    });
    finishProgress("gen", tracker, `Done in ${formatDuration(res.elapsed_sec)} (${res.duration_sec}s audio)`);
    const entry = {
      primary_file: res.primary_file,
      urls: res.urls,
      engine: res.engine || engineName,
      profile,
      speed: speed.toFixed(2),
      temperature: temperature.toFixed(2),
      repetition_penalty: repetition_penalty.toFixed(1),
      pitch: pitch_semitones.toFixed(1),
      duration_sec: res.duration_sec,
      elapsed_sec: res.elapsed_sec,
      textPreview: text.length > 90 ? `${text.slice(0, 90)}...` : text,
      ts: Date.now(),
    };
    genHistory.unshift(entry);
    genHistory = genHistory.slice(0, 20);
    localStorage.setItem("vc_gen_history", JSON.stringify(genHistory));
    showLatestTake(entry, genHistory.length);
    renderGenHistory();

    await refreshOutputs();
    await refreshStatus();
    showToast(`Generated ${res.primary_file}`);
  } catch (err) {
    if (err.name === "AbortError") {
      finishProgress("gen", tracker, "Generation stopped", true);
      showToast("Generation stopped.");
    } else {
      finishProgress("gen", tracker, "Generation failed", true);
      showToast(err.message, true);
    }
  } finally {
    genAbortController = null;
    stopBtn.classList.add("hidden");
    btn.disabled = false;
    btn.textContent = "Generate Voice Note";
  }
});

// Batch Generation
$("batch-run-btn").addEventListener("click", async () => {
  const profile = $("batch-profile-select").value;
  const lines = $("batch-lines").value.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!profile) return showToast("Select a voice profile first.", true);
  if (!lines.length) return showToast("Enter at least one line.", true);

  const btn = $("batch-run-btn");
  const stopBtn = $("stop-batch-btn");
  btn.disabled = true;
  btn.textContent = `Generating ${lines.length} clips...`;
  stopBtn.classList.remove("hidden");
  batchAbortController = new AbortController();
  const tracker = startProgress("batch", `Synthesizing ${lines.length} batch clips...`);
  try {
    const res = await api("/api/tts/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: batchAbortController.signal,
      body: JSON.stringify({
        lines,
        profile_name: profile,
        prefix: $("batch-prefix").value || "script_clip",
        language: $("gen-language-select").value || "en",
        speed: parseFloat($("gen-speed").value),
        temperature: parseFloat($("gen-temp").value),
        repetition_penalty: parseFloat($("gen-rep").value),
        output_format: "mp3",
      }),
    });
    finishProgress("batch", tracker, `Completed ${res.count} clips`);
    lastBatchFiles = res.items.map((i) => i.primary_file);
    $("batch-zip-btn").classList.remove("hidden");
    const box = $("batch-results");
    box.innerHTML = "";
    res.items.forEach((it) => {
      const div = document.createElement("div");
      div.className = "list-item";
      div.innerHTML = `
        <div class="list-item-top">
          <strong>${it.primary_file}</strong>
          <span class="muted small">${it.duration_sec}s (gen ${it.elapsed_sec}s)</span>
        </div>
        <div class="muted small">${it.text}</div>
        <audio controls src="${it.urls[it.primary_file]}?t=${Date.now()}"></audio>
      `;
      box.appendChild(div);
    });
    await refreshOutputs();
    showToast(`Batch complete: ${res.count} clips generated.`);
  } catch (err) {
    if (err.name === "AbortError") {
      finishProgress("batch", tracker, "Batch stopped", true);
      showToast("Batch generation stopped.");
    } else {
      finishProgress("batch", tracker, "Batch failed", true);
      showToast(err.message, true);
    }
  } finally {
    batchAbortController = null;
    stopBtn.classList.add("hidden");
    btn.disabled = false;
    btn.textContent = "Generate Batch";
  }
});

$("batch-zip-btn").addEventListener("click", async () => {
  if (!lastBatchFiles.length) return;
  const res = await fetch("/api/outputs/zip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(lastBatchFiles),
  });
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "voice_notes_batch.zip";
  a.click();
});

async function refreshOutputs() {
  const files = await api("/api/outputs");
  const existingNames = new Set(files.map((f) => f.name));
  const pruned = genHistory.filter((item) => existingNames.has(item.primary_file));
  if (pruned.length !== genHistory.length) {
    genHistory = pruned;
    localStorage.setItem("vc_gen_history", JSON.stringify(genHistory));
    if (genHistory.length) {
      showLatestTake(genHistory[0], genHistory.length);
    } else {
      $("gen-result-box").classList.add("hidden");
      $("gen-result-empty").classList.remove("hidden");
    }
    renderGenHistory();
  }
  const box = $("outputs-list");
  box.innerHTML = files.length ? "" : '<div class="muted">No generated voice notes yet.</div>';
  files.forEach((f) => {
    const item = document.createElement("div");
    item.className = "list-item";
    item.innerHTML = `
      <div class="list-item-top">
        <strong>${f.name}</strong>
        <div class="row">
          <a class="btn secondary small" href="${f.url}" download="${f.name}">Download</a>
          <button class="btn danger small del-out-btn">Delete</button>
        </div>
      </div>
      <div class="muted small">${f.size_kb} KB | ${f.modified_at}</div>
      <audio controls src="${f.url}?t=${Date.now()}"></audio>
    `;
    item.querySelector(".del-out-btn").onclick = async () => {
      await api(`/api/outputs/${encodeURIComponent(f.name)}`, { method: "DELETE" });
      await refreshOutputs();
    };
    box.appendChild(item);
  });
}

$("refresh-outputs-btn").addEventListener("click", refreshOutputs);

// Initial boot
(async function init() {
  upgradeAllAudioPlayers();
  await refreshStatus();
  await refreshRawFiles();
  await refreshCleanedFiles();
  await refreshProfiles();
  await refreshOutputs();
  if (genHistory.length) {
    showLatestTake(genHistory[0], genHistory.length);
    renderGenHistory();
  }
  updateOutputFilenamePreview();
})();
