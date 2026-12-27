const PTT_HOLD_MS = 260;
const PTT_CANCEL_UP_PX = 64;
const PTT_HOLD_DRIFT_PX = 18;
const TAP_STOP_FALLBACK_MS = 600;

function shouldStartPtt(pointerType, button, isPrimary) {
  return Boolean(isPrimary && (pointerType !== "mouse" || button === 0));
}

function classifyPttMove(_dx, dy) {
  if (-dy >= PTT_CANCEL_UP_PX) return "cancel";
  if (-dy >= 28) return "warning";
  return "recording";
}

function mergeVoiceTranscript(existing, chunk, maxLength) {
  const appended = existing + chunk;
  if (maxLength >= 0 && appended.length > maxLength) {
    return { ok: false, value: existing };
  }
  return { ok: true, value: appended };
}

function extractVoiceTranscript(results) {
  if (!results || !results.length) return "";
  let text = "";
  let prevInterim = false;
  for (let i = 0; i < results.length; i++) {
    const item = results[i];
    const chunk = item?.[0]?.transcript || "";
    if (!chunk) continue;
    const isInterim = item?.isFinal === false;
    if ((isInterim || prevInterim) && text && chunk.startsWith(text)) {
      text = chunk;
    } else {
      text += chunk;
    }
    prevInterim = isInterim;
  }
  return text;
}

const VOICE_CONSENT_STORAGE_SLOT = "taka.voice-consent.v1";
const VOICE_CONSENT_MESSAGE =
  "音声はブラウザの音声認識サービスに送られる場合があります。日本語で入力しますか？";
let voiceConsentFallback = false;

function readVoiceConsent(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (voiceConsentFallback) return true;
  try {
    return storage?.getItem?.(VOICE_CONSENT_STORAGE_SLOT) === "1";
  } catch {
    return false;
  }
}

function saveVoiceConsent(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    if (storage?.setItem) {
      storage.setItem(VOICE_CONSENT_STORAGE_SLOT, "1");
      if (storage.getItem?.(VOICE_CONSENT_STORAGE_SLOT) === "1") {
        voiceConsentFallback = false;
        return;
      }
    }
  } catch {
    /* Fall back to in-memory consent when storage is unavailable or full. */
  }
  voiceConsentFallback = true;
}

function ensureVoiceConsent(
  confirmFn = confirm,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
) {
  if (readVoiceConsent(storage)) return true;
  if (!confirmFn(VOICE_CONSENT_MESSAGE)) return false;
  saveVoiceConsent(storage);
  return true;
}

if (typeof window !== "undefined") {
  window.takaVoicePtt = {
    PTT_HOLD_MS,
    PTT_CANCEL_UP_PX,
    PTT_HOLD_DRIFT_PX,
    TAP_STOP_FALLBACK_MS,
    VOICE_CONSENT_STORAGE_SLOT,
    VOICE_CONSENT_MESSAGE,
    shouldStartPtt,
    classifyPttMove,
    mergeVoiceTranscript,
    extractVoiceTranscript,
    readVoiceConsent,
    saveVoiceConsent,
    ensureVoiceConsent,
  };
}

