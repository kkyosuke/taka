// Single source of truth for built-in AI agent icon presets and name-based inference.
// Keep this module free of ORM/SDK dependencies so server, UI, and tests share one definition.

export const agentIconServicePresets = [
  "claude",
  "codex",
  "chatgpt",
  "gemini",
  "grok",
  "copilot",
  "cursor",
  "deepseek",
  "perplexity",
  "antigravity",
  "bot",
] as const;

export const agentIconPresetIds = [
  ...agentIconServicePresets,
  "initial",
] as const;

export type AgentIconServicePreset = (typeof agentIconServicePresets)[number];
export type AgentIconPresetId = (typeof agentIconPresetIds)[number];

export type AgentIconPresetMeta = Readonly<{
  id: AgentIconServicePreset;
  label: string;
  background: string;
  svgInner: string;
}>;

export const defaultAgentPalette = Object.freeze([
  "#162747",
  "#cf643d",
  "#5865de",
  "#167064",
] as const);

export const agentIconRevisionPattern =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const AGENT_ICON_MAX_BYTES = 48 * 1024;
export const AGENT_ICON_SIZE = 128;

// Compact, original 24x24 geometric glyphs that remain legible down to 20px.
// Each shape sets fill/stroke explicitly so host page svg styles never distort it.
const openAiPetal =
  '<path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="M10.4 9.5v-3a3 3 0 0 1 5.6-1.5l1.6 2.8"/>';
const chatgptSvg = [0, 60, 120, 180, 240, 300]
  .map((deg) =>
    deg === 0
      ? openAiPetal
      : `<g transform="rotate(${deg} 12 12)">${openAiPetal}</g>`,
  )
  .join("");

export const agentIconCatalog: Readonly<
  Record<AgentIconServicePreset, AgentIconPresetMeta>
> = Object.freeze({
  claude: Object.freeze({
    id: "claude",
    label: "Claude",
    background: "#d97757",
    svgInner:
      '<path fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" d="M12 3.3v17.4M3.3 12h17.4M6.5 6.5l11 11M17.5 6.5l-11 11"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/>',
  }),
  codex: Object.freeze({
    id: "codex",
    label: "Codex",
    background: "#14284a",
    svgInner:
      '<rect x="3.2" y="4.5" width="17.6" height="15" rx="3.4" fill="none" stroke="currentColor" stroke-width="1.95"/><path fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="M7.3 9.4 10.6 12l-3.3 2.6M12.5 14.6h4"/>',
  }),
  chatgpt: Object.freeze({
    id: "chatgpt",
    label: "ChatGPT",
    background: "#108a6d",
    svgInner: chatgptSvg,
  }),
  gemini: Object.freeze({
    id: "gemini",
    label: "Gemini",
    background: "linear-gradient(135deg,#4285f4,#7c4dff)",
    svgInner:
      '<path fill="currentColor" stroke="none" d="M12 2.4c.75 5.8 3.8 8.85 9.6 9.6-5.8.75-8.85 3.8-9.6 9.6-.75-5.8-3.8-8.85-9.6-9.6 5.8-.75 8.85-3.8 9.6-9.6Z"/>',
  }),
  grok: Object.freeze({
    id: "grok",
    label: "Grok",
    background: "#14171f",
    svgInner:
      '<path fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" d="M17.7 9.6A6.5 6.5 0 1 1 14.4 6M4.8 19.2 19.6 4.4"/>',
  }),
  copilot: Object.freeze({
    id: "copilot",
    label: "Copilot",
    background: "#5b3cc4",
    svgInner:
      '<path fill="none" stroke="currentColor" stroke-width="1.95" stroke-linejoin="round" d="M4 13.5c0-4.3 3.4-7.5 8-7.5s8 3.2 8 7.5v2.1a2.6 2.6 0 0 1-2.6 2.6H6.6A2.6 2.6 0 0 1 4 15.6v-2.1Z"/><rect x="6.6" y="10.8" width="4.2" height="4.4" rx="1.6" fill="currentColor" stroke="none"/><rect x="13.2" y="10.8" width="4.2" height="4.4" rx="1.6" fill="currentColor" stroke="none"/>',
  }),
  cursor: Object.freeze({
    id: "cursor",
    label: "Cursor",
    background: "#232a36",
    svgInner:
      '<path fill="currentColor" stroke="none" d="M5.4 3.4 19.4 11.4l-6.1 1.7-2.7 6.5L5.4 3.4Z"/><path fill="currentColor" fill-opacity=".42" stroke="none" d="M5.4 3.4 13.3 13.1l-2.7 6.5L5.4 3.4Z"/>',
  }),
  deepseek: Object.freeze({
    id: "deepseek",
    label: "DeepSeek",
    background: "#3461f3",
    svgInner:
      '<path fill="currentColor" stroke="none" d="M4.2 13.2c0-4.2 3.3-7.2 7.5-7.2 3.5 0 6.1 2 6.8 5.2l2.1-1.5c.4-.3 1 .1.8.6-.5 2.4-2.1 4.1-4.1 4.9-1.4 2.1-3.8 3.2-6.5 3.2-3.9 0-6.6-2.1-6.6-5.2Z"/><circle cx="9.6" cy="11.2" r="1.2" fill="#3461f3" stroke="none"/>',
  }),
  perplexity: Object.freeze({
    id: "perplexity",
    label: "Perplexity",
    background: "#1b7f8e",
    svgInner:
      '<path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M12 3.2v17.6M5.2 7.4h13.6v9.2H5.2zM5.2 7.4 12 12l6.8-4.6M5.2 16.6 12 12l6.8 4.6"/>',
  }),
  antigravity: Object.freeze({
    id: "antigravity",
    label: "Antigravity",
    background: "linear-gradient(135deg,#2563eb,#0ea5e9)",
    svgInner:
      '<path fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" d="M6.4 15.6 12 4.8l5.6 10.8"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4.6 17.8c2.2 1.5 4.8 2.2 7.4 2.2s5.2-.7 7.4-2.2"/>',
  }),
  bot: Object.freeze({
    id: "bot",
    label: "ロボット",
    background: "#2f5d8c",
    svgInner:
      '<path fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" d="M12 3.8v2.7"/><rect x="4.5" y="7" width="15" height="11.5" rx="3.4" fill="none" stroke="currentColor" stroke-width="1.95"/><circle cx="9.4" cy="12.6" r="1.45" fill="currentColor" stroke="none"/><circle cx="14.6" cy="12.6" r="1.45" fill="currentColor" stroke="none"/>',
  }),
});

