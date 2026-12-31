const ENGINE_LABELS = {
  gemini: "Gemini AI",
  openai: "OpenAI API",
  deepl: "DeepL",
  google: "Google Gratis"
};

const engineBadge = document.getElementById("engineBadge");
const engineSelect = document.getElementById("engineSelect");
const styleSelect = document.getElementById("styleSelect");
const preserveTechCheck = document.getElementById("preserveTechCheck");
const hoverOriginalCheck = document.getElementById("hoverOriginalCheck");
const autoTranslateCheck = document.getElementById("autoTranslateCheck");
const btnTranslate = document.getElementById("btnTranslate");
const btnRestore = document.getElementById("btnRestore");
const btnOptions = document.getElementById("btnOptions");
const statusBox = document.getElementById("statusBox");
const tipBox = document.getElementById("tipBox");

let currentSettings = {};
let activeTabId = null;
let totalTranslatedAcrossFrames = 0;
let anyFallbackUsed = false;
let anyProgressReceived = false;

function showStatus(msg, type = "info") {
  statusBox.textContent = msg;
  statusBox.className = `status ${type}`;
}

async function loadSettings() {
  const res = await chrome.runtime.sendMessage({ action: "get_settings" });
  if (res?.ok) {
    currentSettings = res.settings;
    engineSelect.value = currentSettings.engine;
    styleSelect.value = currentSettings.style;
    preserveTechCheck.checked = Boolean(currentSettings.preserveTechTerms);
    hoverOriginalCheck.checked = currentSettings.hoverOriginal !== false;
    autoTranslateCheck.checked = Boolean(currentSettings.autoTranslate);
    updateUIState();
  }
}

function updateUIState() {
  const engine = engineSelect.value;
  engineBadge.textContent = ENGINE_LABELS[engine] || engine;
  const needsGeminiTip = engine === "google" && !currentSettings.geminiApiKey;
  tipBox.classList.toggle("hidden", !needsGeminiTip);
}

async function savePartialSettings(patch) {
  currentSettings = { ...currentSettings, ...patch };
  await chrome.storage.local.set({ settings: currentSettings });
  updateUIState();
}

engineSelect.addEventListener("change", () => savePartialSettings({ engine: engineSelect.value }));
styleSelect.addEventListener("change", () => savePartialSettings({ style: styleSelect.value }));
preserveTechCheck.addEventListener("change", () => savePartialSettings({ preserveTechTerms: preserveTechCheck.checked }));

hoverOriginalCheck.addEventListener("change", async () => {
  const enabled = hoverOriginalCheck.checked;
  await savePartialSettings({ hoverOriginal: enabled });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    chrome.tabs.sendMessage(tab.id, { action: "set_hover_original", enabled }).catch(() => {});
  }
});

autoTranslateCheck.addEventListener("change", async () => {
  const enabled = autoTranslateCheck.checked;
  await savePartialSettings({ autoTranslate: enabled });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    chrome.tabs.sendMessage(tab.id, { action: "set_auto_observe", enabled }).catch(() => {});
  }
});

// Dengarkan progres dari seluruh iframe di tab aktif
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.action !== "frame_progress") return;
  if (activeTabId && sender.tab?.id !== activeTabId) return;

  anyProgressReceived = true;
  if (msg.status === "error") {
    showStatus(`Gagal pada salah satu frame: ${msg.error}`, "error");
    btnTranslate.disabled = false;
  } else if (msg.status === "progress") {
    if (msg.fallbackUsed) anyFallbackUsed = true;
    showStatus(`Menerjemahkan... (${msg.count}/${msg.total} blok pada frame aktif)`, "info");
  } else if (msg.status === "done") {
    totalTranslatedAcrossFrames += msg.count || 0;
    if (msg.fallbackUsed) anyFallbackUsed = true;
    const suffix = anyFallbackUsed ? " (sebagian memakai Google fallback karena kuota AI habis)" : "";
    showStatus(`Selesai! ${totalTranslatedAcrossFrames} blok teks diterjemahkan${suffix}.`, "success");
    btnTranslate.disabled = false;
  }
});

btnTranslate.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  activeTabId = tab.id;
  totalTranslatedAcrossFrames = 0;
  anyFallbackUsed = false;
  anyProgressReceived = false;
  btnTranslate.disabled = true;
  showStatus("Menerjemahkan halaman dan seluruh iframe...", "info");

  try {
    const res = await chrome.tabs.sendMessage(tab.id, {
      action: "translate_frame",
      autoObserve: autoTranslateCheck.checked
    });

    // Jika top frame selesai tanpa blok dan belum ada frame lain yang melapor
    if (res?.ok && totalTranslatedAcrossFrames === 0 && (res.count || 0) === 0) {
      setTimeout(() => {
        if (!anyProgressReceived && totalTranslatedAcrossFrames === 0 && btnTranslate.disabled) {
          showStatus("Tidak ada teks baru untuk diterjemahkan (atau seluruh frame sudah diterjemahkan).", "success");
          btnTranslate.disabled = false;
        }
      }, 1500);
    } else if (!res?.ok) {
      showStatus(`Gagal: ${res?.error || "Muat ulang halaman (Ctrl+R) lalu coba lagi."}`, "error");
      btnTranslate.disabled = false;
    }
  } catch {
    showStatus("Skrip belum aktif di tab ini. Tekan Ctrl+R untuk memuat ulang halaman, lalu coba lagi.", "error");
    btnTranslate.disabled = false;
  }
});

btnRestore.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  try {
    await chrome.tabs.sendMessage(tab.id, { action: "restore_original" });
    await chrome.runtime.sendMessage({ action: "set_badge", tabId: tab.id, text: "" });
    showStatus("Teks asli berhasil dikembalikan.", "success");
  } catch {
    showStatus("Tidak dapat mengembalikan teks pada tab ini.", "error");
  }
});

btnOptions.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

loadSettings();