let activeDictation;
let activeDictationAbort = null;
let activeDictationStop = null;
function enableVoice(field, host, request = false) {
  const button = document.createElement("button");
  button.type = "button";
  // The full-screen Hayate dialog draws both states with its own CSS mask.
  const inlineIcon = !host.closest(".hayate-ask");
  button.className = inlineIcon ? "voice-button icon-button" : "voice-button";
  function setRecording(recording) {
    if (inlineIcon) button.innerHTML = recording ? actionIcons.stop : actionIcons.mic;
    button.setAttribute("aria-label", recording ? "停止" : "音声入力");
    button.title = recording ? "音声入力を停止" : "音声入力（タップまたは長押しで離すまで録音）";
    button.classList.toggle("voice-active", recording);
  }
  setRecording(false);
  if (request) {
    // Keep the button outside the label so a tap cannot also focus the textarea.
    const label = field.closest("label");
    const group = document.createElement("div");
    group.className = "voice-field";
    field.id ||= host.closest(".request-composer").id + "-" + field.name;
    label.htmlFor = field.id;
    label.before(group);
    group.append(label, field, button);
  } else {
    const legend = host.querySelector("legend");
    if (legend) legend.after(button);
    else host.append(button);
  }

  const available = () =>
    field.isConnected &&
    !field.readOnly &&
    !field.disabled &&
    !field.closest("[inert]") &&
    field.getClientRects().length;

  let suppressNextClick = false;
  let holdTimer = null;
  let ptt = null;

  function clearHoldTimer() {
    if (holdTimer != null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function updateHud(state) {
    if (!state?.hud) return;
    state.hud.dataset.pttState = state.mode;
    const status = state.hud.querySelector(".voice-ptt-hud__status");
    const hint = state.hud.querySelector(".voice-ptt-hud__hint");
    const preview = state.hud.querySelector(".voice-ptt-hud__preview");
    if (state.mode === "cancel") {
      status.textContent = "指を離すとキャンセル";
      hint.textContent = "下に下げると録音を続けます";
    } else if (state.mode === "warning") {
      status.textContent = "話しています…";
      hint.textContent = "そのまま上へスライドでキャンセル";
    } else {
      status.textContent = "話しています · 離して確定";
      hint.textContent = "↑ 上にスライドでキャンセル（ブラウザの音声認識を使用）";
    }
    const text = state.transcript.trim();
    preview.textContent = text || "マイクに向かって話してください…";
    preview.classList.toggle("is-placeholder", !text);
  }

  function startPtt(pointerId, startX, startY, options = null) {
    if (!available() || button.classList.contains("voice-active")) return false;
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      if (options?.onUnavailable) options.onUnavailable();
      else alert("このブラウザでは音声入力を利用できません。キーボードのマイクをお試しください。");
      return false;
    }
    const stopPrev = activeDictationAbort;
    activeDictationAbort = null;
    activeDictationStop = null;
    if (stopPrev) stopPrev();
    else activeDictation?.abort?.();
    const recognition = new Recognition();
    activeDictation = recognition;
    recognition.lang = "ja-JP";
    recognition.interimResults = true;
    recognition.continuous = true;

    const hud = document.createElement("aside");
    hud.className = "voice-ptt-hud";
    hud.setAttribute("role", "status");
    hud.setAttribute("aria-live", "polite");
    hud.dataset.pttState = "recording";
    hud.innerHTML = `<div class="voice-ptt-hud__wave" aria-hidden="true"><span></span><span></span><span></span></div>
      <div class="voice-ptt-hud__body">
        <strong class="voice-ptt-hud__status"></strong>
        <p class="voice-ptt-hud__preview"></p>
        <small class="voice-ptt-hud__hint"></small>
      </div>`;
    const mountRoot = button.closest("dialog[open]") || document.body;
    mountRoot.append(hud);

    const state = {
      pointerId,
      startX,
      startY,
      recognition,
      hud,
      mode: "recording",
      transcript: "",
      released: false,
      cancelled: false,
      finished: false,
      stopFallback: null,
    };
    ptt = state;
    if (!options?.external) suppressNextClick = true;
    setRecording(true);
    button.classList.add("voice-ptt-active");
    window.takaPulse?.("hold");
    updateHud(state);

    const onVisibility = () => {
      if (document.hidden) abortPtt();
    };
    const observer = new MutationObserver(() => {
      if (!available()) abortPtt();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "inert", "disabled", "open"],
    });

    function cleanup() {
      if (state.finished) return;
      state.finished = true;
      clearTimeout(state.stopFallback);
      state.hud.remove();
      button.classList.remove("voice-ptt-active");
      setRecording(false);
      if (activeDictation === recognition) {
        activeDictation = null;
        activeDictationAbort = null;
        activeDictationStop = null;
      }
      if (ptt === state) ptt = null;
      window.removeEventListener("hashchange", abortPtt);
      document.removeEventListener("visibilitychange", onVisibility);
      field.form?.removeEventListener("submit", abortPtt);
      observer.disconnect();
      options?.onEnd?.();
    }

    function commitAndCleanup() {
      const transcript = state.transcript;
      const shouldCommit = !state.cancelled && Boolean(transcript) && available();
      cleanup();
      if (!shouldCommit) return;
      const merged = mergeVoiceTranscript(field.value, transcript, field.maxLength);
      if (!merged.ok) {
        alert("文字数の上限を超えるため追加できません。");
        return;
      }
      if (field.closest(".hayate-ask")) field.dataset.dictated = "true";
      field.value = merged.value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      window.takaPulse?.("sent");
    }

    function abortPtt() {
      if (state.finished) return;
      state.cancelled = true;
      recognition.onresult = null;
      try {
        recognition.abort?.();
      } catch {
        /* Ignore abort failures from ended sessions. */
      }
      cleanup();
    }

    activeDictationAbort = abortPtt;
    state.abort = abortPtt;
    state.commit = () => {
      if (state.finished || state.released) return;
      state.released = true;
      try {
        recognition.stop?.();
      } catch {
        commitAndCleanup();
        return;
      }
      state.stopFallback = setTimeout(commitAndCleanup, 350);
    };

    window.addEventListener("hashchange", abortPtt);
    document.addEventListener("visibilitychange", onVisibility);
    field.form?.addEventListener("submit", abortPtt);

    recognition.onresult = (event) => {
      if (activeDictation !== recognition || state.finished || state.cancelled) return;
      state.transcript = extractVoiceTranscript(event.results);
      updateHud(state);
    };
    recognition.onerror = (e) => {
      const notify = activeDictation === recognition && e.error !== "aborted" && !state.cancelled && available();
      state.cancelled = true;
      cleanup();
      if (notify) alert("音声を認識できませんでした。マイクの権限を確認するか、文字で入力してください。");
    };
    recognition.onend = () => {
      if (activeDictation !== recognition) {
        state.cancelled = true;
        cleanup();
        return;
      }
      commitAndCleanup();
    };
    try {
      recognition.start();
      return true;
    } catch {
      state.cancelled = true;
      cleanup();
      alert("マイクを開始できません。文字で入力してください。");
      return false;
    }
  }

  function movePtt(pointerId, clientX, clientY) {
    if (!ptt || ptt.pointerId !== pointerId) return false;
    const nextMode = classifyPttMove(clientX - ptt.startX, clientY - ptt.startY);
    if (nextMode !== ptt.mode) {
      if (nextMode === "cancel") window.takaPulse?.("skip");
      ptt.mode = nextMode;
      updateHud(ptt);
    }
    return true;
  }

  function endPtt(pointerId, cancelled) {
    if (!ptt || ptt.pointerId !== pointerId) return false;
    if (cancelled || ptt.mode === "cancel") {
      ptt.abort();
    } else {
      ptt.commit();
    }
    return true;
  }

  let pendingPointer = null;
  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });
  button.addEventListener("pointerdown", (event) => {
    if (!shouldStartPtt(event.pointerType, event.button, event.isPrimary)) return;
    if (!available() || button.classList.contains("voice-active")) return;
    suppressNextClick = false;
    clearHoldTimer();
    pendingPointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    try {
      button.setPointerCapture?.(event.pointerId);
    } catch {
      /* Synthetic pointer events may not support capture. */
    }
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (!pendingPointer || pendingPointer.id !== event.pointerId) return;
      startPtt(event.pointerId, pendingPointer.x, pendingPointer.y);
    }, PTT_HOLD_MS);
  });
  button.addEventListener("pointermove", (event) => {
    if (movePtt(event.pointerId, event.clientX, event.clientY)) return;
    if (pendingPointer && pendingPointer.id === event.pointerId) {
      if (Math.hypot(event.clientX - pendingPointer.x, event.clientY - pendingPointer.y) > PTT_HOLD_DRIFT_PX) {
        clearHoldTimer();
        pendingPointer = null;
      }
    }
  });
  function endPointer(event, cancelled) {
    if (pendingPointer && pendingPointer.id === event.pointerId) {
      clearHoldTimer();
      pendingPointer = null;
    }
    endPtt(event.pointerId, cancelled);
  }
  button.addEventListener("pointerup", (event) => endPointer(event, false));
  button.addEventListener("pointercancel", (event) => endPointer(event, true));
  button.addEventListener(
    "click",
    (event) => {
      if (!suppressNextClick) return;
      suppressNextClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );

  button.onclick = () => {
    if (field.readOnly || field.disabled) return;
    if (button.classList.contains("voice-active")) {
      if (activeDictationStop) activeDictationStop();
      else activeDictation?.stop?.();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return alert("このブラウザでは音声入力を利用できません。キーボードのマイクをお試しください。");
    if (!ensureVoiceConsent()) return;
    const stopPrev = activeDictationAbort;
    activeDictationAbort = null;
    if (stopPrev) stopPrev();
    else activeDictation?.abort?.();
    const recognition = new Recognition();
    activeDictation = recognition;
    recognition.lang = "ja-JP";
    setRecording(true);
    recognition.interimResults = true;
    const baseValue = field.value;
    const inHayate = Boolean(field.closest(".hayate-ask"));
    const initialDictated = Boolean(inHayate && field.dataset?.dictated);
    let lastAppliedValue = baseValue;
    let lastTranscript = "";
    let applying = false;
    let overflowed = false;
    let stopping = false;
    let finished = false;
    let stopFallback = null;
    function applyFieldValue(nextValue, markDictated) {
      if (markDictated && inHayate) field.dataset.dictated = "true";
      else if (!markDictated && inHayate && !initialDictated) delete field.dataset.dictated;
      if (nextValue === field.value) {
        lastAppliedValue = nextValue;
        return;
      }
      applying = true;
      try {
        field.value = nextValue;
        lastAppliedValue = field.value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      } finally {
        applying = false;
      }
    }
    const onVisibility = () => {
      if (document.hidden) abort();
    };
    const onFieldInput = () => {
      if (applying || finished || activeDictation !== recognition) return;
      abort();
    };
    const abort = () => {
      if (finished || activeDictation !== recognition) return;
      recognition.onresult = null;
      try {
        recognition.abort?.();
      } catch {
        /* Ignore abort failures from ended sessions. */
      }
      finish();
    };
    const stopTap = () => {
      if (finished || activeDictation !== recognition) return;
      if (stopping) {
        abort();
        return;
      }
      stopping = true;
      try {
        recognition.stop?.();
      } catch {
        finish();
        return;
      }
      if (!finished) {
        stopFallback = setTimeout(() => {
          if (finished || activeDictation !== recognition) return;
          abort();
        }, TAP_STOP_FALLBACK_MS);
      }
    };
    activeDictationAbort = abort;
    activeDictationStop = stopTap;
    function finish() {
      if (finished) return;
      finished = true;
      if (stopFallback != null) {
        clearTimeout(stopFallback);
        stopFallback = null;
      }
      setRecording(false);
      if (activeDictation === recognition) {
        activeDictation = null;
        activeDictationAbort = null;
        activeDictationStop = null;
      }
      window.removeEventListener("hashchange", abort);
      document.removeEventListener("visibilitychange", onVisibility);
      field.removeEventListener?.("input", onFieldInput);
      field.form?.removeEventListener("submit", abort);
      observer.disconnect();
    }
    const observer = new MutationObserver(() => { if (!available()) abort(); });
    observer.observe(document.body, { childList:true, subtree:true, attributes:true, attributeFilter:["hidden","inert","disabled","open"] });
    window.addEventListener("hashchange", abort);
    document.addEventListener("visibilitychange", onVisibility);
    field.addEventListener?.("input", onFieldInput);
    field.form?.addEventListener("submit", abort);
    recognition.onend = finish;
    recognition.onerror = e => {
      const notify =
        activeDictation === recognition &&
        e.error !== "aborted" &&
        !(e.error === "no-speech" && lastTranscript) &&
        available();
      finish();
      if (notify) alert("音声を認識できませんでした。マイクの権限を確認するか、文字で入力してください。");
    };
    recognition.onresult = event => {
      if (finished || activeDictation !== recognition || !available()) return;
      if (field.value !== lastAppliedValue) {
        abort();
        return;
      }
      const text = extractVoiceTranscript(event.results);
      if (!text) return;
      const merged = mergeVoiceTranscript(baseValue, text, field.maxLength);
      if (!merged.ok) {
        if (overflowed) return;
        overflowed = true;
        applyFieldValue(baseValue, false);
        abort();
        alert("文字数の上限を超えるため追加できません。");
        return;
      }
      lastTranscript = text;
      applyFieldValue(merged.value, true);
    };
    try { recognition.start(); }
    catch { finish(); alert("マイクを開始できません。文字で入力してください。"); }
  };

  return {
    button,
    startPtt: (pointerId, startX, startY, options) => startPtt(pointerId, startX, startY, { ...options, external: true }),
    movePtt,
    endPtt,
    isPttActive: () => Boolean(ptt),
    abortPtt: () => ptt?.abort(),
  };
}
