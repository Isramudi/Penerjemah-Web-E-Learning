(() => {
  if (window.__bukuTranslateInitialized) return;
  window.__bukuTranslateInitialized = true;

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT",
    "MATH", "CANVAS", "VIDEO", "AUDIO", "IFRAME", "OBJECT", "EMBED",
    "PATH", "CIRCLE", "RECT", "LINE", "POLYLINE", "POLYGON", "ELLIPSE",
    "DEFS", "CLIPPATH", "MASK", "USE", "SYMBOL", "MARKER",
    "LINEARGRADIENT", "RADIALGRADIENT", "FILTER", "STOP", "FEGAUSSIANBLUR"
  ]);

  const OPAQUE_INLINE_TAGS = new Set(["CODE", "PRE", "KBD", "SAMP", "VAR"]);

  const BLOCK_TAGS = new Set([
    "P", "H1", "H2", "H3", "H4", "H5", "H6",
    "LI", "DT", "DD", "TD", "TH", "BLOCKQUOTE",
    "FIGCAPTION", "CAPTION", "LABEL", "SUMMARY", "LEGEND", "ADDRESS",
    "TEXT" // SVG <text>
  ]);

  const INLINE_TAGS = new Set([
    "A", "ABBR", "B", "BDI", "BDO", "CITE", "DATA", "DEL", "DFN",
    "EM", "I", "INS", "MARK", "Q", "S", "SMALL", "SPAN", "STRONG",
    "SUB", "SUP", "TIME", "U", "TSPAN"
  ]);

  const TRANSLATABLE_ATTRS = ["placeholder", "title", "aria-label", "alt"];

  let translatedBlocks = new WeakSet();
  let translatedAttrs = new WeakMap(); // Element -> Set(attr)
  let originalNodeValues = new WeakMap();
  const originalAttrValues = new Map();
  const modifiedNodes = new Set();
  const insertedNodes = new Set();
  let blockOriginalMap = new WeakMap(); // Element -> original plain text for hover
  let visibilityCache = new WeakMap();

  let isTranslated = false;
  let isTranslating = false;
  let hoverEnabled = true;
  let autoObserver = null;
  let observerTimer = null;
  let hoverTimer = null;
  let currentHoverEl = null;

  function isHiddenElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (visibilityCache.has(el)) return visibilityCache.get(el);

    let hidden = false;
    if (el.getAttribute("aria-hidden") === "true" || el.hidden) {
      hidden = true;
    } else if (typeof el.checkVisibility === "function") {
      hidden = !el.checkVisibility({ checkVisibilityCSS: true });
    } else {
      try {
        const style = window.getComputedStyle(el);
        hidden = style.display === "none" || style.visibility === "hidden";
      } catch {
        hidden = false;
      }
    }

    visibilityCache.set(el, hidden);
    return hidden;
  }

  function isSkippedElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    const tag = el.tagName.toUpperCase();
    if (SKIP_TAGS.has(tag)) return true;
    if (el.id === "bukutranslate-tooltip-host" || el.id === "bukutranslate-hover-host") return true;
    if (el.isContentEditable) return true;
    if (isHiddenElement(el)) return true;
    return false;
  }

  function hasBlockChild(el) {
    for (const child of el.children) {
      const tag = child.tagName.toUpperCase();
      if (BLOCK_TAGS.has(tag)) return true;
      if (tag === "DIV" || tag === "SECTION" || tag === "ARTICLE") return true;
      if (hasBlockChild(child)) return true;
    }
    return false;
  }

  function hasDirectOrInlineText(el) {
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && child.nodeValue.trim().length > 1) {
        return true;
      }
      if (
        child.nodeType === Node.ELEMENT_NODE &&
        !isSkippedElement(child) &&
        !OPAQUE_INLINE_TAGS.has(child.tagName.toUpperCase()) &&
        INLINE_TAGS.has(child.tagName.toUpperCase()) &&
        hasDirectOrInlineText(child)
      ) {
        return true;
      }
    }
    return false;
  }

  function collectTargets(root) {
    const blocks = [];
    const orphanTextNodes = [];
    const attrTargets = [];

    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (isSkippedElement(node)) return;

        // Kumpulkan atribut yang terlihat (placeholder, title, aria-label, alt)
        for (const attr of TRANSLATABLE_ATTRS) {
          const val = node.getAttribute(attr);
          if (val && val.trim().length >= 2 && /[a-zA-Z]/.test(val)) {
            let doneSet = translatedAttrs.get(node);
            if (!doneSet || !doneSet.has(attr)) {
              attrTargets.push({ el: node, attr, text: val.trim() });
            }
          }
        }

        if (node.shadowRoot) {
          walk(node.shadowRoot);
        }

        const tag = node.tagName.toUpperCase();
        if (BLOCK_TAGS.has(tag)) {
          if (!hasBlockChild(node) && hasDirectOrInlineText(node) && !translatedBlocks.has(node)) {
            blocks.push(node);
            return;
          }
        } else if (!INLINE_TAGS.has(tag) && !OPAQUE_INLINE_TAGS.has(tag)) {
          if (!hasBlockChild(node) && hasDirectOrInlineText(node) && !translatedBlocks.has(node)) {
            blocks.push(node);
            return;
          }
        }

        // Mixed content: container punya child block, tapi juga punya text node langsung
        for (const child of node.childNodes) {
          if (
            child.nodeType === Node.TEXT_NODE &&
            child.nodeValue.trim().length >= 2 &&
            /[a-zA-Z]/.test(child.nodeValue) &&
            !originalNodeValues.has(child)
          ) {
            orphanTextNodes.push(child);
          } else if (child.nodeType === Node.ELEMENT_NODE) {
            walk(child);
          }
        }
        return;
      }

      for (const child of node.childNodes) {
        walk(child);
      }
    };

    walk(root);
    return { blocks, orphanTextNodes, attrTargets };
  }

  function serializeBlock(blockEl) {
    const outerTextNodes = [];
    const inlineSlots = [];
    let codeCount = 0;
    let inlineCount = 0;
    let serialized = "";
    let plainOriginal = "";

    const collectTextNodesOnly = (el, list) => {
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          list.push(child);
        } else if (
          child.nodeType === Node.ELEMENT_NODE &&
          !isSkippedElement(child) &&
          !OPAQUE_INLINE_TAGS.has(child.tagName.toUpperCase())
        ) {
          collectTextNodesOnly(child, list);
        }
      }
    };

    const traverse = (el) => {
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          outerTextNodes.push(child);
          serialized += child.nodeValue;
          plainOriginal += child.nodeValue;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          if (isSkippedElement(child)) continue;
          const tag = child.tagName.toUpperCase();

          if (OPAQUE_INLINE_TAGS.has(tag)) {
            serialized += `{{C${codeCount}}}`;
            plainOriginal += child.textContent;
            codeCount++;
          } else if (INLINE_TAGS.has(tag)) {
            const slotNodes = [];
            collectTextNodesOnly(child, slotNodes);
            const innerText = slotNodes.map((n) => n.nodeValue).join("");
            plainOriginal += innerText;
            if (innerText.trim().length > 0 && slotNodes.length > 0) {
              const id = inlineCount++;
              inlineSlots.push({ id, textNodes: slotNodes });
              serialized += `[[${id}]]${innerText}[[/${id}]]`;
            } else {
              serialized += innerText;
            }
          } else {
            traverse(child);
          }
        }
      }
    };

    traverse(blockEl);
    return {
      el: blockEl,
      text: serialized.replace(/\s+/g, " ").trim(),
      plainOriginal: plainOriginal.replace(/\s+/g, " ").trim(),
      outerTextNodes,
      inlineSlots
    };
  }

  function saveOriginal(node) {
    if (!originalNodeValues.has(node)) {
      originalNodeValues.set(node, node.nodeValue);
    }
    modifiedNodes.add(node);
  }

  function applyTranslationToBlock(blockData, translatedText) {
    if (!translatedText) return;
    const { el, plainOriginal, outerTextNodes, inlineSlots } = blockData;

    blockOriginalMap.set(el, plainOriginal);

    for (const slot of inlineSlots) {
      const regex = new RegExp(`\\[\\[${slot.id}\\]\\]([\\s\\S]*?)\\[\\[\\/${slot.id}\\]\\]`);
      const match = translatedText.match(regex);
      if (match && slot.textNodes.length > 0) {
        saveOriginal(slot.textNodes[0]);
        slot.textNodes[0].nodeValue = match[1];
        for (let i = 1; i < slot.textNodes.length; i++) {
          saveOriginal(slot.textNodes[i]);
          slot.textNodes[i].nodeValue = "";
        }
      }
    }

    const SPLIT_MARKER = "\uE000";
    const outerOnly = translatedText
      .replace(/\[\[(\d+)\]\][\s\S]*?\[\[\/\1\]\]/g, SPLIT_MARKER)
      .replace(/\{\{C\d+\}\}/g, SPLIT_MARKER);

    const segments = outerOnly.split(SPLIT_MARKER);

    let remainingSegments = segments;

    // Tangani kasus kalimat asli diawali <code>/inline tanpa text node di depan,
    // tetapi terjemahan Indonesia memiliki kata pembuka sebelum token pertama.
    if (
      segments.length > outerTextNodes.length &&
      segments[0].trim().length > 0 &&
      el.firstChild &&
      el.firstChild.nodeType === Node.ELEMENT_NODE
    ) {
      const leadingNode = document.createTextNode(segments[0]);
      el.insertBefore(leadingNode, el.firstChild);
      insertedNodes.add(leadingNode);
      remainingSegments = segments.slice(1);
    }

    if (outerTextNodes.length === 0) return;

    if (remainingSegments.length === outerTextNodes.length) {
      for (let i = 0; i < outerTextNodes.length; i++) {
        saveOriginal(outerTextNodes[i]);
        outerTextNodes[i].nodeValue = remainingSegments[i];
      }
    } else {
      for (let i = 0; i < outerTextNodes.length; i++) {
        saveOriginal(outerTextNodes[i]);
        if (i < outerTextNodes.length - 1) {
          outerTextNodes[i].nodeValue = remainingSegments[i] ?? "";
        } else {
          outerTextNodes[i].nodeValue = remainingSegments.slice(i).join(" ");
        }
      }
    }
  }

  function sendMessageAsync(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(res || { ok: false, error: "Tidak ada respons." });
        }
      });
    });
  }

  function notifyProgress(payload) {
    chrome.runtime.sendMessage({ action: "frame_progress", ...payload }).catch(() => {});
  }

  async function translateCurrentFrame() {
    if (!document.body || isTranslating) return { ok: true, count: 0 };
    isTranslating = true;

    try {
      const { blocks, orphanTextNodes, attrTargets } = collectTargets(document.body);
      const items = [];

      for (const el of blocks) {
        const data = serializeBlock(el);
        if (data.text.length >= 2 && /[a-zA-Z]/.test(data.text)) {
          items.push({ kind: "block", el, data });
        } else {
          translatedBlocks.add(el);
        }
      }

      for (const node of orphanTextNodes) {
        items.push({ kind: "orphan", node, text: node.nodeValue.trim() });
      }

      for (const attrItem of attrTargets) {
        items.push({ kind: "attr", ...attrItem });
      }

      if (items.length === 0) {
        isTranslated = true;
        return { ok: true, count: 0 };
      }

      const BATCH_SIZE = 10;
      let translatedCount = 0;
      let fallbackUsed = false;
      const pageTitle = document.title || "";

      for (let i = 0; i < items.length; i += BATCH_SIZE) {
        const batch = items.slice(i, i + BATCH_SIZE);
        const texts = batch.map((it) => (it.kind === "block" ? it.data.text : it.text));

        const res = await sendMessageAsync({
          action: "translate_batch",
          texts,
          pageTitle
        });

        if (!res.ok) {
          notifyProgress({ status: "error", error: res.error, count: translatedCount });
          return { ok: false, error: res.error, count: translatedCount };
        }

        if (res.fallbackUsed) fallbackUsed = true;

        for (let j = 0; j < batch.length; j++) {
          const item = batch[j];
          const translated = res.translations[j];
          if (item.kind === "block") {
            applyTranslationToBlock(item.data, translated);
            translatedBlocks.add(item.el);
          } else if (item.kind === "orphan") {
            saveOriginal(item.node);
            item.node.nodeValue = translated;
          } else if (item.kind === "attr") {
            let map = originalAttrValues.get(item.el);
            if (!map) {
              map = new Map();
              originalAttrValues.set(item.el, map);
            }
            if (!map.has(item.attr)) {
              map.set(item.attr, item.el.getAttribute(item.attr));
            }
            item.el.setAttribute(item.attr, translated);
            let doneSet = translatedAttrs.get(item.el);
            if (!doneSet) {
              doneSet = new Set();
              translatedAttrs.set(item.el, doneSet);
            }
            doneSet.add(item.attr);
          }
          translatedCount++;
        }

        notifyProgress({
          status: "progress",
          count: translatedCount,
          total: items.length,
          fallbackUsed
        });
      }

      isTranslated = true;
      notifyProgress({ status: "done", count: translatedCount, fallbackUsed });
      return { ok: true, count: translatedCount, fallbackUsed };
    } finally {
      isTranslating = false;
    }
  }

  function restoreOriginal() {
    stopAutoObserver();
    removeHoverTooltip();

    for (const node of insertedNodes) {
      node.remove();
    }
    insertedNodes.clear();

    for (const node of modifiedNodes) {
      if (originalNodeValues.has(node)) {
        node.nodeValue = originalNodeValues.get(node);
      }
    }
    modifiedNodes.clear();

    for (const [el, attrMap] of originalAttrValues.entries()) {
      for (const [attr, origVal] of attrMap.entries()) {
        el.setAttribute(attr, origVal);
      }
    }
    originalAttrValues.clear();

    translatedBlocks = new WeakSet();
    translatedAttrs = new WeakMap();
    originalNodeValues = new WeakMap();
    blockOriginalMap = new WeakMap();
    visibilityCache = new WeakMap();
    isTranslated = false;
  }

  function startAutoObserver() {
    if (autoObserver || !document.body) return;
    autoObserver = new MutationObserver((mutations) => {
      const hasAddedNodes = mutations.some((m) =>
        Array.from(m.addedNodes || []).some(
          (n) =>
            n.nodeType === Node.ELEMENT_NODE &&
            n.id !== "bukutranslate-tooltip-host" &&
            n.id !== "bukutranslate-hover-host"
        )
      );
      if (!hasAddedNodes) return;
      if (observerTimer) clearTimeout(observerTimer);
      observerTimer = setTimeout(() => {
        translateCurrentFrame();
      }, 700);
    });
    autoObserver.observe(document.body, { childList: true, subtree: true });
  }

  function stopAutoObserver() {
    if (autoObserver) {
      autoObserver.disconnect();
      autoObserver = null;
    }
    if (observerTimer) {
      clearTimeout(observerTimer);
      observerTimer = null;
    }
  }

  // Hover Tooltip Dwibahasa (menampilkan teks asli saat kursor diarahkan ke paragraf terjemahan)
  function removeHoverTooltip() {
    const existing = document.getElementById("bukutranslate-hover-host");
    if (existing) existing.remove();
  }

  function showHoverTooltip(targetEl, originalText) {
    removeHoverTooltip();
    const rect = targetEl.getBoundingClientRect();
    const host = document.createElement("div");
    host.id = "bukutranslate-hover-host";
    const top = Math.max(8, rect.top - 10);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 380));
    host.style.cssText = `position:fixed;top:${top}px;left:${left}px;transform:translateY(-100%);z-index:2147483646;pointer-events:none;`;

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        .pill {
          max-width: 360px;
          background: rgba(15, 23, 42, 0.95);
          color: #e2e8f0;
          border: 1px solid #334155;
          border-radius: 8px;
          padding: 8px 10px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 12px;
          line-height: 1.45;
          box-shadow: 0 8px 20px rgba(0,0,0,0.35);
        }
        .lbl {
          display: block;
          font-size: 10px;
          font-weight: 600;
          color: #60a5fa;
          margin-bottom: 3px;
          text-transform: uppercase;
        }
      </style>
      <div class="pill"><span class="lbl">Teks Asli</span><span class="txt"></span></div>
    `;
    shadow.querySelector(".txt").textContent = originalText;
    document.body.appendChild(host);
  }

  document.addEventListener("mouseover", (e) => {
    if (!hoverEnabled || !isTranslated) return;
    let el = e.target;
    while (el && el !== document.body) {
      if (blockOriginalMap.has(el)) {
        if (currentHoverEl === el) return;
        currentHoverEl = el;
        if (hoverTimer) clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
          const orig = blockOriginalMap.get(el);
          if (orig) showHoverTooltip(el, orig);
        }, 320);
        return;
      }
      el = el.parentElement;
    }
  });

  document.addEventListener("mouseout", (e) => {
    if (currentHoverEl && !currentHoverEl.contains(e.relatedTarget)) {
      currentHoverEl = null;
      if (hoverTimer) clearTimeout(hoverTimer);
      removeHoverTooltip();
    }
  });

  function showSelectionTooltip({ original, translated, error }) {
    const existing = document.getElementById("bukutranslate-tooltip-host");
    if (existing) existing.remove();

    const host = document.createElement("div");
    host.id = "bukutranslate-tooltip-host";
    host.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:2147483647;";

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        .card {
          width: 360px;
          max-width: calc(100vw - 40px);
          background: #18181b;
          color: #f4f4f5;
          border: 1px solid #3f3f46;
          border-radius: 12px;
          box-shadow: 0 12px 32px rgba(0,0,0,0.45);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          padding: 14px 16px;
          font-size: 13.5px;
          line-height: 1.55;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 8px;
          font-weight: 600;
          color: #60a5fa;
          font-size: 12px;
          letter-spacing: 0.02em;
        }
        .close {
          background: transparent;
          border: none;
          color: #a1a1aa;
          cursor: pointer;
          font-size: 16px;
          line-height: 1;
          padding: 2px 6px;
        }
        .close:hover { color: #fff; }
        .body {
          max-height: 240px;
          overflow-y: auto;
          white-space: pre-wrap;
        }
        .error { color: #f87171; }
        .orig {
          margin-top: 10px;
          padding-top: 8px;
          border-top: 1px solid #27272a;
          font-size: 12px;
          color: #a1a1aa;
          max-height: 80px;
          overflow-y: auto;
        }
      </style>
      <div class="card">
        <div class="header">
          <span>BukuTranslate — Terjemahan Pilihan</span>
          <button class="close" title="Tutup">✕</button>
        </div>
        <div class="body ${error ? "error" : ""}"></div>
        <div class="orig"></div>
      </div>
    `;

    shadow.querySelector(".body").textContent = error ? `Gagal: ${error}` : translated;
    shadow.querySelector(".orig").textContent = original;
    shadow.querySelector(".close").addEventListener("click", () => host.remove());
    document.body.appendChild(host);
  }

  chrome.runtime.sendMessage({ action: "get_settings" }, (res) => {
    if (res?.ok && res.settings) {
      hoverEnabled = res.settings.hoverOriginal !== false;
      if (res.settings.autoTranslate) {
        startAutoObserver();
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.action === "translate_frame") {
      translateCurrentFrame().then((result) => {
        if (msg.autoObserve) startAutoObserver();
        sendResponse(result);
      });
      return true;
    }

    if (msg.action === "restore_original") {
      restoreOriginal();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.action === "toggle_translate") {
      if (isTranslated) {
        restoreOriginal();
        chrome.runtime.sendMessage({ action: "set_badge", text: "" });
        sendResponse({ ok: true, state: "original" });
      } else {
        translateCurrentFrame().then((result) => {
          sendResponse({ ok: result.ok, state: "translated", ...result });
        });
        return true;
      }
      return false;
    }

    if (msg.action === "set_auto_observe") {
      if (msg.enabled) startAutoObserver();
      else stopAutoObserver();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.action === "set_hover_original") {
      hoverEnabled = Boolean(msg.enabled);
      if (!hoverEnabled) removeHoverTooltip();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.action === "show_selection_translation") {
      if (window === window.top || window.getSelection()?.toString().trim()) {
        showSelectionTooltip(msg);
      }
      return false;
    }
  });
})();
