import { z } from "zod";
import { id, title } from "./fields.ts";
import { briefSchema } from "./authoring.ts";
import {
  ALL_WEEKDAYS_MASK,
  MAX_STEP_DAY_OFFSET,
  MAX_WORKFLOW_STEPS,
  WORKDAY_WEEKDAY_MASK,
  WORKDAY_WEEKDAYS,
  countWorkflowLanes,
  hasParallelStages,
  maskToWeekdays,
  normalizeWorkflowStages,
  parentMinOffsetMinutes,
  stepStartOffsetMinutes,
  validateStageStarts,
  validateStepStarts,
  weekdaysToMask,
  workflowAgentIds,
  workflowLaneStepIndex,
  type ScheduleRuleTiming,
  type ScheduleStepStart,
  type TaskWorkflow,
  type WorkflowLane,
  type WorkflowLike,
  type WorkflowStage,
} from "./schedule-values.ts";

export {
  ALL_WEEKDAYS_MASK,
  MAX_STEP_DAY_OFFSET,
  MAX_WORKFLOW_STEPS,
  WORKDAY_WEEKDAY_MASK,
  WORKDAY_WEEKDAYS,
  countWorkflowLanes,
  hasParallelStages,
  maskToWeekdays,
  normalizeWorkflowStages,
  parentMinOffsetMinutes,
  stepStartOffsetMinutes,
  validateStageStarts,
  validateStepStarts,
  weekdaysToMask,
  workflowAgentIds,
  workflowLaneStepIndex,
  type ScheduleRuleTiming,
  type ScheduleStepStart,
  type TaskWorkflow,
  type WorkflowLane,
  type WorkflowLike,
  type WorkflowStage,
};

const minute = z.number().int().min(0).max(59);
const hour = z.number().int().min(0).max(23);
const isoWeekday = z.number().int().min(1).max(7).describe("月曜=1、日曜=7");
const isoWeekdays = z
  .array(isoWeekday)
  .min(1)
  .max(7)
  .refine(
    (days) => new Set(days).size === days.length,
    "曜日が重複しています。",
  )
  .describe("実行する曜日の配列（月曜=1〜日曜=7、重複不可）。省略時は平日（月〜金）");

export const stepStartSchema = z
  .strictObject({
    day_offset: z
      .number()
      .int()
      .min(0)
      .max(MAX_STEP_DAY_OFFSET)
      .describe("親の予定日を基準とした相対日数（0=当日、1=翌日、最大30）"),
    hour: hour
      .optional()
      .describe("開始時刻の時（0〜23）。minute とセットで指定。省略時は 00:00"),
    minute: minute
      .optional()
      .describe("開始時刻の分（0〜59）。hour とセットで指定。省略時は 00:00"),
  })
  .refine(
    (s) => (s.hour === undefined) === (s.minute === undefined),
    "開始時刻は hour と minute をセットで指定するか、両方省略してください。",
  );

export function ruleToTiming(rule: z.infer<typeof ruleSchema>): ScheduleRuleTiming {
  return {
    frequency: rule.frequency,
    hour: "hour" in rule ? rule.hour : null,
    minute: rule.minute,
  };
}

const ruleSchema = z.discriminatedUnion("frequency", [
  z.strictObject({ frequency: z.literal("hourly"), minute }),
  z.strictObject({ frequency: z.literal("daily"), hour, minute }),
  z.strictObject({
    frequency: z.literal("weekdays"),
    hour,
    minute,
    iso_weekdays: isoWeekdays.optional(),
  }),
  z.strictObject({
    frequency: z.literal("weekly"),
    hour,
    minute,
    iso_weekday: isoWeekday,
  }),
  z.strictObject({
    frequency: z.literal("monthly"),
    hour,
    minute,
    day_of_month: z.union([z.number().int().min(1).max(31), z.literal("last")])
      .describe("1〜31日（存在しない月はスキップ）、または last（月末）"),
  }),
]);
const stepTitle = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((s) => !s.includes("\0"), "工程名に無効な文字が含まれています。");

