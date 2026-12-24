import { questionTypeSchema, replyOptionsSchema, resolveReviewRequired, validQuestion } from "@taka/mcp/reply-options";
import { permissionDecisions, reviewDecisions, type questionTypes } from "@taka/mcp/task-values";
import { bad, type Input } from "./validation.ts";

const optionsSchema = replyOptionsSchema.optional();
const typeSchema = questionTypeSchema.optional();

export function questionFields(input: Input) {
  if (input.reviewRequired !== undefined && typeof input.reviewRequired !== "boolean")
    bad("reviewRequired は true または false を指定してください。");
  const options = optionsSchema.safeParse(input.replyOptions);
  if (!options.success)
    bad("返信候補は重複しない1行の文章を1〜4件、各80文字以内で指定してください。");
  const type = typeSchema.safeParse(input.questionType);
  const reviewRequired = resolveReviewRequired(type.data, input.reviewRequired);
  if (!type.success || !validQuestion(type.data, options.data, reviewRequired))
    bad("質問の種類と返信候補・成果確認の組み合わせを確認してください。");
  return { questionType: type.data, replyOptions: options.data, reviewRequired };
}

const labels = {
  approve: "承認", request_changes: "修正依頼", allow: "許可", deny: "拒否",
} satisfies Record<typeof reviewDecisions[number] | typeof permissionDecisions[number], string>;

export function replyFields(input: Input, type: typeof questionTypes[number] | null) {
  const permissionDecision = permissionDecisions.find(v => v === input.permissionDecision);
  const reviewDecision = reviewDecisions.find(v => v === input.reviewDecision);
  if (permissionDecision !== input.permissionDecision)
    bad("実行の判断は allow または deny を指定してください。");
  if ((type === "permission") !== Boolean(permissionDecision))
    bad("実行許可の質問には許可または拒否を選択してください。");
  // Untyped questions also accept an optional review decision.
  if (type && (type === "review") !== (input.reviewDecision !== undefined))
    bad("成果確認の質問には承認または修正依頼を選択してください。");
  if (reviewDecision !== input.reviewDecision)
    bad("確認結果は approve または request_changes を指定してください。");
  const decision = permissionDecision ?? reviewDecision;
  const empty = input.message === undefined ||
    (typeof input.message === "string" && !input.message.trim());
  return {
    permissionDecision, reviewDecision,
    message: decision && empty ? labels[decision] : input.message,
  };
}
