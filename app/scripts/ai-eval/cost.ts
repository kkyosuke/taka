import { gatewayModel, isTokenCount, usageOf } from "../../src/server/ai-usage.ts";

// Standard text, USD per million tokens. See docs/deployment.md for the snapshot and sources.
// Price each response separately. A "latest" alias can move between model versions.
const rates = new Map([
  ["gemini-2.5-flash-lite", { input: 0.10, cache: 0.01, output: 0.40 }],
  ["gemini-3.1-flash-lite", { input: 0.25, cache: 0.025, output: 1.50 }],
  ["gemini-3.5-flash-lite", { input: 0.30, cache: 0.03, output: 2.50 }],
  ["gemini-4-hydrogen", { input: 1.50, cache: 0.075, output: 7.50 }],
]);
const latest = "gemini-3.5-flash-lite";

export function measure(raw: unknown) {
  const usage = usageOf(raw);
  if (!usage) return;
  const { modelVersion, usageMetadata: meta } = raw as {
    modelVersion?: unknown; usageMetadata: Record<string, unknown>;
  };
  const { cachedContentTokenCount: cached = 0, thoughtsTokenCount: thoughts = 0,
    toolUsePromptTokenCount: tool = 0 } = meta;
  if (!isTokenCount(cached) || cached > usage.input || !isTokenCount(thoughts) || !isTokenCount(tool))
    return;

  const id = modelVersion === undefined ? gatewayModel : modelVersion;
  const assumed = id === "gemini-flash-lite-latest";
  const model = assumed ? latest : typeof id === "string" && rates.has(id) ? id : undefined;
  // The prompt includes cached tokens. Tool-use prompts and thoughts are separate counts.
  return { input: usage.input - cached + tool, cached, output: usage.output, thoughts, model, assumed };
}

export type Sample = ReturnType<typeof measure>;

export function total(samples: Sample[]) {
  let input = 0, cached = 0, output = 0, thoughts = 0, measured = 0, priced = 0, usd = 0;
  for (const sample of samples) {
    if (!sample) continue;
    measured++;
    input += sample.input;
    cached += sample.cached;
    output += sample.output;
    thoughts += sample.thoughts;
    const rate = sample.model && rates.get(sample.model);
    if (!rate) continue;
    priced++;
    usd += (sample.input * rate.input + sample.cached * rate.cache +
      (sample.output + sample.thoughts) * rate.output) / 1_000_000;
  }
  const calls = samples.length;
  const cost = !calls ? "—" : !priced ? "不明" :
    (usd > 0 && usd < 0.000001 ? "<$0.000001" : "$" + usd.toFixed(6)) +
    (priced < calls ? "（一部）" : "");
  return { calls, input, cached, output, thoughts, measured, priced, cost };
}

export function priceNotes(samples: Sample[]) {
  const models = new Set(samples.flatMap(s => s?.model ? [s.model] : []));
  const lines = [...models].map(model => {
    const rate = rates.get(model)!;
    return `- \`${model}\`　通常入力 $${rate.input}、キャッシュ入力 $${rate.cache}、出力・思考 $${rate.output} / 100万トークン`;
  });
  if (samples.some(s => s?.assumed))
    lines.push(`- バージョンが不明な latest の呼び出しは ${latest} の単価を使用。`);
  return lines;
}
