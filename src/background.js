const DEFAULT_SETTINGS = {
  engine: "google", // "gemini" | "openai" | "deepl" | "google"
  targetLang: "id",
  style: "book", // "book" | "technical" | "casual"
  preserveTechTerms: true,
  autoTranslate: false,
  autoFallbackGoogle: true,
  hoverOriginal: true,
  glossary: "",
  geminiApiKey: "",
  geminiModel: "gemini-3.5-flash-lite",
  openaiApiKey: "",
  openaiBaseUrl: "https://api.openai.com/v1",
  openaiModel: "gpt-4o-mini",
  deeplApiKey: "",
  deeplIsFree: true
};

const CACHE_KEY = "translation_cache_v1";
const MAX_CACHE_ENTRIES = 800;
const memoryCache = new Map();
let cacheLoaded = false;

// Antrean global agar banyak iframe tidak menembak API bersamaan (hindari 429 RPM)
let apiQueue = Promise.resolve();
let lastApiCallAt = 0;
const MIN_API_INTERVAL_MS = 350;

function enqueueApiCall(fn) {
  const run = apiQueue.then(async () => {
    const elapsed = Date.now() - lastApiCallAt;
    if (elapsed < MIN_API_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, MIN_API_INTERVAL_MS - elapsed));
    }
    lastApiCallAt = Date.now();
    return fn();
  });
  apiQueue = run.catch(() => {});
  return run;
}

function simpleHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

async function getSettings() {
  const stored = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
}

async function loadCache() {
  if (cacheLoaded) return;
  const data = await chrome.storage.local.get(CACHE_KEY);
  const entries = data[CACHE_KEY] || [];
  for (const [k, v] of entries) {
    memoryCache.set(k, v);
  }
  cacheLoaded = true;
}

let cacheSaveTimer = null;
function scheduleCacheSave() {
  if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
  cacheSaveTimer = setTimeout(async () => {
    const entries = Array.from(memoryCache.entries()).slice(-MAX_CACHE_ENTRIES);
    await chrome.storage.local.set({ [CACHE_KEY]: entries });
  }, 1200);
}

function makeCacheKey(text, settings) {
  const glossaryHash = simpleHash(settings.glossary || "");
  return `${settings.engine}:${settings.targetLang}:${settings.style}:${settings.preserveTechTerms}:${glossaryHash}:${text}`;
}

function buildSystemPrompt(settings, pageTitle = "") {
  const styleDesc = {
    book: "Gaya bahasa buku teks akademik/penerbit profesional: baku (KBBI & EYD V), kalimat efektif, mengalir alami, jelas, dan mudah dipelajari tanpa kesan kaku.",
    technical: "Gaya dokumentasi teknis resmi: ringkas, lugas, presisi tinggi, konsisten secara terminologi.",
    casual: "Gaya penjelasan pengajar yang ramah, komunikatif, namun tetap akurat dan tidak mengubah fakta."
  }[settings.style] || "Gaya bahasa buku teks akademik profesional.";

  const techRule = settings.preserveTechTerms
    ? "Pertahankan istilah teknis komputasi/rekayasa yang sudah lazim digunakan dalam literatur teknis Indonesia (misalnya: kernel, container, daemon, shell, pipe, thread, repository, endpoint, flag, namespace, mount, commit, cluster, pod, image) apabila menerjemahkannya justru terasa janggal atau ambigu."
    : "Terjemahkan istilah ke padanan Bahasa Indonesia yang paling baku dan mudah dipahami.";

  const topicRule = pageTitle
    ? `Konteks topik halaman/modul saat ini: "${pageTitle}". Gunakan konteks ini agar pemilihan istilah dan diksi sangat tepat.`
    : "";

  const glossaryRule = settings.glossary && settings.glossary.trim()
    ? `\nGlosarium wajib (ikuti aturan istilah berikut secara konsisten):\n${settings.glossary.trim()}`
    : "";

  return [
    `Anda adalah penerjemah ahli buku teks dan materi pembelajaran ke Bahasa Indonesia (${settings.targetLang}).`,
    styleDesc,
    topicRule,
    "Aturan wajib:",
    "1. Terjemahkan makna dan konteks kalimat secara utuh agar tidak terjadi kejanggalan informasi. Jangan menambah atau menghilangkan fakta.",
    "2. JANGAN mengubah, menerjemahkan, atau menghapus penanda format seperti [[0]]...[[/0]] maupun token kode seperti {{C0}}, {{C1}}. Posisikan penanda [[n]]...[[/n]] dan {{Cn}} di tempat yang paling alami menurut tata bahasa Indonesia.",
    `3. ${techRule}`,
    "4. Kembalikan HANYA JSON array berisi string hasil terjemahan dengan jumlah elemen dan urutan yang SAMA PERSIS dengan array input.",
    glossaryRule
  ].filter(Boolean).join("\n");
}

