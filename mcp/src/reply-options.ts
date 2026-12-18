import { z } from "zod";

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