export const agentIconPresetList: readonly AgentIconPresetMeta[] = Object.freeze(
  agentIconServicePresets.map((id) => agentIconCatalog[id]),
);

const presetSet = new Set<string>(agentIconPresetIds);
const servicePresetSet = new Set<string>(agentIconServicePresets);

export function isAgentIconPreset(value: unknown): value is AgentIconPresetId {
  return typeof value === "string" && presetSet.has(value);
}

export function isAgentIconServicePreset(
  value: unknown,
): value is AgentIconServicePreset {
  return typeof value === "string" && servicePresetSet.has(value);
}

// Ordered so specific products (e.g. "OpenAI Codex") match before broader vendor names ("OpenAI").
const inferenceRules: readonly (readonly [AgentIconServicePreset, RegExp])[] =
  Object.freeze([
    ["codex", /codex|コーデックス/i],
    ["claude", /claude|anthropic|クロード/i],
    ["chatgpt", /chatgpt|openai|(?:^|[^a-z0-9])gpt(?:$|[^a-z]|\d)|チャット\s*gpt/i],
    ["gemini", /gemini|ジェミニ/i],
    ["grok", /grok|グロック|(?:^|[^a-z0-9])xai(?:$|[^a-z0-9])/i],
    ["copilot", /copilot|コパイロット/i],
    ["cursor", /cursor|カーソル/i],
    ["deepseek", /deepseek|ディープシーク/i],
    ["perplexity", /perplexity|パープレキシティ/i],
    ["antigravity", /antigravity|アンチグラビティ/i],
  ]);

export function inferAgentIconPreset(
  name: string | null | undefined,
): AgentIconServicePreset | null {
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  for (const [preset, pattern] of inferenceRules) {
    if (pattern.test(trimmed)) return preset;
  }
  return null;
}

export function agentInitial(name: string | null | undefined): string {
  if (!name) return "–";
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : "–";
}

export function defaultAgentColor(index: number): string {
  if (index <= 0) return "#7c8ca6";
  return defaultAgentPalette[(index - 1) % defaultAgentPalette.length];
}

export type ResolvedAgentIcon =
  | Readonly<{
      kind: "preset";
      preset: AgentIconServicePreset;
      label: string;
      background: string;
      svgInner: string;
      inferred: boolean;
    }>
  | Readonly<{
      kind: "initial";
      initial: string;
      background: string;
      inferred: false;
    }>;

export function resolveAgentIcon(
  name: string | null | undefined,
  iconPreset: string | null | undefined,
  paletteIndex = 1,
): ResolvedAgentIcon {
  if (iconPreset === "initial") {
    return {
      kind: "initial",
      initial: agentInitial(name),
      background: defaultAgentColor(paletteIndex),
      inferred: false,
    };
  }
  if (isAgentIconServicePreset(iconPreset)) {
    const meta = agentIconCatalog[iconPreset];
    return {
      kind: "preset",
      preset: meta.id,
      label: meta.label,
      background: meta.background,
      svgInner: meta.svgInner,
      inferred: false,
    };
  }
  const inferred = inferAgentIconPreset(name);
  if (inferred) {
    const meta = agentIconCatalog[inferred];
    return {
      kind: "preset",
      preset: meta.id,
      label: meta.label,
      background: meta.background,
      svgInner: meta.svgInner,
      inferred: true,
    };
  }
  return {
    kind: "initial",
    initial: agentInitial(name),
    background: defaultAgentColor(paletteIndex),
    inferred: false,
  };
}

export function agentIconUrl(agentId: string, revision: string): string {
  return (
    "/api/tasks/agents/" +
    encodeURIComponent(agentId) +
    "/icon?v=" +
    encodeURIComponent(revision)
  );
}

export function renderAgentIconSvg(svgInner: string): string {
  return `<svg class="agent-icon-svg" viewBox="0 0 24 24" aria-hidden="true">${svgInner}</svg>`;
}