function extractJsonArray(rawText, expectedLength) {
  let cleaned = rawText.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  const parsed = JSON.parse(cleaned);
  const arr = Array.isArray(parsed) ? parsed : parsed?.translations;
  if (!Array.isArray(arr) || arr.length !== expectedLength) {
    throw new Error(`Jumlah hasil terjemahan tidak sesuai (diharapkan ${expectedLength}, didapat ${Array.isArray(arr) ? arr.length : "bukan array"})`);
  }
  return arr.map((item) => (typeof item === "string" ? item : String(item ?? "")));
}

async function translateWithGeminiRaw(texts, settings, pageTitle) {
  if (!settings.geminiApiKey) {
    throw new Error("API Key Gemini belum diisi di Pengaturan.");
  }
  const model = settings.geminiModel || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.geminiApiKey)}`;

  const payload = {
    systemInstruction: {
      parts: [{ text: buildSystemPrompt(settings, pageTitle) }]
    },
    contents: [
      {
        role: "user",
        parts: [{ text: JSON.stringify(texts) }]
      }
    ],
    generationConfig: {
      temperature: 0.15,
      responseMimeType: "application/json"
    }
  };

  const res = await enqueueApiCall(() =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
  );

  if (!res.ok) {
    const errBody = await res.text();
    const err = new Error(`Gemini API error (${res.status}): ${errBody.slice(0, 220)}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error("Respons Gemini kosong.");
  }
  return extractJsonArray(rawText, texts.length);
}

