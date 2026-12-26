import { agentIconCatalog, renderAgentIconSvg } from "../shared/agent-icons.ts";

type Agent = { connected: boolean };

export function needsAgentGuide(agents: readonly Agent[]) {
  return !agents.some(agent => agent.connected);
}

type Guide = { text: string; note: string; url?: string };
type Provider = {
  id: "chatgpt" | "claude" | "codex" | "other";
  chat: Guide;
  cli?: Guide & { label: string };
};

export function agentGuides(origin: string): Provider[] {
  const endpoint = origin + "/mcp";
  const plugin = "kkyosuke/taka-plugin";
  const note = "コピーした文面をチャットに貼り付けて送信します。接続の許可はTAKAの画面で行ってください。";
  return [
    {
      id: "chatgpt",
      chat: {
        text: "ChatGPTでTAKAを使いたいです。\n次のMCPサーバーをカスタムアプリとして追加し、OAuthで接続する手順を一つずつ教えてください。\n\n" + endpoint,
        url: "https://chatgpt.com/",
        note,
      },
    },
    {
      id: "claude",
      chat: {
        text: "ClaudeでTAKAを使いたいです。\n次のMCPサーバーをカスタムコネクタとして追加し、OAuthで接続する手順を一つずつ教えてください。\n\n" + endpoint,
        url: "https://claude.ai/new",
        note,
      },
      cli: {
        label: "Claude Code用",
        text: "claude plugin marketplace add " + plugin + "\nclaude plugin install taka@taka",
        note: "本番のTAKA用です。実行後にClaude Codeを再起動し、/mcp で taka を選び、接続を許可してください。",
      },
    },
    {
      id: "codex",
      chat: {
        text: "CodexでTAKAを使いたいです。\n次のMCPサーバーを追加し、OAuthでログインする手順を一つずつ教えてください。\n\n" + endpoint,
        note,
      },
      cli: {
        label: "Codex CLI用",
        text: "codex plugin marketplace add " + plugin + "\ncodex plugin add taka@taka\ncodex mcp login taka",
        note: "本番のTAKA用です。ターミナルで実行し、ブラウザでTAKAにログインして接続を許可してください。",
      },
    },
    {
      id: "other",
      chat: {
        text: "このチャットでTAKAを使いたいです。\n次のMCPサーバーにOAuthで接続できますか？ 対応していれば、設定手順を一つずつ教えてください。\n\n" + endpoint,
        note: "使いたいAIのチャットに貼り付けて送信してください。連携にはリモートMCPとOAuthへの対応が必要です。",
      },
    },
  ];
}

function icon(path: string) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
}

