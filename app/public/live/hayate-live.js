// Real-time bidirectional voice conversation controller for the companion dialog.
const LIVE_INPUT_SAMPLE_RATE = 16000;
const LIVE_OUTPUT_SAMPLE_RATE = 24000;
const LIVE_CONSENT_STORAGE_SLOT = "taka.liveVoiceConsent.v1";
const LIVE_WS_SUBPROTOCOL = "taka-live.v1";
const LIVE_WS_TICKET_PREFIX = "taka-ticket.";

function buildLiveWebSocketProtocols(ticket) {
  const clean = typeof ticket === "string" ? ticket.trim() : "";
  if (!clean) return null;
  return [LIVE_WS_SUBPROTOCOL, `${LIVE_WS_TICKET_PREFIX}${clean}`];
}

function shouldAutoStopLiveOnHidden(state, hidden) {
  if (!hidden) return false;
  return state !== "idle" && state !== "confirm" && state !== "error" && state !== "ended";
}

function formatLiveDurationJp(seconds) {
  const num = Number(seconds);
  if (!Number.isFinite(num) || num <= 0) return "0秒";
  const safe = Math.max(1, Math.round(num));
  const minutes = Math.floor(safe / 60);
  const rem = safe % 60;
  if (rem === 0) return `${minutes}分`;
  if (minutes === 0) return `${rem}秒`;
  return `${minutes}分${rem}秒`;
}

function formatLiveConfirmDisclosure(policy) {
  const intro = "マイク音声と必要なタスク情報を相棒 AI とのリアルタイム音声会話のために送信します。";
  const maxSec = Number(policy?.maxDurationSec) || 180;
  const hasMonthly = policy && policy.monthlyLimitSec !== undefined;
  const monthlyLimitSec = hasMonthly
    ? (policy.monthlyLimitSec === null ? null : Math.max(0, Math.floor(Number(policy.monthlyLimitSec) || 0)))
    : 180;
  if (monthlyLimitSec === null) {
    return `${intro}1回あたり最大${formatLiveDurationJp(maxSec)}・無音30秒で自動終了します。`;
  }
  const remainingSec = typeof policy?.remainingSec === "number"
    ? Math.max(0, Math.floor(policy.remainingSec))
    : monthlyLimitSec;
  if (remainingSec === 0) {
    return `${intro}今月の利用時間（${formatLiveDurationJp(monthlyLimitSec)}）の上限に達しています。プラン画面からプランを変更すると利用時間を増やせます。`;
  }
  return `${intro}1回あたり最大${formatLiveDurationJp(maxSec)}（今月の残り ${formatLiveDurationJp(remainingSec)} / ${formatLiveDurationJp(monthlyLimitSec)}）・無音30秒で自動終了します。`;
}

function resolveOrbHoldAction(options) {
  const liveAvailable = Boolean(options?.liveAvailable);
  const preferredMode = options?.preferredMode;
  if (liveAvailable && preferredMode !== "ptt") return "live";
  return "ptt";
}

function encodePcm16Base64(float32, inputSampleRate = LIVE_INPUT_SAMPLE_RATE) {
  if (!float32 || !float32.length) return "";
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) return "";
  const ratio = inputSampleRate / LIVE_INPUT_SAMPLE_RATE;
  const outLength = Math.max(1, Math.floor(float32.length / ratio));
  const bytes = new Uint8Array(outLength * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = float32[idx] ?? 0;
    const s1 = float32[Math.min(idx + 1, float32.length - 1)] ?? s0;
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
    view.setInt16(i * 2, int16, true);
  }
  let binary = "";
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return typeof btoa === "function"
    ? btoa(binary)
    : Buffer.from(bytes).toString("base64");
}

