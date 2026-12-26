export default {
  files: {
    detail: "public/live/detail.js",
    hayate: "public/live/hayate.js",
    model: "public/live/model.js",
    projectChoice: "public/live/project-choice.js",
  },
  cases: [
    // 1. model.js: bindReplyOptions focus restoration guard & safe namedItem handling
    [
      "model",
      "    const focused =\n      previous?.contains(document.activeElement) &&\n      document.activeElement.matches?.('input[name=\"reviewDecision\"]')\n        ? document.activeElement.value\n        : null;",
      "    const focused = previous?.contains(document.activeElement) ? document.activeElement.value : null;",
      "frontend-round2-regressions",
    ],
    [
      "model",
      "      const radios = form.elements.namedItem(\"reviewDecision\");\n      const radioList = radios ? (\"length\" in radios ? Array.from(radios) : [radios]) : [];\n      radioList.find((radio) => radio.value === focused)?.focus({ preventScroll: true });",
      "      Array.from(form.elements.namedItem(\"reviewDecision\")).find((radio) => radio.value === focused)?.focus({ preventScroll: true });",
      "frontend-round2-regressions",
    ],
    // 2. model.js: notice ack & undo ETag invalidation & forced sync
    [
      "model",
      "      noticeVersion++;\n      lastBoardEtag = \"\";\n      renderNotices(notices.filter(item => noticeKey(item) !== noticeKey(notice)));",
      "      noticeVersion++;\n      renderNotices(notices.filter(item => noticeKey(item) !== noticeKey(notice)));",
      "frontend-round2-regressions",
    ],
    [
      "model",
      "        noticeVersion++;\n        lastBoardEtag = \"\";\n        dismiss();\n        // Re-read eligibility. A resolved or expired notice must not reappear.\n        await activeBoardRead?.result;\n        await sync(true);",
      "        noticeVersion++;\n        dismiss();\n        await activeBoardRead?.result;\n        await sync();",
      "frontend-round2-regressions",
    ],
    // 3. model.js: api() & fetchBoardResponse() safe non-JSON / null response handling
    [
      "model",
      "    const json = await response.json().catch(() => null);\n    if (json?.code === \"CONSENT_REQUIRED\")\n      location.replace(\"/consent\" + location.hash);\n    if (!response.ok || !json || typeof json !== \"object\") {\n      const failure = Error(json?.error || \"操作に失敗しました。\");\n      failure.status = response.status;\n      failure.code = json?.code;\n      failure.receipt = response.headers.get(\"X-Taka-Trace\");\n      throw failure;\n    }\n    return json;",
      "    const json = await response.json();\n    if (json.code === \"CONSENT_REQUIRED\")\n      location.replace(\"/consent\" + location.hash);\n    if (!response.ok) {\n      const failure = Error(json.error || \"操作に失敗しました。\");\n      failure.status = response.status;\n      failure.code = json.code;\n      failure.receipt = response.headers.get(\"X-Taka-Trace\");\n      throw failure;\n    }\n    return json;",
      "frontend-round2-regressions",
    ],
    [
      "model",
      "    const json = await response.json().catch(() => null);\n    if (json?.code === \"CONSENT_REQUIRED\")\n      location.replace(\"/consent\" + location.hash);\n    if (!response.ok || !json || typeof json !== \"object\") {\n      const failure = Error(json?.error || \"操作に失敗しました。\");\n      failure.status = response.status;\n      failure.code = json?.code;\n      failure.receipt = response.headers.get(\"X-Taka-Trace\");\n      throw failure;\n    }\n    lastBoardEtag = response.headers.get(\"ETag\") || \"\";",
      "    const json = await response.json();\n    if (json.code === \"CONSENT_REQUIRED\")\n      location.replace(\"/consent\" + location.hash);\n    if (!response.ok) {\n      const failure = Error(json.error || \"操作に失敗しました。\");\n      failure.status = response.status;\n      failure.code = json.code;\n      failure.receipt = response.headers.get(\"X-Taka-Trace\");\n      throw failure;\n    }\n    lastBoardEtag = response.headers.get(\"ETag\") || \"\";",
      "frontend-round2-regressions",
    ],
    // 4. model.js: offline outbox enqueue resets radios, dispatches clear & input events
    [
      "model",
      "            for (const radio of choices.querySelectorAll('input[name=\"reviewDecision\"]'))\n              radio.checked = radio.value === \"\";\n            choices.dispatchEvent(new CustomEvent(\"taka-clear-review-decision\", { bubbles: true }));",
      "",
      "frontend-round2-regressions",
    ],
    [
      "model",
      "          if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, \"送信しています…\");\n          form.querySelectorAll(\"button\").forEach((b) => (b.disabled = false));\n          field.dispatchEvent(new Event(\"input\", { bubbles: true }));",
      "          if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, \"送信しています…\");\n          form.querySelectorAll(\"button\").forEach((b) => (b.disabled = false));",
      "frontend-round2-regressions",
    ],
    [
      "model",
      "          if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, \"完了を記録しています…\");\n          form.querySelectorAll(\"button\").forEach((b) => (b.disabled = false));\n          field.dispatchEvent(new Event(\"input\", { bubbles: true }));",
      "          if (submitBtn && !swipeSending) window.takaLoading?.setButtonBusy(submitBtn, false, \"完了を記録しています…\");\n          form.querySelectorAll(\"button\").forEach((b) => (b.disabled = false));",
      "frontend-round2-regressions",
    ],
    // 5. model.js + detail.js: liveBoard.today() & detail deadline highlight
    [
      "model",
      "    boardId: () => data?.boardId,\n    today: () => data?.today,",
      "    boardId: () => data?.boardId,",
      "frontend-round2-regressions",
    ],
    [
      "detail",
      "const tags = `<div class=\"detail-labels\">${planLabels(task, true, liveBoard.today?.())}</div>`;",
      "const tags = `<div class=\"detail-labels\">${planLabels(task, true)}</div>`;",
      "frontend-round2-regressions",
    ],
    // 6. detail.js: bindFollowups uses syncAfterSave()
    [
      "detail",
      "      // The #tasks link uses the board cache. Sync before it is needed.\n      await liveBoard.syncAfterSave();",
      "      // The #tasks link uses the board cache. Sync before it is needed.\n      await liveBoard.sync();",
      "frontend-round2-regressions",
    ],
    // 7. hayate.js: preparing counter covers async prepareHayateImage + hayatePreviewUrl
    [
      "hayate",
      "      preparing++;\n      item.ready = prepareHayateImage(file, media, pickedName)",
      "      item.ready = prepareHayateImage(file, media, pickedName)",
      "frontend-round2-regressions",
    ],
    // 8. hayate.js: discardPreview sets failedUpload unconditionally & waitingBoard guard
    [
      "hayate",
      "  function discardPreview() {\n    failedUpload = true;\n    if (!photos.childElementCount && !prompt.childElementCount && !prompt.textContent) return;\n    photos.replaceChildren();\n    prompt.replaceChildren();\n  }",
      "  function discardPreview() {\n    if (!photos.childElementCount && !prompt.querySelector(\".hayate-ctx-history\")) return;\n    photos.replaceChildren();\n    prompt.replaceChildren();\n    failedUpload = true;\n  }",
      "frontend-round2-regressions",
    ],
    [
      "hayate",
      "      waitingBoard = true;\n      try {\n        await liveBoard.initialRead();\n      } finally {\n        if (ticket === generation) waitingBoard = false;\n      }",
      "      await liveBoard.initialRead();",
      "frontend-round2-regressions",
    ],
    // 9. project-choice.js + hayate.js: pendingId preservation & deferred project lock
    [
      "projectChoice",
      "  let initialized = false, pendingId = null;\n  function update(options, preferred = pendingId ?? items[selected]?.id) {",
      "  let initialized = false, pendingId = null;\n  function update(options, preferred = items[selected]?.id) {",
      "frontend-round2-regressions",
    ],
    [
      "projectChoice",
      "    const index = items.findIndex(item => item.id === id);\n    if (index >= 0) {\n      pendingId = null;\n      selected = index;\n    } else {\n      pendingId = id || null;\n      selected = 0;\n    }",
      "    selected = Math.max(0, items.findIndex(item => item.id === id));",
      "frontend-round2-regressions",
    ],
    [
      "hayate",
      "  function bindBoard(data) {\n    board ??= data.boardId;\n    dialog.dataset.boardId = board;\n    showProjects(data);",
      "  function bindBoard(data) {\n    board ??= data.boardId;\n    dialog.dataset.boardId = board;",
      "frontend-round2-regressions",
    ],
    [
      "hayate",
      "    if (!data.hayateUsesGemini) {\n      chat.discardPreview();\n      answer.textContent = \"今は相棒 AI に接続できません。入力を残しています。しばらくしてからもう一度お試しください。\";\n      return;\n    }\n    lockProjectForSession();",
      "    if (!data.hayateUsesGemini) {\n      chat.discardPreview();\n      answer.textContent = \"今は相棒 AI に接続できません。入力を残しています。しばらくしてからもう一度お試しください。\";\n      return;\n    }",
      "frontend-round2-regressions",
    ],
  ],
};
