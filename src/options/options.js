const FIELDS = [
  "engine",
  "targetLang",
  "style",
  "preserveTechTerms",
  "hoverOriginal",
  "autoFallbackGoogle",
  "geminiApiKey",
  "geminiModel",
  "openaiBaseUrl",
  "openaiApiKey",
  "openaiModel",
  "deeplApiKey",
  "deeplIsFree",
  "glossary"
];

const statusMsg = document.getElementById("statusMsg");
const testResult = document.getElementById("testResult");

function showStatus(msg, isError = false) {
  statusMsg.textContent = msg;
  statusMsg.className = `status ${isError ? "error" : "success"}`;
}

function readForm() {
  const data = {};
  for (const id of FIELDS) {
    const el = document.getElementById(id);
    data[id] = el.type === "checkbox" ? el.checked : el.value.trim();
  }
  data.targetLang = data.targetLang || "id";
  data.geminiModel = data.geminiModel || "gemini-3.5-flash-lite";
  data.openaiBaseUrl = data.openaiBaseUrl || "https://api.openai.com/v1";
  data.openaiModel = data.openaiModel || "gpt-4o-mini";
  return data;
}

async function loadOptions() {
  const res = await chrome.runtime.sendMessage({ action: "get_settings" });
  if (!res?.ok) return;
  const s = res.settings;
  for (const id of FIELDS) {
    const el = document.getElementById(id);
    if (el.type === "checkbox") {
      el.checked = Boolean(s[id]);
    } else {
      el.value = s[id] ?? "";
    }
  }
}

document.getElementById("btnSave").addEventListener("click", async () => {
  const existingRes = await chrome.runtime.sendMessage({ action: "get_settings" });
  const merged = { ...(existingRes?.settings || {}), ...readForm() };
  await chrome.storage.local.set({ settings: merged });
  showStatus("Pengaturan berhasil disimpan.");
});

document.getElementById("btnTest").addEventListener("click", async () => {
  const formSettings = readForm();
  const sample = [
    "In Linux, a [[0]]daemon[[/0]] is a background process that runs without direct user interaction; use {{C0}} to inspect its status."
  ];

  testResult.className = "test-box";
  testResult.textContent = "Menguji terjemahan...";

  const res = await chrome.runtime.sendMessage({
    action: "translate_batch",
    texts: sample,
    overrideSettings: formSettings
  });

  if (res?.ok) {
    testResult.textContent =
      `Sumber:\n${sample[0]}\n\nHasil (${formSettings.engine}):\n${res.translations[0]}`;
    showStatus("Koneksi dan terjemahan berhasil!");
  } else {
    testResult.className = "test-box hidden";
    showStatus(`Uji coba gagal: ${res?.error || "Kesalahan tidak diketahui"}`, true);
  }
});

document.getElementById("btnClearCache").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ action: "clear_cache" });
  showStatus("Cache terjemahan berhasil dibersihkan.");
});

loadOptions();
