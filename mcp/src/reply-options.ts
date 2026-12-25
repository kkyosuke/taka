import { z } from "zod";
import { questionTypes } from "./task-values.ts";

// Shared by the MCP tool and the authenticated task API.
export const replyOptionsSchema = z
  .array(
    z
      .string()
      .max(80)
      .refine(
        (value) =>
          !/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value),
        "返信候補は1行で指定してください。",
      )
      .trim()
      .min(1),
  )
  .min(1)
  .max(4)
  .refine(
    (items) => new Set(items).size === items.length,
    "返信候補が重複しています。",
  );

export const questionTypeSchema = z.enum(questionTypes);

export function resolveReviewRequired(
  type: typeof questionTypes[number] | undefined,
  reviewRequired?: boolean,
): boolean {
  return reviewRequired ?? type === "review";
}

export function isReviewQuestion(
  type: typeof questionTypes[number] | null | undefined,
  reviewRequired?: boolean,
): boolean {
  return Boolean(reviewRequired || type === "review");
}

export function validQuestion(type: typeof questionTypes[number] | undefined, options?: string[], reviewRequired?: boolean) {
  if (type === undefined) return true; // Legacy mixed reply form.
  if (reviewRequired && type !== "review") return false;
  return type === "choice" ? (options?.length ?? 0) >= 2 : options === undefined;
}
