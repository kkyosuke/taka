import { z } from "zod";
import { id } from "./fields.ts";

export const projectInstructionLimit = 1200;
export const boardInstructionLimit = 4000;
export const instructionScope = z.strictObject({
  project_id: id.optional().describe("省略時はボード全体。指定時はそのプロジェクトのルールと全体のルールを取得"),
});
export const instructionHistory = instructionScope.extend({
  before_version: z.int().positive().optional().describe("この版より前の履歴。続きは next_before_version を指定"),
});
export const instructionChange = instructionScope.extend({
  version: z.int().nonnegative().describe("直前に get_instructions で確認したボードの版。競合時は再取得して変更点を確認"),
  instructions: z.string().max(boardInstructionLimit).trim().refine(v => !v.includes("\0"))
    .describe("対象のルール全文。ボード全体4000文字、プロジェクト1200文字まで。空文字で解除"),
}).refine(v => !v.project_id || v.instructions.length <= projectInstructionLimit);

export type InstructionChange = z.infer<typeof instructionChange>;
export type InstructionHistory = z.infer<typeof instructionHistory>;