function decodePcm16ToFloat32(base64) {
  if (typeof base64 !== "string" || !base64.length) return new Float32Array(0);
  let bytes;
  try {
    if (typeof atob === "function") {
      const binary = atob(base64);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    } else {
      bytes = Uint8Array.from(Buffer.from(base64, "base64"));
    }
  } catch {
    return new Float32Array(0);
  }
  const sampleCount = Math.floor(bytes.byteLength / 2);
  if (!sampleCount) return new Float32Array(0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return out;
}

function liveStateLabel(state, companionName = "ハヤテ") {
  switch (state) {
    case "confirm": return `${companionName}とリアルタイム音声会話`;
    case "connecting": return `${companionName}に接続中…`;
    case "listening": return "話しかけてください";
    case "thinking": return `${companionName}が確認中…`;
    case "speaking": return `${companionName}が話しています`;
    case "muted": return "マイクをミュート中";
    case "error": return "音声会話に接続できませんでした";
    case "ended": return "音声会話を終了しました";
    default: return "";
  }
}

function formatLiveElapsed(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const min = String(Math.floor(safe / 60)).padStart(2, "0");
  const sec = String(safe % 60).padStart(2, "0");
  return `${min}:${sec}`;
}

let liveVoiceConsentFallback = false;

function hasLiveVoiceConsent(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (liveVoiceConsentFallback) return true;
  try {
    return storage?.getItem?.(LIVE_CONSENT_STORAGE_SLOT) === "1";
  } catch {
    return false;
  }
}

function rememberLiveVoiceConsent(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    if (storage?.setItem) {
      storage.setItem(LIVE_CONSENT_STORAGE_SLOT, "1");
      if (storage.getItem?.(LIVE_CONSENT_STORAGE_SLOT) === "1") {
        liveVoiceConsentFallback = false;
        return;
      }
    }
  } catch { /* Private browsing or storage quota limits can disable localStorage. */ }
  liveVoiceConsentFallback = true;
}