export const workflowLaneSchema = z.strictObject({
  title: stepTitle.describe("この並列レーンで作成する子タスクのタイトル"),
  agent_id: id
    .nullable()
    .optional()
    .describe("担当AI ID。null または省略時は親の初回担当を継承。別AI指定には所有者の許可が必要"),
  start: stepStartSchema
    .nullable()
    .optional()
    .describe("開始タイミング。null または省略時は前ステージの全工程完了後すぐ"),
});

export const workflowStageSchema = z.strictObject({
  lanes: z
    .array(workflowLaneSchema)
    .min(1, "各ステージに1件以上の工程を指定してください。")
    .max(MAX_WORKFLOW_STEPS)
    .describe("このステージで並列実行する子タスク（1件なら直列、2件以上で並列分岐）"),
  merge: z
    .literal("all")
    .optional()
    .describe("次ステージへの合流条件（all：このステージの全工程が完了したら次へ進む）"),
});

function validateStagesCommon(
  w: {
    steps?: readonly string[] | undefined;
    step_agent_ids?: readonly (string | null)[] | undefined;
    step_starts?: readonly (ScheduleStepStart | null)[] | undefined;
    stages?: readonly WorkflowStage[] | undefined;
  },
  ctx: z.RefinementCtx,
  requireAtLeastOne: boolean,
) {
  const hasSteps = Boolean(w.steps && w.steps.length > 0);
  const hasStages = Boolean(w.stages && w.stages.length > 0);
  if (hasSteps && hasStages) {
    ctx.addIssue({
      code: "custom",
      path: ["stages"],
      message: "steps と stages は同時に指定できません。直列なら steps、並列分岐を含む場合は stages を指定してください。",
    });
    return;
  }
  if (hasStages) {
    if (w.step_agent_ids !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["step_agent_ids"],
        message: "stages を指定する場合は step_agent_ids ではなく各レーンの agent_id を指定してください。",
      });
    }
    if (w.step_starts !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["step_starts"],
        message: "stages を指定する場合は step_starts ではなく各レーンの start を指定してください。",
      });
    }
    const totalLanes = w.stages!.reduce((sum, s) => sum + s.lanes.length, 0);
    if (totalLanes > MAX_WORKFLOW_STEPS) {
      ctx.addIssue({
        code: "custom",
        path: ["stages"],
        message: `子タスクの合計は最大 ${MAX_WORKFLOW_STEPS} 件までです。`,
      });
      return;
    }
    const stageErr = validateStageStarts(w.stages);
    if (stageErr) {
      ctx.addIssue({ code: "custom", path: ["stages"], message: stageErr });
    }
    return;
  }
  if (requireAtLeastOne && !hasSteps) {
    ctx.addIssue({
      code: "custom",
      path: ["steps"],
      message: "子タスクの工程を1件以上指定してください。",
    });
    return;
  }
  const stepsLen = w.steps?.length ?? 0;
  if (w.step_agent_ids && w.step_agent_ids.length !== stepsLen) {
    ctx.addIssue({
      code: "custom",
      path: ["step_agent_ids"],
      message: "子タスクの担当AIの件数が工程数と一致していません。",
    });
  }
  if (w.step_starts && w.step_starts.length !== stepsLen) {
    ctx.addIssue({
      code: "custom",
      path: ["step_starts"],
      message: "子タスクの開始タイミングの件数が工程数と一致していません。",
    });
  }
  const err = validateStepStarts(w.step_starts);
  if (err) ctx.addIssue({ code: "custom", path: ["step_starts"], message: err });
}

const workflow = z
  .strictObject({
    overlap: z.enum(["parallel", "serial"]).describe("serial は前回の終了まで着手しない"),
    depends_on: z
      .array(id)
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length, "先行タスクが重複しています。")
      .describe("完了を待つ通常タスクのID"),
    steps: z
      .array(stepTitle)
      .max(MAX_WORKFLOW_STEPS)
      .default([])
      .describe("順番に作成する子タスクのタイトル（並列分岐を使う場合は空配列にし stages を指定）"),
    step_agent_ids: z
      .array(id.nullable())
      .max(MAX_WORKFLOW_STEPS)
      .optional()
      .describe("steps と同じ順の担当AI ID。null は親の初回担当。別AIの指定には所有者の許可が必要。list_schedules の stepAgentCandidates の id を使う"),
    step_starts: z
      .array(stepStartSchema.nullable())
      .max(MAX_WORKFLOW_STEPS)
      .optional()
      .describe("steps と同じ順の開始タイミング。null は前工程の完了後すぐ。親の予定日を基準に day_offset（0=当日、1=翌日、最大30）と任意の hour/minute（省略時は 00:00）を指定。親の予定時刻以降かつ前の工程以降にする"),
    stages: z
      .array(workflowStageSchema)
      .min(1)
      .max(MAX_WORKFLOW_STEPS)
      .optional()
      .describe("並列分岐＆合流（Fan-out / Fan-in）を含むステージ定義。各ステージの全レーン完了（AND合流）で次ステージを自動生成（合計20件まで）"),
  })
  .superRefine((w, ctx) => validateStagesCommon(w, ctx, false));