function openAgentGuide() {
  const providers = agentGuides(location.origin);
  const dialog = document.createElement("dialog");
  dialog.id = "agent-guide";
  dialog.setAttribute("aria-labelledby", "guide-title");
  dialog.innerHTML = `
    <div class="guide-heading">
      <h2 id="guide-title">連携するエージェントを選択</h2>
      <button class="icon-button" aria-label="閉じる">${icon("M6 6l12 12M6 18 18 6")}</button>
    </div>
    <div role="tablist" aria-label="エージェント">${providers.map(({ id }) => {
      const preset = id === "other" ? null : agentIconCatalog[id];
      return `<button id="guide-${id}" role="tab" aria-controls="guide-panel">
        ${preset ? renderAgentIconSvg(preset.svgInner) : icon("M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 17h7m-3.5-3.5v7")}
        ${preset?.label ?? "その他"}</button>`;
    }).join("")}</div>
    <div role="tabpanel" id="guide-panel">
      <div class="guide-heading">
        <strong id="guide-label"></strong>
        <button class="guide-toggle"></button>
        <button class="icon-button" aria-label="共有" title="共有">${icon("M12 14V2m-5 5 5-5 5 5M6 10H4v11h16V10h-2")}</button>
      </div>
      <div class="guide-stack guide-text"></div>
      <div class="guide-actions">
        <button aria-live="polite"></button>
        <a target="_blank" rel="noopener noreferrer"><span></span>${icon("M6 18 18 6H7m11 0v11")}</a>
      </div>
      <div class="guide-stack guide-notes" role="status"></div>
    </div>`;
  const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const toggle = dialog.querySelector<HTMLButtonElement>(".guide-toggle")!;
  const copy = dialog.querySelector<HTMLButtonElement>(".guide-actions button")!;
  const open = dialog.querySelector("a")!;
  const share = dialog.querySelector<HTMLButtonElement>('[aria-label="共有"]')!;
  share.hidden = typeof navigator.share !== "function";

  // Let the longest variant size each grid, even when it isn't selected.
  const messages = dialog.querySelector<HTMLElement>(".guide-text")!;
  const notes = dialog.querySelector<HTMLElement>(".guide-notes")!;
  const manual = "自動でコピーできませんでした。選択したテキストを手動でコピーしてください。";
  const variants = providers.flatMap(p => p.cli ? [p.chat, p.cli] : [p.chat]);
  for (const guide of variants) {
    const pre = document.createElement("pre");
    pre.textContent = guide.text;
    pre.tabIndex = 0;
    pre.setAttribute("aria-labelledby", "guide-label");
    pre.classList.toggle("guide-command", "label" in guide);
    messages.append(pre);
  }
  for (const note of new Set([...variants.map(v => v.note), manual])) {
    const p = document.createElement("p");
    p.textContent = note;
    notes.append(p);
  }
  function reveal(stack: HTMLElement, text: string) {
    for (const layer of stack.children)
      layer.setAttribute("aria-hidden", String(layer.textContent !== text));
  }

  function select(index: number, command = false) {
    const provider = providers[index];
    const guide = command && provider.cli ? provider.cli : provider.chat;
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
    dialog.querySelector("#guide-panel")!.setAttribute("aria-labelledby", tabs[index].id);
    dialog.querySelector("#guide-label")!.textContent = command ? "ターミナル用コマンド" : "チャットに貼る文面";
    toggle.hidden = !provider.cli;
    if (provider.cli) toggle.textContent = command ? "⇄ チャット用" : "⇄ " + provider.cli.label;
    toggle.onclick = () => select(index, !command);
    reveal(messages, guide.text);
    reveal(notes, guide.note);
    open.hidden = !guide.url;
    if (guide.url) {
      open.href = guide.url;
      open.querySelector("span")!.textContent = tabs[index].textContent.trim() + "を開く";
    } else open.removeAttribute("href");

    const copyLabel = icon("M9 9h12v12H9zM15 5V3H3v12h2") + (command ? "コマンドをコピー" : "文面をコピー");
    copy.innerHTML = copyLabel;
    // If the user switches tabs while clipboard permission is pending, keep the new state.
    copy.onclick = async function write() {
      try {
        await navigator.clipboard.writeText(guide.text);
        if (copy.onclick !== write) return;
        copy.innerHTML = icon("M5 12l4 4L19 6") + "コピーしました";
        reveal(notes, guide.note);
      } catch {
        if (copy.onclick !== write) return;
        copy.innerHTML = copyLabel;
        const pre = messages.querySelector<HTMLPreElement>("pre[aria-hidden=false]")!;
        pre.focus();
        window.getSelection()?.selectAllChildren(pre);
        reveal(notes, manual);
      }
    };
    share.onclick = async () => {
      try {
        await navigator.share({ text: guide.text });
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) share.hidden = true;
      }
    };
  }
  tabs.forEach((tab, index) => {
    tab.onclick = () => select(index);
    tab.onkeydown = event => {
      const count = tabs.length;
      const targets: Record<string, number> = {
        ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count,
        Home: 0, End: count - 1,
      };
      if (!Object.hasOwn(targets, event.key)) return;
      event.preventDefault();
      const target = targets[event.key];
      select(target);
      tabs[target].focus();
    };
  });
  dialog.querySelector<HTMLButtonElement>(".guide-heading button")!.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  select(0);
  tabs[0].autofocus = true;
  document.body.append(dialog);
  dialog.showModal();
}

export function updateAgentGuide(agents: readonly Agent[]) {
  const robot = document.querySelector<HTMLButtonElement>("#connect-agent")!;
  robot.hidden = !needsAgentGuide(agents);
  robot.onclick = openAgentGuide;
  if (robot.hidden) document.querySelector<HTMLDialogElement>("#agent-guide[open]")?.close();
}
