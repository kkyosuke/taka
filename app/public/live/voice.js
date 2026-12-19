let activeDictation;
function enableVoice(field, host, request = false) {
  const button = document.createElement("button");
  button.type = "button";
  // The full-screen Hayate dialog draws both states with its own CSS mask.
  const inlineIcon = !host.closest(".hayate-ask");
  button.className = inlineIcon ? "voice-button icon-button" : "voice-button";
  function setRecording(recording) {
    if (inlineIcon) button.innerHTML = recording ? actionIcons.stop : actionIcons.mic;
    button.setAttribute("aria-label", recording ? "停止" : "音声入力");
    button.title = recording ? "音声入力を停止" : "音声入力（ブラウザの認識サービスを使用）";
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
  button.onclick = () => {
    if (field.readOnly || field.disabled) return;
    if (button.classList.contains("voice-active")) return activeDictation?.stop();
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return alert("このブラウザでは音声入力を利用できません。キーボードのマイクをお試しください。");
    if (!confirm("音声はブラウザの音声認識サービスに送られる場合があります。日本語で入力しますか？")) return;
    activeDictation?.abort();
    const recognition = new Recognition();
    activeDictation = recognition;
    recognition.lang = "ja-JP";
    setRecording(true);
    const abort = () => {
      if (activeDictation !== recognition) return;
      recognition.onresult = null;
      recognition.abort();
      finish();
    };
    function finish() {
      setRecording(false);
      if (activeDictation === recognition) activeDictation = null;
      window.removeEventListener("hashchange", abort);
      field.form?.removeEventListener("submit", abort);
      observer.disconnect();
    }
    const available = () => field.isConnected && !field.readOnly && !field.disabled &&
      !field.closest("[inert]") && field.getClientRects().length;
    const observer = new MutationObserver(() => { if (!available()) abort(); });
    observer.observe(document.body, { childList:true, subtree:true, attributes:true, attributeFilter:["hidden","inert","disabled","open"] });
    window.addEventListener("hashchange", abort);
    field.form?.addEventListener("submit", abort);
    recognition.onend = finish;
    recognition.onerror = e => {
      const notify = activeDictation === recognition && e.error !== "aborted" && available();
      finish();
      if (notify) alert("音声を認識できませんでした。マイクの権限を確認するか、文字で入力してください。");
    };
    recognition.onresult = event => {
      if (activeDictation !== recognition || !available()) return;
      const text = event.results[event.resultIndex][0].transcript;
      const appended = field.value + text;
      if (field.maxLength >= 0 && appended.length > field.maxLength) return alert("文字数の上限を超えるため追加できません。");
      if (field.closest(".hayate-ask")) field.dataset.dictated="true";
      field.value = appended;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    try { recognition.start(); }
    catch { finish(); alert("マイクを開始できません。文字で入力してください。"); }
  };
}