export type ScheduleWorkflow = z.infer<typeof workflow>;

export const taskWorkflowSchema = z
  .strictObject({
    steps: z
      .array(stepTitle)
      .max(MAX_WORKFLOW_STEPS)
      .default([])
      .describe("親タスクの着手後に順番に作成する子タスクのタイトル（1〜20件。stages を使う場合は省略または空配列）"),
    step_agent_ids: z
      .array(id.nullable())
      .max(MAX_WORKFLOW_STEPS)
      .optional()
      .describe("steps と同じ順の担当AI ID。null は親の初回担当を継承。別AIの指定には所有者の許可が必要。list_schedules の stepAgentCandidates の id を使う"),
    step_starts: z
      .array(stepStartSchema.nullable())
      .max(MAX_WORKFLOW_STEPS)
      .optional()
      .describe("steps と同じ順の開始タイミング。null は前工程の完了後すぐ。親タスクの着手日（日本時間）を基準に day_offset（0=当日、1=翌日、最大30）と任意の hour/minute（省略時は 00:00）を指定。前の工程以降にする"),
    stages: z
      .array(workflowStageSchema)
      .min(1)
      .max(MAX_WORKFLOW_STEPS)
      .optional()
      .describe("並列分岐＆合流（Fan-out / Fan-in）を含むステージ定義。各ステージの全レーン完了（AND合流）で次ステージを自動生成（合計20件まで）"),
  })
  .superRefine((w, ctx) => validateStagesCommon(w, ctx, true));

export const scheduleFieldsSchema = z.strictObject({
  title,
  brief: briefSchema,
  workflow: workflow.optional(),
  project_id: id.nullable().optional(),
  time_zone: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("IANA タイムゾーン。例 Asia/Tokyo"),
  rule: ruleSchema,
});
export const createScheduleSchema = scheduleFieldsSchema.superRefine((input, ctx) => {
  const timing = ruleToTiming(input.rule);
  if (input.workflow?.stages?.length) {
    const err = validateStageStarts(input.workflow.stages, timing);
    if (err) ctx.addIssue({ code: "custom", path: ["workflow", "stages"], message: err });
    return;
  }
  const err = validateStepStarts(input.workflow?.step_starts, timing);
  if (err) ctx.addIssue({ code: "custom", path: ["workflow", "step_starts"], message: err });
});
export const updateScheduleSchema = scheduleFieldsSchema
  .partial()
  .extend({
    schedule_id: id,
    version: z
      .number()
      .int()
      .nonnegative()
      .describe("list_schedules で取得した最新の version"),
    enabled: z.boolean().optional(),
  })
  .refine(
    (input) => Object.keys(input).length > 2,
    "変更する項目を指定してください。",
  )
  .superRefine((input, ctx) => {
    if (!input.rule || !input.workflow) return;
    const timing = ruleToTiming(input.rule);
    if (input.workflow.stages?.length) {
      const err = validateStageStarts(input.workflow.stages, timing);
      if (err) ctx.addIssue({ code: "custom", path: ["workflow", "stages"], message: err });
      return;
    }
    if (!input.workflow.step_starts) return;
    const err = validateStepStarts(input.workflow.step_starts, timing);
    if (err) ctx.addIssue({ code: "custom", path: ["workflow", "step_starts"], message: err });
  });
export type ScheduleChange =
  | z.infer<typeof createScheduleSchema>
  | z.infer<typeof updateScheduleSchema>;