function createHayateLiveController({
  dialog,
  companion,
  getBoard,
  getProjectId,
  getSelection,
  onOpenContextPicker,
  onSyncContext,
  screen,
  onResult,
  onTurn,
  onFallbackPtt,
  onStateChange,
  onNavigate,
}) {
  const form = dialog.querySelector("form");
  const stage = document.createElement("aside");
  stage.className = "hayate-live-stage";
  stage.setAttribute("aria-label", `${companion.name}とのリアルタイム音声会話`);
  stage.hidden = true;
  form.before(stage);

  const emptySelectionKey = JSON.stringify({ type: "selection", taskIds: [] });
  let state = "idle";
  let socket = null;
  let stream = null;
  let inputCtx = null;
  let inputNode = null;
  let inputSource = null;
  let outputCtx = null;
  let nextPlayTime = 0;
  let activeSources = new Set();
  let muted = false;
  let isReady = false;
  let sessionId = "";
  let voicePolicy = { maxDurationSec: 180, monthlyLimitSec: 180, remainingSec: 180 };
  let maxDurationSec = voicePolicy.maxDurationSec;
  let elapsedSec = 0;
  let clockTimer = null;
  let currentVoiceLabel = companion.voice?.label ?? "";
  let currentVoicePreset = companion.voice?.preset ?? "";
  let userCaption = "";
  let assistantCaption = "";
  let toolTurn = null;
  let suppressConfirmation = false;
  let workspace = false;
  let sentSelection = emptySelectionKey;
  let prompt = "";
  let liveTextDraft = "";

  function finishTurn(silent = false) {
    const question = userCaption || "（音声会話）";
    if (!silent) {
      if (toolTurn) toolTurn.finish?.(question, assistantCaption);
      else if (userCaption || assistantCaption)
        onTurn?.({ question, answer: assistantCaption || "（音声で回答しました）" });
    }
    toolTurn = null;
    suppressConfirmation = false;
    userCaption = "";
    assistantCaption = "";
  }

  function send(frame) {
    if (!isReady || !socket || socket.readyState !== WebSocket.OPEN || !dialog.open) return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      fail("音声会話に送信できませんでした。");
      return false;
    }
  }

  function sendText(text) {
    const clean = typeof text === "string" ? text.trim() : "";
    if (!clean || clean.length > 4000 || !send({ type: "text", text: clean })) return false;
    finishTurn();
    prompt = "";
    userCaption = clean;
    stopPlayback();
    setState("thinking");
    updateLiveView();
    return true;
  }

  // A confirmation dialog can outlive the session that opened it.
  function resultNotifier() {
    const session = generation;
    if (!isReady || !workspace) return;
    return text => {
      if (session === generation && isReady && workspace) send({ type: "text", text });
    };
  }

  function syncSelection() {
    if (!workspace || !isReady) return;
    const selected = getSelection?.() || [];
    const taskIds = [];
    const instructions = [];
    for (const item of selected) {
      if (item.kind === "task") {
        taskIds.push(item.taskId);
      } else if (typeof hayateContextRef === "function") {
        instructions.push(hayateContextRef(item));
      }
    }
    const frame = instructions.length
      ? { type: "selection", taskIds, instructions }
      : { type: "selection", taskIds };
    const key = JSON.stringify(frame);
    if (key !== sentSelection && send(frame)) sentSelection = key;
  }
  let errorText = "";
  let endedText = "";
  let showPlanLink = false;
  let generation = 0;

  function setState(next) {
    state = next;
    stage.dataset.liveState = next;
    if (next === "idle") {
      stage.hidden = true;
      delete dialog.dataset.liveVoice;
    } else {
      stage.hidden = false;
      dialog.dataset.liveVoice = next;
    }
    onStateChange?.(next);
  }

  function stopPlayback() {
    for (const source of activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch { /* Ignore already-stopped audio sources. */ }
    }
    activeSources.clear();
    nextPlayTime = 0;
  }

  let visibilityAttached = false;

  function onVisibilityChange() {
    if (shouldAutoStopLiveOnHidden(state, document.hidden)) {
      stop();
    }
  }

  function onPageHide() {
    if (shouldAutoStopLiveOnHidden(state, true)) {
      stop({ silent: true });
    }
  }

  function attachBackgroundGuards() {
    if (visibilityAttached) return;
    visibilityAttached = true;
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
  }

  function detachBackgroundGuards() {
    if (!visibilityAttached) return;
    visibilityAttached = false;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onPageHide);
  }

  function releaseMediaAndSocket(sendCloseFrame) {
    detachBackgroundGuards();
    clearInterval(clockTimer);
    clockTimer = null;
    isReady = false;
    workspace = false;
    sentSelection = emptySelectionKey;
    prompt = "";
    liveTextDraft = "";
    if (socket) {
      const ws = socket;
      socket = null;
      if (sendCloseFrame && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: "close" })); } catch { /* ignore */ }
      }
      try { ws.close(1000, "client_done"); } catch { /* ignore */ }
    }
    if (inputNode) {
      try { inputNode.disconnect(); } catch { /* ignore */ }
      inputNode.onaudioprocess = null;
      inputNode = null;
    }
    if (inputSource) {
      try { inputSource.disconnect(); } catch { /* ignore */ }
      inputSource = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
      stream = null;
    }
    stopPlayback();
    if (inputCtx) {
      try { void inputCtx.close(); } catch { /* ignore */ }
      inputCtx = null;
    }
    if (outputCtx) {
      try { void outputCtx.close(); } catch { /* ignore */ }
      outputCtx = null;
    }
  }

  function unlockOutputAudio() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!outputCtx) {
      try {
        outputCtx = new AudioCtx({ sampleRate: LIVE_OUTPUT_SAMPLE_RATE });
      } catch {
        try {
          outputCtx = new AudioCtx();
        } catch {
          outputCtx = null;
        }
      }
    }
    if (outputCtx && outputCtx.state === "suspended") void outputCtx.resume?.();
    return outputCtx;
  }

  function playAudioChunk(base64) {
    const samples = decodePcm16ToFloat32(base64);
    if (!samples.length) return;
    try {
      const ctx = unlockOutputAudio();
      if (!ctx) return;
      const buffer = ctx.createBuffer(1, samples.length, LIVE_OUTPUT_SAMPLE_RATE);
      buffer.copyToChannel(samples, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.01, nextPlayTime);
      nextPlayTime = startAt + buffer.duration;
      activeSources.add(source);
      source.onended = () => {
        activeSources.delete(source);
      };
      source.start(startAt);
    } catch { /* Audio playback failure should not break live transcripts. */ }
  }

  function render() {
    const voiceSummary = currentVoicePreset
      ? `${companion.name} · ${currentVoiceLabel} (${currentVoicePreset})`
      : companion.name;
    if (state === "confirm") {
      const exhausted =
        voicePolicy.monthlyLimitSec !== null &&
        typeof voicePolicy.remainingSec === "number" &&
        voicePolicy.remainingSec <= 0;
      stage.innerHTML = `<div class="hayate-live-card hayate-live-confirm">
        <div class="hayate-live-top">
          <span class="hayate-live-voice-pill"></span>
        </div>
        <h3>${escapeHtml(companion.name)}とリアルタイム音声会話</h3>
        <p class="hayate-live-disclosure"></p>
        <div class="hayate-live-actions">
          <button type="button" class="hayate-live-primary" data-live-start>音声会話を開始</button>
          <button type="button" class="hayate-live-secondary" data-live-cancel>文字入力に戻る</button>
        </div>
        ${exhausted ? '<a href="#plan" class="hayate-live-plan-link">プランを確認する</a>' : ""}
        ${onFallbackPtt ? '<button type="button" class="hayate-live-link" data-live-ptt>音声テキスト入力を使う</button>' : ""}
      </div>`;
      stage.querySelector(".hayate-live-voice-pill").textContent = voiceSummary;
      stage.querySelector(".hayate-live-disclosure").textContent = formatLiveConfirmDisclosure(voicePolicy);
      stage.querySelector("[data-live-start]").onclick = () => void start();
      stage.querySelector("[data-live-cancel]").onclick = () => stop();
      const confirmPlanLink = stage.querySelector(".hayate-live-plan-link");
      if (confirmPlanLink) {
        confirmPlanLink.onclick = event => {
          if (!onNavigate) { dialog.close(); return; }
          event.preventDefault();
          onNavigate("#plan");
        };
      }
      const pttBtn = stage.querySelector("[data-live-ptt]");
      if (pttBtn) {
        pttBtn.onclick = () => {
          stop();
          onFallbackPtt?.();
        };
      }
      return;
    }

    if (state === "error") {
      stage.innerHTML = `<div class="hayate-live-card hayate-live-error-card">
        <div class="hayate-live-top">
          <span class="hayate-live-voice-pill"></span>
        </div>
        <p class="hayate-live-status" role="alert"></p>
        <div class="hayate-live-actions">
          <button type="button" class="hayate-live-primary" data-live-retry>もう一度接続</button>
          <button type="button" class="hayate-live-secondary" data-live-cancel>文字入力に戻る</button>
        </div>
        ${showPlanLink ? '<a href="#plan" class="hayate-live-plan-link">プランを確認する</a>' : ""}
        ${onFallbackPtt ? '<button type="button" class="hayate-live-link" data-live-ptt>音声テキスト入力を使う</button>' : ""}
      </div>`;
      stage.querySelector(".hayate-live-voice-pill").textContent = voiceSummary;
      stage.querySelector(".hayate-live-status").textContent = errorText || liveStateLabel("error", companion.name);
      stage.querySelector("[data-live-retry]").onclick = () => void start();
      stage.querySelector("[data-live-cancel]").onclick = () => stop();
      const planLink = stage.querySelector(".hayate-live-plan-link");
      if (planLink) {
        planLink.onclick = event => {
          if (!onNavigate) { dialog.close(); return; }
          event.preventDefault();
          onNavigate("#plan");
        };
      }
      const pttBtn = stage.querySelector("[data-live-ptt]");
      if (pttBtn) {
        pttBtn.onclick = () => {
          stop();
          onFallbackPtt?.();
        };
      }
      return;
    }

    if (state === "ended") {
      stage.innerHTML = `<div class="hayate-live-card hayate-live-ended-card">
        <div class="hayate-live-top">
          <span class="hayate-live-voice-pill"></span>
        </div>
        <p class="hayate-live-status" role="status"></p>
        <div class="hayate-live-actions">
          <button type="button" class="hayate-live-primary" data-live-retry>もう一度接続</button>
          <button type="button" class="hayate-live-secondary" data-live-cancel>文字入力に戻る</button>
        </div>
        ${onFallbackPtt ? '<button type="button" class="hayate-live-link" data-live-ptt>音声テキスト入力を使う</button>' : ""}
      </div>`;
      stage.querySelector(".hayate-live-voice-pill").textContent = voiceSummary;
      stage.querySelector(".hayate-live-status").textContent = endedText || liveStateLabel("ended", companion.name);
      stage.querySelector("[data-live-retry]").onclick = () => void start();
      stage.querySelector("[data-live-cancel]").onclick = () => stop();
      const pttBtn = stage.querySelector("[data-live-ptt]");
      if (pttBtn) {
        pttBtn.onclick = () => {
          stop();
          onFallbackPtt?.();
        };
      }
      return;
    }

    stage.innerHTML = `<div class="hayate-live-card">
      <div class="hayate-live-top">
        <span class="hayate-live-voice-pill"></span>
        <span class="hayate-live-timer" data-live-timer></span>
      </div>
      <div class="hayate-live-visual">
        <div class="hayate-live-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
        <p class="hayate-live-status" role="status" aria-live="polite" data-live-status></p>
      </div>
      <div data-live-draft hidden>
        <p></p><button type="button" data-live-send>質問する</button>
        <button type="button" data-live-cancel>取り消す</button>
      </div>
      <div class="hayate-live-captions">
        <p class="hayate-live-caption hayate-live-caption--user" data-live-input hidden></p>
        <p class="hayate-live-caption hayate-live-caption--model" data-live-output hidden></p>
      </div>
      <div class="hayate-live-text-row" data-live-text-row ${!isReady ? "hidden" : ""}>
        <input type="text" class="hayate-live-text-input" data-live-text-input maxlength="4000" autocomplete="off"
          aria-label="音声会話中に文字で送信" placeholder="文字でも送れます（タスク番号やメモなど）">
        <button type="button" class="hayate-live-text-send" data-live-text-send aria-label="文字を送信" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
        </button>
      </div>
      <div class="hayate-live-controls">
        ${onOpenContextPicker ? `<button type="button" class="hayate-live-context" data-live-context aria-haspopup="dialog" aria-expanded="false" aria-label="コンテキストを追加・管理">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
          <span>追加</span>
        </button>` : ""}
        <button type="button" class="hayate-live-mute" data-live-mute aria-pressed="${String(muted)}">
          <svg viewBox="0 0 24 24" aria-hidden="true">${muted
            ? '<path d="M9 5a3 3 0 0 1 6 0v5M5 11a7 7 0 0 0 11.4 5.4M12 18v3M8.5 21h7M3 3l18 18"/>'
            : '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8.5 21h7"/>'}</svg>
          <span>${muted ? "ミュート解除" : "ミュート"}</span>
        </button>
        <button type="button" class="hayate-live-end" data-live-end aria-label="会話を終了">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>
          <span>終了</span>
        </button>
      </div>
    </div>`;
    stage.querySelector(".hayate-live-voice-pill").textContent = voiceSummary;
    const textInput = stage.querySelector("[data-live-text-input]");
    const textSendBtn = stage.querySelector("[data-live-text-send]");
    if (textInput && textSendBtn) {
      textInput.value = liveTextDraft;
      const syncTextSend = () => {
        liveTextDraft = textInput.value;
        textSendBtn.disabled = !isReady || !liveTextDraft.trim();
      };
      const submitLiveText = () => {
        const clean = textInput.value.trim();
        if (!clean || !sendText(clean)) return;
        liveTextDraft = "";
        textInput.value = "";
        textSendBtn.disabled = true;
      };
      textInput.oninput = syncTextSend;
      textInput.onkeydown = (event) => {
        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        submitLiveText();
      };
      textSendBtn.onclick = submitLiveText;
      syncTextSend();
    }
    const ctxBtn = stage.querySelector("[data-live-context]");
    if (ctxBtn && onOpenContextPicker) {
      ctxBtn.onclick = () => onOpenContextPicker(ctxBtn);
    }
    updateLiveView();
    syncSelection();
    onSyncContext?.();
    stage.querySelector("[data-live-send]").onclick = () => sendText(prompt);
    stage.querySelector("[data-live-cancel]").onclick = () => { prompt = ""; updateLiveView(); };
    stage.querySelector("[data-live-mute]").onclick = () => {
      muted = !muted;
      if (state === "listening" || state === "muted") {
        setState(muted ? "muted" : "listening");
      }
      render();
      stage.querySelector("[data-live-mute]")?.focus({ preventScroll: true });
    };
    stage.querySelector("[data-live-end]").onclick = () => stop();
  }

  function updateLiveView() {
    const statusEl = stage.querySelector("[data-live-status]");
    if (statusEl) statusEl.textContent = liveStateLabel(state, companion.name);
    const timerEl = stage.querySelector("[data-live-timer]");
    if (timerEl) {
      timerEl.textContent = `${formatLiveElapsed(elapsedSec)} / ${formatLiveElapsed(maxDurationSec)}`;
    }
    const draft = stage.querySelector("[data-live-draft]");
    if (draft) {
      draft.hidden = !prompt;
      draft.querySelector("p").textContent = prompt;
    }
    const textRow = stage.querySelector("[data-live-text-row]");
    if (textRow) textRow.hidden = !isReady;
    const textSendBtn = stage.querySelector("[data-live-text-send]");
    if (textSendBtn) textSendBtn.disabled = !isReady || !liveTextDraft.trim();
    const inputEl = stage.querySelector("[data-live-input]");
    if (inputEl) {
      inputEl.textContent = userCaption ? `あなた: ${userCaption}` : "";
      inputEl.hidden = !userCaption;
    }
    const outputEl = stage.querySelector("[data-live-output]");
    if (outputEl) {
      const caption = suppressConfirmation ? "確定できる変更案はありません。" : assistantCaption;
      outputEl.textContent = caption ? `${companion.name}: ${caption}` : "";
      outputEl.hidden = !assistantCaption;
    }
  }

  function fail(message, { planLink = false } = {}) {
    if (toolTurn) finishTurn();
    releaseMediaAndSocket(false);
    errorText = message;
    showPlanLink = planLink;
    setState("error");
    render();
  }

  async function startMicCapture(myGen) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(new Error("mic unavailable"), { code: "MIC_UNAVAILABLE" });
    }
    const captured = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    if (myGen !== generation || !dialog.open || document.hidden) {
      for (const track of captured.getTracks()) track.stop();
      return;
    }
    stream = captured;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      unlockOutputAudio();
      inputCtx = new AudioCtx();
      if (inputCtx.state === "suspended") void inputCtx.resume?.();
      inputSource = inputCtx.createMediaStreamSource(stream);
      if (typeof inputCtx.createScriptProcessor === "function") {
        inputNode = inputCtx.createScriptProcessor(4096, 1, 1);
        inputNode.onaudioprocess = (event) => {
          if (myGen !== generation || muted || !isReady || !socket || socket.readyState !== WebSocket.OPEN) {
            return;
          }
          const channel = event.inputBuffer.getChannelData(0);
          const encoded = encodePcm16Base64(channel, inputCtx.sampleRate || LIVE_INPUT_SAMPLE_RATE);
          if (encoded) {
            try {
              socket.send(JSON.stringify({ type: "audio", data: encoded }));
            } catch { /* ignore transient send error */ }
          }
        };
        inputSource.connect(inputNode);
        inputNode.connect(inputCtx.destination);
      }
    } catch (err) {
      releaseMediaAndSocket(false);
      throw err;
    }
  }

  async function start() {
    const myGen = ++generation;
    rememberLiveVoiceConsent();
    releaseMediaAndSocket(false);
    muted = false;
    finishTurn(true);
    elapsedSec = 0;
    errorText = "";
    endedText = "";
    showPlanLink = false;
    setState("connecting");
    attachBackgroundGuards();
    render();

    if (document.hidden) {
      stop({ silent: true });
      return;
    }

    // Unlock Web Audio playback synchronously inside the tap gesture before any await,
    // because iOS Safari drops transient user activation across network and permission awaits.
    unlockOutputAudio();

    const boardData = await getBoard();
    if (myGen !== generation || !dialog.open || document.hidden) {
      if (myGen === generation && document.hidden) stop({ silent: true });
      return;
    }
    if (!boardData?.boardId) {
      return fail("ボードを取得できません。読み込み後にもう一度お試しください。");
    }
    if (!boardData.hayateUsesLiveVoice) {
      return fail("リアルタイム音声会話は現在利用できません。文字入力または音声テキスト入力をご利用ください。");
    }

    let grant;
    try {
      const projectId = getProjectId?.();
      grant = await liveBoard.api("live/session", "POST", {
        consent: true,
        workspace: true,
        boardId: boardData.boardId,
        companion: companion.id,
        ...(projectId ? { projectId } : {}),
        ...(screen ? { screen } : {}),
      });
    } catch (error) {
      if (myGen !== generation || !dialog.open) return;
      if (error?.status === 429 && error.message) {
        return fail(error.message, { planLink: error.code !== "AI_USER_RATE_LIMITED" });
      }
      return fail(error?.message || "音声会話セッションを開始できませんでした。");
    }
    if (myGen !== generation || !dialog.open || document.hidden) {
      if (myGen === generation && document.hidden) stop({ silent: true });
      return;
    }

    sessionId = grant.sessionId || "";
    maxDurationSec = Number(grant.maxDurationSec) || 180;
    if (grant.companion?.voiceLabel) currentVoiceLabel = grant.companion.voiceLabel;
    if (grant.companion?.voicePreset) currentVoicePreset = grant.companion.voicePreset;
    render();

    try {
      await startMicCapture(myGen);
    } catch (err) {
      if (myGen !== generation || !dialog.open) return;
      const denied = err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError";
      return fail(
        denied
          ? "マイクの許可が必要です。ブラウザの設定を確認するか、文字入力をご利用ください。"
          : "このブラウザではマイク入力を開始できませんでした。文字入力をご利用ください。",
      );
    }
    if (myGen !== generation || !dialog.open || document.hidden) {
      if (myGen === generation && document.hidden) stop({ silent: true });
      return;
    }

    const wsBase = location.origin.replace(/^http/i, (m) => (m.toLowerCase() === "https" ? "wss" : "ws"));
    const wsUrl = `${wsBase}${grant.wsPath}`;
    const protocols = buildLiveWebSocketProtocols(grant.ticket);
    if (!protocols) {
      return fail("音声会話の認証チケットを取得できませんでした。");
    }
    let ws;
    try {
      ws = new WebSocket(wsUrl, protocols);
    } catch {
      return fail("音声会話の WebSocket 接続を開始できませんでした。");
    }
    socket = ws;

    ws.addEventListener("message", (event) => {
      if (myGen !== generation || !dialog.open || socket !== ws) return;
      let msg;
      try {
        msg = JSON.parse(typeof event.data === "string" ? event.data : "");
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "ready") {
        isReady = true;
        workspace = msg.workspace === true && Boolean(getSelection);
        if (msg.companion?.voiceLabel) currentVoiceLabel = msg.companion.voiceLabel;
        if (msg.companion?.voicePreset) currentVoicePreset = msg.companion.voicePreset;
        if (msg.maxDurationSec) maxDurationSec = Number(msg.maxDurationSec) || maxDurationSec;
        setState(muted ? "muted" : "listening");
        clearInterval(clockTimer);
        clockTimer = setInterval(() => {
          elapsedSec += 1;
          updateLiveView();
        }, 1000);
        render();
        return;
      }
      if (msg.type === "inputTranscript" && typeof msg.text === "string") {
        userCaption = (userCaption + msg.text).trim();
        updateLiveView();
        return;
      }
      if ((msg.type === "outputTranscript" || msg.type === "text") && typeof msg.text === "string") {
        assistantCaption = (assistantCaption + msg.text).trim();
        if (!toolTurn?.hasProposal?.() && hayateRequestsConfirmation(assistantCaption)) {
          suppressConfirmation = true;
          stopPlayback();
        }
        updateLiveView();
        return;
      }
      if (msg.type === "audio" && typeof msg.data === "string") {
        if (suppressConfirmation) return;
        if (state !== "speaking") setState("speaking");
        updateLiveView();
        playAudioChunk(msg.data);
        return;
      }
      if (msg.type === "interrupted") {
        stopPlayback();
        // A barge-in can start a new transcript before turnComplete.
        finishTurn();
        setState(muted ? "muted" : "listening");
        updateLiveView();
        return;
      }
      if (msg.type === "toolActivity") {
        setState("thinking");
        updateLiveView();
        return;
      }
      if (msg.type === "result" && msg.result) {
        toolTurn ??= {};
        onResult?.(msg.result, { userText: userCaption, notify: resultNotifier() }, toolTurn);
        return;
      }
      if (msg.type === "turnComplete") {
        finishTurn();
        setState(muted ? "muted" : "listening");
        updateLiveView();
        return;
      }
      if (msg.type === "closed") {
        finishTurn();
        releaseMediaAndSocket(false);
        endedText =
          typeof msg.message === "string" && msg.message.trim()
            ? msg.message.trim()
            : liveStateLabel("ended", companion.name);
        setState("ended");
        render();
        return;
      }
      if (msg.type === "error") {
        fail(typeof msg.message === "string" ? msg.message : "音声会話が中断されました。");
      }
    });

    ws.addEventListener("error", () => {
      if (myGen !== generation || state === "idle" || state === "error" || state === "ended") return;
      fail("音声接続が途切れました。もう一度お試しください。");
    });

    ws.addEventListener("close", () => {
      if (myGen !== generation || state === "idle" || state === "error" || state === "ended") return;
      if (!isReady) {
        fail("音声会話サーバーに接続できませんでした。もう一度お試しください。");
      } else {
        finishTurn();
        releaseMediaAndSocket(false);
        setState("idle");
      }
    });
  }

  function normalizePolicy(raw) {
    const maxSec = Number(raw?.maxDurationSec) || 180;
    const monthlyLimitSec =
      raw && raw.monthlyLimitSec !== undefined
        ? (raw.monthlyLimitSec === null ? null : Math.max(0, Math.floor(Number(raw.monthlyLimitSec) || 0)))
        : 180;
    const remainingSec =
      monthlyLimitSec === null
        ? null
        : typeof raw?.remainingSec === "number"
          ? Math.max(0, Math.floor(raw.remainingSec))
          : monthlyLimitSec;
    return { maxDurationSec: maxSec, monthlyLimitSec, remainingSec };
  }

  function open({ skipConfirm = false } = {}) {
    if (state !== "idle") return;
    const overviewPolicy = typeof liveBoard !== "undefined" ? liveBoard.overview?.()?.liveVoicePolicy : null;
    if (overviewPolicy?.maxDurationSec) {
      voicePolicy = normalizePolicy(overviewPolicy);
      maxDurationSec = voicePolicy.maxDurationSec;
    }
    if (skipConfirm || hasLiveVoiceConsent()) {
      void start();
      return;
    }
    setState("confirm");
    render();
    stage.querySelector("[data-live-start]")?.focus();
    if (!overviewPolicy) {
      void Promise.resolve(getBoard?.())
        .then((boardData) => {
          if (state !== "confirm" || !boardData?.liveVoicePolicy?.maxDurationSec) return;
          voicePolicy = normalizePolicy(boardData.liveVoicePolicy);
          maxDurationSec = voicePolicy.maxDurationSec;
          render();
        })
        .catch(() => {});
    }
  }

  function stop({ silent = false } = {}) {
    generation++;
    finishTurn(silent);
    releaseMediaAndSocket(true);
    setState("idle");
  }

  return {
    open,
    stop,
    syncSelection,
    resultNotifier,
    sendText,
    suggest(text) {
      if (!isReady) return;
      prompt = text;
      updateLiveView();
    },
    isActive: () => state !== "idle",
    isConnected: () => isReady && (state === "listening" || state === "thinking" || state === "speaking" || state === "muted"),
    sessionId: () => sessionId,
  };
}

if (typeof window !== "undefined") {
  window.takaHayateLive = {
    LIVE_INPUT_SAMPLE_RATE,
    LIVE_OUTPUT_SAMPLE_RATE,
    LIVE_CONSENT_STORAGE_SLOT,
    LIVE_WS_SUBPROTOCOL,
    LIVE_WS_TICKET_PREFIX,
    buildLiveWebSocketProtocols,
    shouldAutoStopLiveOnHidden,
    formatLiveDurationJp,
    formatLiveConfirmDisclosure,
    resolveOrbHoldAction,
    encodePcm16Base64,
    decodePcm16ToFloat32,
    liveStateLabel,
    formatLiveElapsed,
    hasLiveVoiceConsent,
    rememberLiveVoiceConsent,
    createHayateLiveController,
  };
}
