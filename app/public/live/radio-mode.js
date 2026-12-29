// Hands-free Radio / Briefing mode: reads morning summary and open Todo items aloud
// via SpeechSynthesis (with caption fallback) and lets users dictate & confirm replies.
(() => {
  const RATES = [1, 1.25, 1.5];

  function sanitizeForSpeech(raw) {
    if (typeof raw !== "string") return "";
    return raw
      .replace(/```[\s\S]*?```/g, "コードブロックあり。")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1（リンクあり）")
      .replace(/https?:\/\/[^\s<>"{}|\\^`[\]]+/g, "リンクあり")
      .replace(/[#*_`>~]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 400);
  }

  function nextSpeechRate(current) {
    const idx = RATES.indexOf(Number(current));
    return RATES[(idx + 1) % RATES.length];
  }

  function buildBriefingSegments(overview, snoozedIds = []) {
    const segments = [];
    const snoozed = new Set(snoozedIds);
    const tasks = Array.isArray(overview?.tasks) ? overview.tasks : [];
    const agentsById = new Map((overview?.agents || []).map((a) => [a.id, a.name]));

    const openQuestions = tasks.filter(
      (t) =>
        t.status === "waiting_for_input" &&
        t.latestKind === "question" &&
        !t.sharedProject &&
        !snoozed.has(t.latestEventId ?? t.id),
    );
    const inProgress = tasks.filter((t) => t.status === "in_progress" && !t.sharedProject);
    const completed = tasks.filter((t) => t.status === "completed" && !t.sharedProject);

    const introParts = [];
    if (openQuestions.length) {
      introParts.push(`確認待ちの Todo が ${openQuestions.length} 件あります。`);
    } else {
      introParts.push("いま返信待ちの Todo はありません。");
    }
    if (inProgress.length) {
      introParts.push(`AI が進行中のタスクは ${inProgress.length} 件です。`);
    }
    if (completed.length) {
      introParts.push(`完了済みタスクは ${completed.length} 件あります。`);
    }
    segments.push({
      kind: "summary",
      id: "summary",
      title: "現在の状況サマリー",
      speaker: "サマリー",
      text: introParts.join(" "),
      canReply: false,
    });

    openQuestions.forEach((t, index) => {
      const agentName =
        agentsById.get(t.agentId || t.assignedAgentId) || t.assignedAgentName || "担当 AI";
      const cleanQuestion = sanitizeForSpeech(t.message || t.latestMessage || t.description || "");
      const opts =
        Array.isArray(t.replyOptions) && t.replyOptions.length
          ? ` 返信候補は ${t.replyOptions.slice(0, 3).map(sanitizeForSpeech).join("、")} です。`
          : "";
      segments.push({
        kind: "question",
        id: t.id,
        version: t.version,
        questionId: t.latestEventId,
        questionType: t.questionType || null,
        title: t.title,
        speaker: agentName,
        text: `${index + 1}件目。${agentName}から「${sanitizeForSpeech(t.title)}」の確認です。${cleanQuestion}${opts}`,
        canReply: !t.paused && t.canReply !== false,
      });
    });

    return segments;
  }

  let activeDialog = null;

  function openRadioMode(sourceOverview, { playOnOpen = false, dismiss } = {}) {
    if (typeof document === "undefined") return null;
    if (activeDialog?.open) {
      activeDialog.focus?.();
      return activeDialog;
    }
    const overview =
      sourceOverview || (typeof liveBoard !== "undefined" ? liveBoard.overview?.() : null);
    const snoozedIds =
      typeof liveBoard !== "undefined" && typeof liveBoard.snoozed === "function"
        ? liveBoard.snoozed().map((s) => s.questionId)
        : [];
    const segments = buildBriefingSegments(overview, snoozedIds);
    if (dismiss) {
      for (const item of liveBoard.morningItems()) {
        segments.push({ ...item, text: item.text + sanitizeForSpeech(item.title), canReply: false });
      }
    }
    const speechSupported =
      typeof window !== "undefined" &&
      typeof window.speechSynthesis?.speak === "function" &&
      typeof window.SpeechSynthesisUtterance === "function";

    let index = 0;
    let rate = 1;
    let playing = false;
    let recognition = null;
    let pendingReplyText = "";
    let submitting = false;

    const dialog = document.createElement("dialog");
    dialog.className = "radio-briefing-dialog";
    dialog.setAttribute("aria-labelledby", "radio-briefing-title");
    dialog.innerHTML = `<div class="radio-briefing__head">
        <div>
          <span class="radio-briefing__eyebrow">ラジオ／ブリーフィング</span>
          <h2 id="radio-briefing-title" tabindex="-1">耳で聴いて声で返す</h2>
        </div>
        <button type="button" class="radio-briefing__close" aria-label="閉じる">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <div class="radio-briefing__progress">
        <span class="radio-briefing__counter"></span>
        <span class="radio-briefing__speaker"></span>
      </div>
      <div class="radio-briefing__card">
        <strong class="radio-briefing__seg-title"></strong>
        <p class="radio-briefing__caption"></p>
        <p class="radio-briefing__fallback" role="status" hidden>このブラウザは音声読み上げに未対応のため、字幕表示で進行します。</p>
      </div>
      <div class="radio-briefing__controls">
        <button type="button" data-radio-prev aria-label="前の項目">前へ</button>
        <button type="button" data-radio-play class="radio-briefing__play">再生</button>
        <button type="button" data-radio-next aria-label="次の項目">次へ</button>
        <button type="button" data-radio-rate aria-label="再生速度を変更">1.0x</button>
      </div>
      <div data-radio-actions hidden>
        <button type="button" data-radio-action class="radio-briefing__mic"></button>
        <div data-radio-result role="status"></div>
      </div>
      <div class="radio-briefing__reply" hidden>
        <div class="radio-briefing__reply-bar">
          <button type="button" data-radio-dictate class="radio-briefing__mic">声で返信を吹き込む</button>
          <span class="radio-briefing__reply-status" role="status" aria-live="polite"></span>
        </div>
        <div class="radio-briefing__decision" hidden role="group" aria-label="判断を選択"></div>
        <div class="radio-briefing__draft" hidden>
          <label>認識された返信（送信前に確認・編集できます）
            <textarea rows="2" maxlength="5000"></textarea>
          </label>
          <div class="radio-briefing__draft-actions">
            <button type="button" data-radio-retry>やり直す</button>
            <button type="button" data-radio-send class="radio-briefing__send">この内容で送信</button>
          </div>
        </div>
      </div>`;

    document.body.append(dialog);
    activeDialog = dialog;

    const counterEl = dialog.querySelector(".radio-briefing__counter");
    const speakerEl = dialog.querySelector(".radio-briefing__speaker");
    const segTitleEl = dialog.querySelector(".radio-briefing__seg-title");
    const captionEl = dialog.querySelector(".radio-briefing__caption");
    const fallbackEl = dialog.querySelector(".radio-briefing__fallback");
    const prevBtn = dialog.querySelector("[data-radio-prev]");
    const playBtn = dialog.querySelector("[data-radio-play]");
    const nextBtn = dialog.querySelector("[data-radio-next]");
    const rateBtn = dialog.querySelector("[data-radio-rate]");
    const replyBox = dialog.querySelector(".radio-briefing__reply");
    const dictateBtn = dialog.querySelector("[data-radio-dictate]");
    const statusEl = dialog.querySelector(".radio-briefing__reply-status");
    const draftBox = dialog.querySelector(".radio-briefing__draft");
    const decisionBox = dialog.querySelector(".radio-briefing__decision");
    const draftInput = draftBox.querySelector("textarea");
    const retryBtn = dialog.querySelector("[data-radio-retry]");
    const sendBtn = dialog.querySelector("[data-radio-send]");
    const actions = dialog.querySelector("[data-radio-actions]");
    const action = dialog.querySelector("[data-radio-action]");
    const result = dialog.querySelector("[data-radio-result]");
    let selectedDecision = "";
    let speechToken = 0;

    let startTimer;
    fallbackEl.hidden = speechSupported;
    playBtn.disabled = !speechSupported;
    playBtn.setAttribute("aria-pressed", "false");

    function stopSpeech() {
      speechToken++;
      clearTimeout(startTimer);
      playing = false;
      try {
        // A delayed close event must not cancel a freshly reopened briefing.
        if (activeDialog === dialog) window.speechSynthesis?.cancel();
      } catch {
        /* Ignore synthesis cancel failures. */
      }
      playBtn.textContent = "再生";
      playBtn.setAttribute("aria-pressed", "false");
    }

    function stopDictation() {
      if (recognition) {
        try {
          recognition.abort?.();
        } catch {
          /* Ignore abort failures. */
        }
        recognition = null;
      }
      dictateBtn.disabled = false;
    }

    function renderDecisionChoices(seg) {
      decisionBox.replaceChildren();
      selectedDecision = "";
      const pairs =
        seg.questionType === "review"
          ? [
              ["approve", "承認"],
              ["request_changes", "修正依頼"],
            ]
          : seg.questionType === "permission"
            ? [
                ["allow", "許可"],
                ["deny", "拒否"],
              ]
            : [];
      decisionBox.hidden = pairs.length === 0;
      for (const [val, label] of pairs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.decisionValue = val;
        btn.setAttribute("aria-pressed", "false");
        btn.textContent = label;
        btn.onclick = () => {
          selectedDecision = val;
          draftBox.hidden = false;
          for (const b of decisionBox.querySelectorAll("button")) {
            b.setAttribute("aria-pressed", String(b.dataset.decisionValue === val));
          }
        };
        decisionBox.append(btn);
      }
    }

    function renderSegment(statusMessage = "") {
      const seg = segments[index] || segments[0];
      counterEl.textContent = `${index + 1} / ${segments.length}`;
      speakerEl.textContent = seg.speaker;
      segTitleEl.textContent = seg.title;
      captionEl.textContent = seg.text;
      prevBtn.disabled = index <= 0;
      nextBtn.disabled = index >= segments.length - 1;
      rateBtn.textContent = rate.toFixed(rate % 1 === 0 ? 1 : 2) + "x";
      if (dismiss) {
        actions.hidden = seg.kind === "question";
        action.hidden = Boolean(seg.result);
        action.textContent = seg.kind === "summary" ? "朝の報告を確認済みにする"
          : seg.kind === "owner" ? "完了にする" : "通知を確認済みにする";
        result.textContent = seg.result || statusMessage || "";
      }
      replyBox.hidden = !seg.canReply;
      renderDecisionChoices(seg);
      draftBox.hidden = !pendingReplyText;
      draftInput.value = pendingReplyText;
      statusEl.textContent = statusMessage;
    }

    function speakCurrent() {
      if (submitting || !speechSupported || !dialog.open || activeDialog !== dialog) return;
      stopSpeech();
      const seg = segments[index];
      if (!seg) return;
      const token = speechToken;
      fallbackEl.hidden = true;
      function failed() {
        if (token !== speechToken) return;
        stopSpeech();
        fallbackEl.textContent = "読み上げを開始できないか、中断されました。「再生」で再試行するか、字幕でご確認ください。";
        fallbackEl.hidden = false;
      }
      try {
        const utter = new window.SpeechSynthesisUtterance(seg.text);
        utter.lang = "ja-JP";
        utter.rate = rate;
        playing = true;
        playBtn.textContent = "停止";
        playBtn.setAttribute("aria-pressed", "true");
        utter.onstart = () => {
          if (token === speechToken) clearTimeout(startTimer);
        };
        utter.onend = () => {
          if (token !== speechToken || !playing || !dialog.open) return;
          if (index < segments.length - 1) {
            index++;
            pendingReplyText = "";
            renderSegment();
            speakCurrent();
          } else {
            stopSpeech();
          }
        };
        utter.onerror = failed;
        // Some engines silently ignore speak() when playback is restricted.
        startTimer = setTimeout(failed, 8000);
        window.speechSynthesis.speak(utter);
      } catch {
        failed();
      }
    }

    if (dismiss) action.onpointerdown = action.onfocus = () => { if (playing) stopSpeech(); };
    if (dismiss) action.onclick = async () => {
      const seg = segments[index];
      if (submitting || seg.result || seg.kind === "question") return;
      stopSpeech();
      stopDictation();
      submitting = true;
      action.disabled = prevBtn.disabled = nextBtn.disabled = playBtn.disabled = true;
      const busyLabel = "記録しています…";
      result.style.visibility = "hidden";
      window.takaLoading?.setButtonBusy(action, true, busyLabel);
      try {
        const current = liveBoard.overview();
        if (current?.boardId !== overview.boardId || current.today !== overview.today)
          throw Error("朝の報告を開き直してください。");
        if (seg.kind === "summary") {
          dismiss();
          seg.result = "朝の報告を確認済みにしました。";
        } else {
          await liveBoard.saveMorningItem(overview.boardId, seg);
          seg.result = seg.kind === "owner" ? "完了を記録しました。" : "通知を確認済みにしました。";
        }
        action.hidden = true;
        result.textContent = seg.result;
      } catch (err) {
        const msg = err.message || "記録できませんでした。もう一度お試しください。";
        result.textContent = msg;
        window.takaToast?.error(msg, { source: "radio-mode" });
      } finally {
        submitting = false;
        result.style.visibility = "";
        window.takaLoading?.setButtonBusy(action, false, busyLabel);
        action.disabled = false;
        prevBtn.disabled = index <= 0;
        nextBtn.disabled = index >= segments.length - 1;
        playBtn.disabled = !speechSupported;
        if (dialog.open) {
          const target = !seg.result ? action : !nextBtn.disabled ? nextBtn : prevBtn.disabled ? rateBtn : prevBtn;
          if (document.activeElement === document.body || document.activeElement === action || document.activeElement === dialog)
            target.focus({ preventScroll: true });
        }
      }
    };

    playBtn.onclick = () => {
      if (playing) stopSpeech();
      else speakCurrent();
    };
    prevBtn.onclick = () => {
      if (index <= 0) return;
      stopDictation();
      pendingReplyText = "";
      index--;
      renderSegment();
      if (playing) speakCurrent();
    };
    nextBtn.onclick = () => {
      if (index >= segments.length - 1) return;
      stopDictation();
      pendingReplyText = "";
      index++;
      renderSegment();
      if (playing) speakCurrent();
    };
    rateBtn.onclick = () => {
      rate = nextSpeechRate(rate);
      rateBtn.textContent = rate.toFixed(rate % 1 === 0 ? 1 : 2) + "x";
      if (playing) speakCurrent();
    };

    dictateBtn.onclick = () => {
      stopSpeech();
      stopDictation();
      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Recognition) {
        draftBox.hidden = false;
        statusEl.textContent = "音声認識に未対応のため、下に直接入力して送信できます。";
        draftInput.focus();
        return;
      }
      const rec = new Recognition();
      recognition = rec;
      rec.lang = "ja-JP";
      const baseReplyText = pendingReplyText;
      dictateBtn.disabled = true;
      statusEl.textContent = "聞き取り中…話し終わるとプレビューに表示されます。";
      rec.onresult = (event) => {
        if (recognition !== rec || !dialog.open) return;
        const spoken = (
          typeof window !== "undefined" && typeof window.takaVoicePtt?.extractVoiceTranscript === "function"
            ? window.takaVoicePtt.extractVoiceTranscript(event.results)
            : event.results?.[event.resultIndex]?.[0]?.transcript || ""
        ).trim();
        if (!spoken) return;
        pendingReplyText = baseReplyText ? baseReplyText + " " + spoken : spoken;
        draftInput.value = pendingReplyText;
        draftBox.hidden = false;
        statusEl.textContent = "内容を確認して「この内容で送信」を押してください。";
      };
      rec.onerror = () => {
        if (recognition !== rec || !dialog.open) return;
        const msg = "音声を認識できませんでした。下の欄から入力することもできます。";
        statusEl.textContent = msg;
        window.takaToast?.error(msg, { source: "radio-mode" });
        draftBox.hidden = false;
        stopDictation();
      };
      rec.onend = () => {
        if (recognition !== rec || !dialog.open) return;
        stopDictation();
      };
      try {
        rec.start();
      } catch {
        const msg = "マイクを開始できませんでした。";
        statusEl.textContent = msg;
        window.takaToast?.error(msg, { source: "radio-mode" });
        draftBox.hidden = false;
        stopDictation();
      }
    };

    draftInput.oninput = () => {
      pendingReplyText = draftInput.value;
    };
    retryBtn.onclick = () => {
      pendingReplyText = "";
      draftInput.value = "";
      draftBox.hidden = true;
      statusEl.textContent = "下書きをクリアしました。";
    };
    sendBtn.onclick = async () => {
      const seg = segments[index];
      const message = draftInput.value.trim();
      if (!seg?.canReply || submitting) return;
      if ((seg.questionType === "review" || seg.questionType === "permission") && !selectedDecision) {
        const msg = "判断（承認／修正依頼・許可／拒否）を選んでから送信してください。";
        statusEl.textContent = msg;
        window.takaToast?.error(msg, { source: "radio-mode" });
        return;
      }
      if (!message && !selectedDecision) return;
      submitting = true;
      sendBtn.disabled = true;
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      dictateBtn.disabled = true;
      retryBtn.disabled = true;
      for (const b of decisionBox.querySelectorAll("button")) b.disabled = true;
      statusEl.textContent = "送信しています…";
      try {
        const payload = { version: seg.version, questionId: seg.questionId, message };
        if (seg.questionType === "review" && selectedDecision)
          payload.reviewDecision = selectedDecision;
        if (seg.questionType === "permission" && selectedDecision)
          payload.permissionDecision = selectedDecision;
        await liveBoard.api(seg.id + "/replies", "POST", payload);
        await liveBoard.syncAfterSave();
        seg.canReply = false;
        pendingReplyText = "";
        if (!dialog.open) return;
        draftBox.hidden = true;
        window.takaPulse?.("sent");
        if (index < segments.length - 1) {
          index++;
          renderSegment("返信を送信しました。");
        } else {
          renderSegment("すべての項目を確認しました。");
        }
      } catch (err) {
        if (!dialog.open) return;
        const msg = err?.message || "送信に失敗しました。";
        statusEl.textContent = msg;
        window.takaToast?.error(msg, { source: "radio-mode" });
      } finally {
        submitting = false;
        if (!dialog.open) return;
        sendBtn.disabled = false;
        prevBtn.disabled = index <= 0;
        nextBtn.disabled = index >= segments.length - 1;
        dictateBtn.disabled = Boolean(recognition);
        retryBtn.disabled = false;
        for (const b of decisionBox.querySelectorAll("button")) b.disabled = false;
      }
    };

    const onPageLeave = () => {
      stopSpeech();
      stopDictation();
    };
    window.addEventListener?.("pagehide", onPageLeave);
    window.addEventListener?.("hashchange", onPageLeave);

    dialog.querySelector(".radio-briefing__close").onclick = () => dialog.close();
    dialog.onclose = () => {
      window.removeEventListener?.("pagehide", onPageLeave);
      window.removeEventListener?.("hashchange", onPageLeave);
      stopSpeech();
      stopDictation();
      dialog.remove();
      if (activeDialog === dialog) {
        activeDialog = null;
        if (segments[0].result && liveBoard.boardId() === overview.boardId)
          document.querySelector("#notice-heading")?.focus({ preventScroll: true });
      }
    };

    renderSegment();
    dialog.showModal();
    dialog.querySelector("#radio-briefing-title")?.focus({ preventScroll: true });
    if (playOnOpen) speakCurrent();
    return dialog;
  }

  function makeTriggerButton(extraClass = "") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = extraClass
      ? `radio-briefing-trigger ${extraClass}`
      : "radio-briefing-trigger";
    btn.setAttribute("aria-label", "ラジオモードで聴いて返す");
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13a8 8 0 0 1 16 0v4a2 2 0 0 1-2 2h-1a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3M4 13h3a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2z"/></svg><span>聴いて返す</span>';
    btn.onclick = () => openRadioMode();
    return btn;
  }

  function ensureTrigger() {
    if (typeof document === "undefined" || !document.body?.hasAttribute("data-authenticated")) return;
    const tools = document.querySelector("#page-todo .deck-tools");
    if (tools && !tools.querySelector(".radio-briefing-trigger")) {
      tools.append(makeTriggerButton("radio-briefing-trigger--mobile"));
    }
    const title = document.querySelector("#page-todo > .title");
    if (title && !title.querySelector(".radio-briefing-trigger")) {
      title.append(makeTriggerButton("radio-briefing-trigger--desktop"));
    }
  }

  const api = {
    RATES,
    sanitizeForSpeech,
    nextSpeechRate,
    buildBriefingSegments,
    open: openRadioMode,
    ensureTrigger,
  };
  if (typeof window !== "undefined") {
    window.takaRadioMode = api;
    ensureTrigger();
  }
})();
