import { z } from "zod";
import { id } from "./fields.ts";
import {
  boardInstructionLimit,
  defaultInstructionHook,
  instructionHooks,
  isProjectSupportedHook,
  projectInstructionLimit,
  type InstructionHook,
} from "./instruction-hooks.ts";

export {
  boardInstructionLimit,
  defaultInstructionHook,
  instructionHooks,
  isProjectSupportedHook,
  projectInstructionLimit,
  type InstructionHook,
};

export const instructionHookSchema = z.enum(instructionHooks)
  .describe("指示が自動送信されるタイミング（省略時は on_claim：タスクを始めるとき）");

const validScope = (v: { project_id?: string; hook?: InstructionHook }) =>
  !v.project_id || isProjectSupportedHook(v.hook ?? defaultInstructionHook);

export const instructionSummaryScope = z.strictObject({
  project_id: id.optional().describe("省略時はボード全体。指定時はそのプロジェクトの適用状況も含める"),
});

export const instructionScope = z.strictObject({
  project_id: id.optional().describe("省略時はボード全体。指定時はそのプロジェクトのルールと全体のルールを取得"),
  hook: instructionHookSchema.optional(),
}).refine(validScope, "このタイミングはボード全体のみ指定できます。");

export const instructionHistory = z.strictObject({
  project_id: id.optional().describe("省略時はボード全体。指定時はそのプロジェクトのルール履歴を取得"),
  hook: instructionHookSchema.optional(),
  before_version: z.int().positive().optional().describe("この版より前の履歴。続きは next_before_version を指定"),
}).refine(validScope, "このタイミングはボード全体のみ指定できます。");

export const instructionChange = z.strictObject({
  project_id: id.optional().describe("省略時はボード全体。指定時はそのプロジェクトのルールを更新"),
  hook: instructionHookSchema.optional(),
  version: z.int().nonnegative().describe("直前に get_instructions で確認したボードの版。競合時は再取得して変更点を確認"),
  instructions: z.string().max(boardInstructionLimit).trim().refine(v => !v.includes("\0"))
    .describe("対象のルール全文。ボード全体4000文字、プロジェクト1200文字まで。空文字で解除"),
}).refine(validScope, "このタイミングはボード全体のみ指定できます。")
  .refine(v => !v.project_id || v.instructions.length <= projectInstructionLimit);

export type InstructionSummaryScope = z.infer<typeof instructionSummaryScope>;
export type InstructionScope = z.infer<typeof instructionScope>;
export type InstructionChange = z.infer<typeof instructionChange>;
export type InstructionHistory = z.infer<typeof instructionHistory>;

export const instructionBatch = z.strictObject({
  project_id: instructionChange.shape.project_id,
  version: instructionChange.shape.version,
  changes: z.array(z.strictObject({
    hook: instructionHookSchema,
    instructions: instructionChange.shape.instructions,
  })).min(1).max(instructionHooks.length),
}).refine(v => new Set(v.changes.map(c => c.hook)).size === v.changes.length,
  "同じタイミングは一度だけ指定してください。")
  .refine(v => !v.project_id || v.changes.every(c =>
    isProjectSupportedHook(c.hook) && c.instructions.length <= projectInstructionLimit));
export type InstructionBatch = z.infer<typeof instructionBatch>;
