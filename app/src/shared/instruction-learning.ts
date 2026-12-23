// Single source of truth for review-based instruction learning modes and statuses.
// Keep this module free of ORM/SDK dependencies.

export const instructionLearningModes = ["off", "confirm", "auto"] as const;
export type InstructionLearningMode = (typeof instructionLearningModes)[number];

export const defaultInstructionLearningMode: InstructionLearningMode = "off";

export type InstructionLearningModeMeta = Readonly<{
  id: InstructionLearningMode;
  label: string;
  description: string;
}>;

export const instructionLearningModeMeta: readonly InstructionLearningModeMeta[] = Object.freeze([
  Object.freeze({
    id: "off",
    label: "反映しない",
    description: "タスク完了時に自動でルール案を抽出しません。",
  }),
  Object.freeze({
    id: "confirm",
    label: "都度確認",
    description: "修正依頼から抽出した修正方針をお知らせに出し、承認するとAIが最新のルールへ反映します。",
  }),
  Object.freeze({
    id: "auto",
    label: "自動反映",
    description: "修正依頼から抽出したルールを完了後に自動で反映し、お知らせで通知します。",
  }),
]);

export function isInstructionLearningMode(value: unknown): value is InstructionLearningMode {
  return typeof value === "string" && (instructionLearningModes as readonly string[]).includes(value);
}

export const instructionLearningRunStatuses = [
  "running",
  "skipped",
  "proposed",
  "applied",
  "fallback_confirm",
  "quota_exceeded",
  "failed",
] as const;
export type InstructionLearningRunStatus = (typeof instructionLearningRunStatuses)[number];

export const instructionLearningProposalStatuses = [
  "pending",
  "approved",
  "rejected",
  "auto_applied",
  "reverted",
] as const;
export type InstructionLearningProposalStatus = (typeof instructionLearningProposalStatuses)[number];

export const instructionRevisionSources = [
  "manual",
  "learning_confirm",
  "learning_auto",
  "learning_revert",
] as const;
export type InstructionRevisionSource = (typeof instructionRevisionSources)[number];

export const instructionLearningReasonLimit = 500;
export const instructionLearningPolicyLimit = 1000;
export const instructionLearningMaxProposalsPerTask = 3;
export const instructionLearningPrivacyVersion = 5;
