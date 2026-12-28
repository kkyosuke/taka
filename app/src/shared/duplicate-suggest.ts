// Pure SSOT similarity scorer for duplicate task suggestions.
// Keep free of SDK, ORM, and DOM dependencies so both server API and browser UI share exact behavior.

export const MIN_DUPLICATE_QUERY_LENGTH = 4;
export const DEFAULT_DUPLICATE_THRESHOLD = 0.35;
export const MAX_DUPLICATE_SUGGESTIONS = 3;

export interface DuplicateQueryInput {
  title: string;
  description?: string | null;
  projectId?: string | null;
}

export interface DuplicateCandidateInput {
  id: string;
  number?: number | null;
  title: string;
  description?: string | null;
  status: string;
  projectId?: string | null;
  duplicateOf?: string | null;
  updatedAt?: number | string | null;
}

export interface DuplicateSuggestionResult<T extends DuplicateCandidateInput = DuplicateCandidateInput> {
  candidate: T;
  score: number;
  reason: string;
}

export interface RankDuplicateOptions {
  excludeId?: string | null;
  onlyRepresentatives?: boolean;
  threshold?: number;
  limit?: number;
}

const TASK_REF_PREFIX = /(?:#\d+|tk-[a-z0-9_-]+)/gi;
const PUNCTUATION_NOISE = /[\p{P}\p{S}]+/gu;
const WHITESPACE_RUN = /\s+/g;
const WORD_TOKEN = /[a-z0-9]{2,}|[\u3040-\u30ff\u3400-\u9fff]{2,}/g;

export function normalizeDuplicateText(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(TASK_REF_PREFIX, " ")
    .replace(PUNCTUATION_NOISE, " ")
    .replace(WHITESPACE_RUN, " ")
    .trim();
}

export function extractDuplicateFeatures(text: string): {
  compact: string;
  tokens: Set<string>;
  bigrams: Set<string>;
} {
  const norm = normalizeDuplicateText(text);
  const tokens = new Set<string>();
  const bigrams = new Set<string>();
  if (!norm) return { compact: "", tokens, bigrams };

  for (const match of norm.matchAll(WORD_TOKEN)) {
    tokens.add(match[0]);
  }
  const compact = norm.replace(/\s+/g, "");
  const chars = Array.from(compact);
  if (chars.length === 1) {
    bigrams.add(chars[0]!);
  } else {
    for (let i = 0; i < chars.length - 1; i += 1) {
      bigrams.add(chars[i]! + chars[i + 1]!);
    }
  }
  return { compact, tokens, bigrams };
}

function diceSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) shared += 1;
  }
  return (2 * shared) / (a.size + b.size);
}

function combinedFeatureSimilarity(
  a: ReturnType<typeof extractDuplicateFeatures>,
  b: ReturnType<typeof extractDuplicateFeatures>,
): number {
  const bi = diceSimilarity(a.bigrams, b.bigrams);
  const tok = diceSimilarity(a.tokens, b.tokens);
  if (a.tokens.size > 0 && b.tokens.size > 0) {
    return bi * 0.65 + tok * 0.35;
  }
  return bi;
}

function isActiveStatus(status: string): boolean {
  return status === "pending" || status === "in_progress" || status === "waiting_for_input";
}

function toTimestamp(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function scoreDuplicateSimilarity(
  query: DuplicateQueryInput,
  candidate: DuplicateCandidateInput,
): { score: number; reason: string } {
  const qTitleFeat = extractDuplicateFeatures(query.title);
  const cTitleFeat = extractDuplicateFeatures(candidate.title);
  const qFullFeat = extractDuplicateFeatures(`${query.title} ${query.description ?? ""}`);
  const cFullFeat = extractDuplicateFeatures(`${candidate.title} ${candidate.description ?? ""}`);

  if (qFullFeat.compact.length < MIN_DUPLICATE_QUERY_LENGTH || cFullFeat.compact.length < 2) {
    return { score: 0, reason: "" };
  }

  const sameProject =
    Boolean(query.projectId) && Boolean(candidate.projectId) && query.projectId === candidate.projectId;

  if (qTitleFeat.compact.length >= MIN_DUPLICATE_QUERY_LENGTH && qTitleFeat.compact === cTitleFeat.compact) {
    const base = sameProject || !query.projectId ? 1 : 0.97;
    const score = candidate.status === "cancelled" ? Math.round(base * 0.9 * 1000) / 1000 : base;
    return {
      score,
      reason: sameProject ? "同じプロジェクトでタイトルが一致" : "タイトルが一致",
    };
  }

  let titleSim = combinedFeatureSimilarity(qTitleFeat, cTitleFeat);
  const shorterTitleLen = Math.min(qTitleFeat.compact.length, cTitleFeat.compact.length);
  if (
    shorterTitleLen >= MIN_DUPLICATE_QUERY_LENGTH &&
    (qTitleFeat.compact.includes(cTitleFeat.compact) || cTitleFeat.compact.includes(qTitleFeat.compact))
  ) {
    titleSim = Math.max(titleSim, 0.72);
  }

  const fullSim = combinedFeatureSimilarity(qFullFeat, cFullFeat);
  let score =
    qTitleFeat.compact.length >= 2
      ? Math.max(titleSim, titleSim * 0.72 + fullSim * 0.28)
      : fullSim;

  if (sameProject && score >= 0.25) {
    score = Math.min(0.99, score + 0.08);
  }
  if (candidate.status === "cancelled") {
    score *= 0.85;
  } else if (candidate.status === "completed") {
    score *= 0.95;
  }

  const rounded = Math.round(score * 1000) / 1000;
  let reason = "内容が類似";
  if (sameProject && titleSim >= 0.45) {
    reason = "同じプロジェクトの類似タスク";
  } else if (titleSim >= fullSim && titleSim >= 0.35) {
    reason = "タイトルが類似";
  } else if (sameProject) {
    reason = "同じプロジェクトの内容が類似";
  }
  return { score: rounded, reason };
}

export function rankDuplicateCandidates<T extends DuplicateCandidateInput>(
  query: DuplicateQueryInput,
  candidates: readonly T[],
  options: RankDuplicateOptions = {},
): DuplicateSuggestionResult<T>[] {
  const threshold = options.threshold ?? DEFAULT_DUPLICATE_THRESHOLD;
  const limit = options.limit ?? MAX_DUPLICATE_SUGGESTIONS;
  const excludeId = options.excludeId ?? null;
  const onlyRepresentatives = options.onlyRepresentatives === true;

  const queryCompact = normalizeDuplicateText(`${query.title} ${query.description ?? ""}`).replace(/\s+/g, "");
  if (queryCompact.length < MIN_DUPLICATE_QUERY_LENGTH || limit <= 0) {
    return [];
  }

  const scored: DuplicateSuggestionResult<T>[] = [];
  for (const candidate of candidates) {
    if (excludeId && candidate.id === excludeId) continue;
    if (onlyRepresentatives && candidate.duplicateOf) continue;
    const { score, reason } = scoreDuplicateSimilarity(query, candidate);
    if (score >= threshold) {
      scored.push({ candidate, score, reason });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aActive = isActiveStatus(a.candidate.status) ? 1 : 0;
    const bActive = isActiveStatus(b.candidate.status) ? 1 : 0;
    if (bActive !== aActive) return bActive - aActive;
    const timeDiff = toTimestamp(b.candidate.updatedAt) - toTimestamp(a.candidate.updatedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.candidate.id.localeCompare(b.candidate.id);
  });

  return scored.slice(0, limit);
}
