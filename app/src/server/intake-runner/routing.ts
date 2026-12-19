const topics = {
  interface: /画面|表示|レイアウト|ボタン|モバイル|スマホ|スマートフォン|操作性|チャット(?:欄|機能|入力|[ \t]*(?:の|を)[ \t]*(?:修正|直す|改善))|\b(?:frontend|ui|ux|layout|css)\b/iu,
  testing: /テスト|検証|回帰|\b(?:test|e2e|playwright)\b/iu,
  integration: /連携|認証|ウェブフック|\b(?:api|oauth|mcp|webhook)\b/iu,
  data: /集計|データベース|移行|保存|\b(?:database|sql|migration|analytics)\b/iu,
  documentation: /手順書|説明文|ドキュメント|\b(?:docs|documentation|readme)\b/iu,
} as const;
export type Topic = keyof typeof topics;
export const routingTopics: readonly Topic[] = Object.freeze(Object.keys(topics) as Topic[]);
export type PrivateRoutingSummary = Readonly<{
  topics: readonly Topic[];
  candidates: readonly { alias: string; relatedCompletions: number }[];
}>;
export type IntakeAdvisor = (summary: PrivateRoutingSummary) => Promise<unknown>;

export function classify(raw: string): Topic[] {
  const text = raw.normalize("NFKC");
  return routingTopics.filter((key) => topics[key].test(text));
}

export function isRoutingDecision(value: unknown): value is
  | { candidate: string; reason: "related_completions" }
  | { candidate: "abstain"; reason: "insufficient_evidence" } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== 2 || !Object.hasOwn(result, "candidate") || !Object.hasOwn(result, "reason")) return false;
  return result.candidate === "abstain" ? result.reason === "insufficient_evidence" :
    typeof result.candidate === "string" && /^c[1-5]$/.test(result.candidate) && result.reason === "related_completions";
}
