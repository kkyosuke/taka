export type UserRateLimiter = {
  limit(input: { key: string }): Promise<{ success: boolean }>;
};

export type AiLimitEnv = {
  TAKA_STAGE?: string;
  AI_LIMIT?: UserRateLimiter;
};

export type AiLimitResult = "allowed" | "limited" | "unavailable";

// Per-user AI rate limit shared by Hayate chat and Gemini intake routing.
// On both dev and prd, a missing or failing AI_LIMIT fails closed so a
// misconfigured Worker cannot bypass per-user protection.
export async function checkAiUserLimit(
  env: AiLimitEnv,
  userId: string | undefined,
): Promise<AiLimitResult> {
  if (!userId) return "unavailable";
  if (!env.AI_LIMIT) return "unavailable";
  try {
    return (await env.AI_LIMIT.limit({ key: userId }))?.success === true
      ? "allowed"
      : "limited";
  } catch {
    return "unavailable";
  }
}
