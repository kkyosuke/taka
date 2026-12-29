// Visual and tactile preferences belong to this browser. Never request GPS.
(() => {
  const sky = document.querySelector("#mobile-sky");
  const form = document.querySelector("#display-settings");
  const {theme, region, haptics, companion, homeIcon, landscape, textSize, handedness, deskMonitorAuto, gyroParallax, shakeAction} = form.elements;
  const weather = form.elements.sky;
  const typePreview = form.querySelector(".text-size-preview");
  // Keep existing string IDs in saved settings; the native range uses numbered stops.
  const textStops = [...form.querySelectorAll("#text-size-stops option")];
  const textById = new Map(textStops.map(stop => [stop.dataset.size, stop]));
  const textByValue = new Map(textStops.map(stop => [stop.value, stop]));
  const defaultStop = textByValue.get(textSize.defaultValue);
  const pickText = () => textByValue.get(textSize.value) ?? defaultStop;
  function setTextScale(node, size) {
    node.style.setProperty("--taka-text-scale", (textById.get(size) ?? defaultStop).dataset.scale);
  }
  const output = form.querySelector("output");
  const character = window.takaCompanion;
  const key = character.key;
  const labels = {clear:"晴れ", cloud:"曇り", rain:"雨", snow:"雪"};
  const defaults = {theme:"auto", sky:"off", region:"130000", haptics:true, companion:character.current.id,
    homeIcon:character.homeIcon, landscape:"auto", textSize:defaultStop.dataset.size, handedness:"right",
    deskMonitorAuto:false, gyroParallax:false, shakeAction:"off"};
  let preferences = {...defaults};
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    for (const select of [theme, region, weather, landscape, handedness, shakeAction]) {
      if (Array.from(select.options).some(o => o.value === saved?.[select.name]))
        preferences[select.name] = saved[select.name];
    }
    if (textById.has(saved?.textSize)) preferences.textSize = saved.textSize;
    if (typeof saved?.haptics === "boolean") preferences.haptics = saved.haptics;
    if (typeof saved?.deskMonitorAuto === "boolean") preferences.deskMonitorAuto = saved.deskMonitorAuto;
    if (typeof saved?.gyroParallax === "boolean") preferences.gyroParallax = saved.gyroParallax;
  } catch { /* Private browsing can disable storage. */ }

  const mobile = matchMedia("(max-width:800px)");
  let request;
  let report = "";
  let nextCheck = 0;
  function preview() {
    const stop = pickText();
    textSize.setAttribute("aria-valuetext", stop.label);
    form.querySelector("#text-size-current").textContent = stop.label;
    setTextScale(typePreview, stop.dataset.size);
    form.querySelector("[data-district]").hidden = weather.value !== "forecast";
    output.textContent = region.value === preferences.region ? report : "";
  }
  async function refresh() {
    sky.dataset.theme = preferences.theme;
    window.takaMobileSky.updateLight();
    request?.abort();
    const {sky: choice, region: code} = preferences;
    if (choice !== "forecast" || !mobile.matches) {
      sky.dataset.weather = choice === "forecast" ? "off" : choice;
      window.takaMobileSky.refreshPhenomena?.();
      report = "";
      return;
    }
    nextCheck = Date.now() + 30 * 60_000;
    const controller = new AbortController();
    request = controller;
    report = "地域の予報を確認中…";
    try {
      const response = await fetch("/api/tasks/forecast/" + code, {signal:controller.signal});
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!Object.hasOwn(labels, result.sky)) throw Error();
      if (controller.signal.aborted) return;
      sky.dataset.weather = result.sky;
      window.takaMobileSky.refreshPhenomena?.();
      report = result.district + " · " + result.day + " · " + labels[result.sky];
    } catch {
      if (controller.signal.aborted) return;
      sky.dataset.weather = "off";
      window.takaMobileSky.refreshPhenomena?.();
      report = "予報を取得できないため、時刻に合わせた空です。";
    }
    if (form.isConnected) preview();
  }
  window.takaPulse = kind => {
    if (!preferences.haptics || reducedMotion.matches || !mobile.matches || document.hidden) return;
    try {
      navigator.vibrate?.({hold:14, skip:8, sent:[12,45,16]}[kind]);
    } catch { /* Haptics must not interrupt a successful reply. */ }
  };
  const settings = document.querySelector("#settings-content");
  function showHomePreview(choice) {
    const image = form.querySelector("[data-home-preview]");
    image.src = character.homeScreen(choice).appleIcon;
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const help = form.querySelector("#home-icon-help");
    const description = homeIcon.checked ? `起動画面も${choice.name}に合わせます。`
      : preferences.homeIcon ? "保存すると標準のアイコンと起動画面に戻ります。"
        : "オンにすると、起動画面も相棒に合わせます。";
    const guide = apple
      ? navigator.standalone || matchMedia("(display-mode: standalone)").matches
        ? "Safariでも同じ設定を保存し、共有メニューからホーム画面に追加し直してください。"
        : "保存後、Safariの共有から「ホーム画面に追加」を選びます。追加済みなら再追加してください。"
      : "反映に時間がかかる場合や、変更の承認・再追加が必要な場合があります。";
    help.textContent = description + (homeIcon.checked || preferences.homeIcon ? "\n" + guide : "");
  }
  let previewTimer = null;
  let speakingPreview = false;
  let previewToken = 0;
  function stopVoicePreview() {
    previewToken++;
    clearTimeout(previewTimer);
    previewTimer = null;
    speakingPreview = false;
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    const btn = form.querySelector("[data-voice-preview]");
    if (btn) {
      btn.setAttribute("aria-pressed", "false");
      const label = btn.querySelector("span");
      if (label) label.textContent = "声を試聴";
    }
  }
  function showVoicePreview(choice) {
    stopVoicePreview();
    const title = form.querySelector("[data-voice-title]");
    const preset = form.querySelector("[data-voice-preset]");
    const style = form.querySelector("[data-voice-style]");
    const status = form.querySelector("[data-voice-status]");
    const voice = choice.voice;
    if (!title || !voice) return;
    title.textContent = `${choice.name}の声`;
    if (preset) preset.textContent = `${voice.label} · ${voice.preset}`;
    if (style) style.textContent = `${voice.style}（リアルタイム音声会話で使用）`;
    if (status) status.textContent = "";
  }
  const previewVoiceBtn = form.querySelector("[data-voice-preview]");
  if (previewVoiceBtn) {
    previewVoiceBtn.addEventListener("click", () => {
      const status = form.querySelector("[data-voice-status]");
      if (speakingPreview) {
        stopVoicePreview();
        if (status) status.textContent = "試聴を停止しました。";
        return;
      }
      const choice = character.step(companion.value, 0);
      const voice = choice.voice;
      if (!voice) return;
      const sampleText = `${choice.name}です。${choice.greeting}`;
      if (typeof window.SpeechSynthesisUtterance !== "function" || !window.speechSynthesis) {
        if (status) {
          status.textContent = `このブラウザは読み上げ試聴に未対応です（音声会話では ${voice.preset} を使用します）。`;
        }
        return;
      }
      stopVoicePreview();
      const token = ++previewToken;
      speakingPreview = true;
      previewVoiceBtn.setAttribute("aria-pressed", "true");
      const btnLabel = previewVoiceBtn.querySelector("span");
      if (btnLabel) btnLabel.textContent = "停止";
      if (status) status.textContent = `${choice.name}（${voice.label}）のイメージを試聴中…`;
      try {
        const utterance = new window.SpeechSynthesisUtterance(sampleText);
        utterance.lang = "ja-JP";
        utterance.pitch = voice.previewPitch;
        utterance.rate = voice.previewRate;
        const finish = () => {
          if (!speakingPreview || token !== previewToken) return;
          stopVoicePreview();
          if (status) status.textContent = `${choice.name}（${voice.label}）の試聴が完了しました。`;
        };
        utterance.onend = finish;
        utterance.onerror = finish;
        window.speechSynthesis.speak(utterance);
        previewTimer = setTimeout(finish, 5000);
      } catch {
        stopVoicePreview();
        if (status) status.textContent = `音声会話では ${choice.name} の声（${voice.preset}）で話します。`;
      }
    });
  }
  window.addEventListener("hashchange", stopVoicePreview);
  function showChoice(picker, choice) {
    if (!picker.querySelector(".companion-preview")) {
      picker.insertAdjacentHTML("beforeend", `
        <button type="button" data-companion-step="-1" aria-label="前のキャラクター">${icon("M15 6l-6 6 6 6")}</button>
        <div class="companion-preview">
          <span role="status"></span>
          <span class="companion-dots" role="img">${character.options.map(() => "<i></i>").join("")}</span>
        </div>
        <button type="button" data-companion-step="1" aria-label="次のキャラクター">${icon("M9 6l6 6-6 6")}</button>`);
    }
    const status = picker.querySelector('[role="status"]');
    if (status.textContent !== choice.name) status.textContent = choice.name;
    const dots = picker.querySelector(".companion-dots");
    const index = character.options.indexOf(choice);
    dots.setAttribute("aria-label", `全${character.options.length}体のうち${index + 1}体目`);
    character.options.forEach((_, i) => dots.children[i].toggleAttribute("data-current", i === index));
  }
  function previewCompanion(direction) {
    const picker = settings.querySelector(".companion-picker");
    if (!picker) return;
    const choice = character.step(companion.value, direction);
    companion.value = choice.id;
    character.showScene(picker.closest(".settings-scene"), choice, landscape.value);
    const image = picker.querySelector(".settings-hayate svg");
    if (image.dataset.companionId !== choice.id) image.replaceWith(character.clone("front", choice.id));
    showChoice(picker, choice);
    showHomePreview(choice);
    showVoicePreview(choice);
  }
  settings.addEventListener("click", event => {
    const button = event.target.closest("button[data-companion-step]");
    if (button) previewCompanion(Number(button.dataset.companionStep));
  });
  function showPreferences() {
    theme.value = preferences.theme;
    region.value = preferences.region;
    weather.value = preferences.sky;
    haptics.checked = preferences.haptics;
    homeIcon.checked = preferences.homeIcon;
    textSize.value = textById.get(preferences.textSize).value;
    companion.value = preferences.companion;
    landscape.value = preferences.landscape;
    handedness.value = preferences.handedness;
    deskMonitorAuto.checked = preferences.deskMonitorAuto;
    gyroParallax.checked = preferences.gyroParallax;
    shakeAction.value = preferences.shakeAction;
    previewCompanion(0);
    haptics.disabled = !navigator.vibrate;
    form.querySelector("[data-vibration]").textContent = !navigator.vibrate
      ? "このブラウザは振動に対応していません。"
      : "長押し・スキップ・返信時に振動します。動きを減らす設定では停止します。";
    preview();
    form.hidden = false;
    mountBoardChoices(form);
  }
  form.addEventListener("display-settings", showPreferences);
  if (form.closest("#settings-content")) showPreferences();
  textSize.addEventListener("input", preview);
  landscape.addEventListener("change", () => previewCompanion(0));
  homeIcon.addEventListener("change", () => showHomePreview(character.step(companion.value, 0)));
  gyroParallax.addEventListener("change", () => {
    if (gyroParallax.checked) void window.takaGyroParallax?.requestPermission?.();
  });
  shakeAction.addEventListener("change", () => {
    if (shakeAction.value !== "off") void window.takaShake?.requestPermission?.();
  });
  form.onchange = preview;
  form.onsubmit = event => {
    event.preventDefault();
    stopVoicePreview();
    preferences = {
      theme:theme.value, region:region.value, sky:weather.value, haptics:haptics.checked,
      companion:character.normalize(companion.value), homeIcon:homeIcon.checked,
      landscape:landscape.value, textSize:pickText().dataset.size, handedness:handedness.value,
      deskMonitorAuto:deskMonitorAuto.checked, gyroParallax:gyroParallax.checked,
      shakeAction:shakeAction.value,
    };
    character.choose(preferences.companion, preferences.landscape);
    let savedLocal = true;
    try {
      localStorage.setItem(key, JSON.stringify(preferences));
      character.applyHomeIcon(preferences.homeIcon);
    } catch {
      savedLocal = false;
      window.takaToast?.error("設定を保存できないため、このページでのみ適用します。", { source: "display-settings" });
    }
    setTextScale(document.body, preferences.textSize);
    document.body.dataset.handedness = preferences.handedness;
    window.takaDeskMonitor?.evaluateOrientation?.();
    window.takaGyroParallax?.setEnabled?.(preferences.gyroParallax);
    window.takaShake?.setAction?.(preferences.shakeAction);
    refresh();
    if (savedLocal) {
      window.takaToast?.success("表示と振動の設定を保存しました。", { source: "display-settings" });
    }
    window.takaSettings.back();
  };
  mobile.addEventListener("change", refresh);
  function checkForecast() {
    if (mobile.matches && preferences.sky === "forecast" && !document.hidden && Date.now() >= nextCheck) refresh();
  }
  setInterval(checkForecast, 60_000);
  document.addEventListener("visibilitychange", checkForecast);
  setTextScale(document.body, preferences.textSize);
  document.body.dataset.handedness = preferences.handedness;
  window.takaGyroParallax?.setEnabled?.(preferences.gyroParallax);
  window.takaShake?.setAction?.(preferences.shakeAction);
  refresh();
})();