async function translateWithOpenAIRaw(texts, settings, pageTitle) {
  if (!settings.openaiApiKey && !settings.openaiBaseUrl.includes("localhost") && !settings.openaiBaseUrl.includes("127.0.0.1")) {
    throw new Error("API Key OpenAI-Compatible belum diisi di Pengaturan.");
  }
  const baseUrl = (settings.openaiBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = settings.openaiModel || "gpt-4o-mini";

  const headers = { "Content-Type": "application/json" };
  if (settings.openaiApiKey) {
    headers["Authorization"] = `Bearer ${settings.openaiApiKey}`;
  }

  const res = await enqueueApiCall(() =>
    fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.15,
        messages: [
          { role: "system", content: buildSystemPrompt(settings, pageTitle) },
          { role: "user", content: JSON.stringify(texts) }
        ]
      })
    })
  );

  if (!res.ok) {
    const errBody = await res.text();
    const err = new Error(`OpenAI-compatible API error (${res.status}): ${errBody.slice(0, 220)}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const rawText = data?.choices?.[0]?.message?.content;
  if (!rawText) {
    throw new Error("Respons API kosong.");
  }
  return extractJsonArray(rawText, texts.length);
}

async function translateLLMWithSplitRetry(rawFn, texts, settings, pageTitle) {
  try {
    return await rawFn(texts, settings, pageTitle);
  } catch (err) {
    // Jangan pecah batch jika error autentikasi atau kuota (401/403/429)
    if (err.status === 401 || err.status === 403 || err.status === 429 || texts.length <= 1) {
      throw err;
    }
    // Pecah batch menjadi dua bagian jika JSON terpotong atau panjang tidak cocok
    const mid = Math.ceil(texts.length / 2);
    const left = await translateLLMWithSplitRetry(rawFn, texts.slice(0, mid), settings, pageTitle);
    const right = await translateLLMWithSplitRetry(rawFn, texts.slice(mid), settings, pageTitle);
    return [...left, ...right];
  }
}

function encodeTokensToXml(text) {
  return text
    .replace(/\{\{(C\d+)\}\}/g, '<x id="$1"/>')
    .replace(/\[\[(\d+)\]\]/g, "<t$1>")
    .replace(/\[\[\/(\d+)\]\]/g, "</t$1>");
}

function decodeXmlToTokens(text) {
  return text
    .replace(/<x id="(C\d+)"\s*\/>/g, "{{$1}}")
    .replace(/<t(\d+)>/g, "[[$1]]")
    .replace(/<\/t(\d+)>/g, "[[/$1]]");
}

async function translateWithDeepL(texts, settings) {
  if (!settings.deeplApiKey) {
    throw new Error("API Key DeepL belum diisi di Pengaturan.");
  }
  const host = settings.deeplIsFree ? "api-free.deepl.com" : "api.deepl.com";
  const url = `https://${host}/v2/translate`;

  const xmlTexts = texts.map(encodeTokensToXml);
  const res = await enqueueApiCall(() =>
    fetch(url, {
      method: "POST",
      headers: {
        "Authorization": `DeepL-Auth-Key ${settings.deeplApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        text: xmlTexts,
        target_lang: settings.targetLang.toUpperCase(),
        tag_handling: "xml",
        ignore_tags: ["x"]
      })
    })
  );

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`DeepL API error (${res.status}): ${errBody.slice(0, 220)}`);
  }

  const data = await res.json();
  return (data.translations || []).map((t) => decodeXmlToTokens(t.text));
}

async function fetchGoogleSingle(text, targetLang, attempt = 0) {
  const protectedText = text
    .replace(/\{\{(C\d+)\}\}/g, "ZXC$1ZXC")
    .replace(/\[\[(\d+)\]\]/g, "ZXT$1ZXT")
    .replace(/\[\[\/(\d+)\]\]/g, "ZXE$1ZXE");

  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=` +
    encodeURIComponent(protectedText);

  const res = await fetch(url);
  if (res.status === 429 && attempt < 2) {
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    return fetchGoogleSingle(text, targetLang, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`Google Translate error (${res.status})`);
  }
  const data = await res.json();
  const translated = (data?.[0] || []).map((item) => item[0]).join("");
  return translated
    .replace(/ZXC\s*(C\d+)\s*ZXC/gi, "{{$1}}")
    .replace(/ZXT\s*(\d+)\s*ZXT/gi, "[[$1]]")
    .replace(/ZXE\s*(\d+)\s*ZXE/gi, "[[/$1]]");
}

async function translateWithGoogle(texts, settings) {
  const results = [];
  for (const text of texts) {
    results.push(await fetchGoogleSingle(text, settings.targetLang));
  }
  return results;
}

async function translateBatch(texts, overrideSettings = null, pageTitle = "") {
  await loadCache();
  const settings = overrideSettings ? { ...(await getSettings()), ...overrideSettings } : await getSettings();

  const results = new Array(texts.length);
  const uncachedIndices = [];
  const uncachedTexts = [];

  for (let i = 0; i < texts.length; i++) {
    const key = makeCacheKey(texts[i], settings);
    if (memoryCache.has(key)) {
      results[i] = memoryCache.get(key);
    } else {
      uncachedIndices.push(i);
      uncachedTexts.push(texts[i]);
    }
  }

  let fallbackUsed = false;

  if (uncachedTexts.length > 0) {
    let translatedBatch;
    try {
      if (settings.engine === "gemini") {
        translatedBatch = await translateLLMWithSplitRetry(translateWithGeminiRaw, uncachedTexts, settings, pageTitle);
      } else if (settings.engine === "openai") {
        translatedBatch = await translateLLMWithSplitRetry(translateWithOpenAIRaw, uncachedTexts, settings, pageTitle);
      } else if (settings.engine === "deepl") {
        translatedBatch = await translateWithDeepL(uncachedTexts, settings);
      } else {
        translatedBatch = await translateWithGoogle(uncachedTexts, settings);
      }
    } catch (err) {
      if (settings.engine !== "google" && settings.autoFallbackGoogle && err.status === 429) {
        translatedBatch = await translateWithGoogle(uncachedTexts, settings);
        fallbackUsed = true;
      } else {
        throw err;
      }
    }

    for (let j = 0; j < uncachedIndices.length; j++) {
      const idx = uncachedIndices[j];
      const translated = translatedBatch[j] ?? texts[idx];
      results[idx] = translated;
      if (!fallbackUsed) {
        const key = makeCacheKey(texts[idx], settings);
        memoryCache.set(key, translated);
      }
    }
    if (!fallbackUsed) scheduleCacheSave();
  }

  return { translations: results, fallbackUsed };
}

async function setBadge(tabId, text, color) {
  if (!tabId) return;
  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (color) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color });
    }
  } catch {
    // Tab mungkin sudah ditutup
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "translate-selection",
    title: "Terjemahkan Teks Terpilih (BukuTranslate)",
    contexts: ["selection"]
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "translate-selection" && info.selectionText && tab?.id) {
    try {
      const { translations } = await translateBatch([info.selectionText.trim()], null, tab.title || "");
      chrome.tabs.sendMessage(tab.id, {
        action: "show_selection_translation",
        original: info.selectionText.trim(),
        translated: translations[0]
      });
    } catch (err) {
      chrome.tabs.sendMessage(tab.id, {
        action: "show_selection_translation",
        original: info.selectionText.trim(),
        error: err.message
      });
    }
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-translate") {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      chrome.tabs.sendMessage(tab.id, { action: "toggle_translate" });
    }
  }
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "translate_batch") {
    const tabId = sender.tab?.id;
    if (tabId) setBadge(tabId, "...", "#2563eb");

    translateBatch(request.texts, request.overrideSettings, request.pageTitle || sender.tab?.title || "")
      .then(({ translations, fallbackUsed }) => {
        if (tabId) setBadge(tabId, fallbackUsed ? "FB" : "ID", fallbackUsed ? "#d97706" : "#16a34a");
        sendResponse({ ok: true, translations, fallbackUsed });
      })
      .catch((err) => {
        if (tabId) setBadge(tabId, "!", "#dc2626");
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (request.action === "get_settings") {
    getSettings().then((settings) => sendResponse({ ok: true, settings }));
    return true;
  }

  if (request.action === "clear_cache") {
    memoryCache.clear();
    chrome.storage.local.remove(CACHE_KEY).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (request.action === "set_badge") {
    const tabId = request.tabId || sender.tab?.id;
    setBadge(tabId, request.text || "", request.color || "#16a34a").then(() => sendResponse({ ok: true }));
    return true;
  }
});
