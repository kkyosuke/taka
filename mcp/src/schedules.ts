import { z } from "zod";
import { id, title } from "./fields.ts";
import { briefSchema } from "./authoring.ts";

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

export const WORKDAY_WEEKDAYS = [1, 2, 3, 4, 5] as const;
export const WORKDAY_WEEKDAY_MASK = 31;
export const ALL_WEEKDAYS_MASK = 127;

export function weekdaysToMask(days: readonly number[]) {
  let mask = 0;
  for (const day of days) mask |= 1 << (day - 1);
  return mask;
}

export function maskToWeekdays(mask: number) {
  const days: number[] = [];
  for (let day = 1; day <= 7; day++) {
    if (mask & (1 << (day - 1))) days.push(day);
  }
  return days;
}

export const MAX_STEP_DAY_OFFSET = 30;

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
export type ScheduleStepStart = z.infer<typeof stepStartSchema>;

export type ScheduleRuleTiming = {
  frequency: "hourly" | "daily" | "weekdays" | "weekly" | "monthly";
  hour: number | null;
  minute: number;
};

export function stepStartOffsetMinutes(start: ScheduleStepStart): number {
  return start.day_offset * 1440 + (start.hour ?? 0) * 60 + (start.minute ?? 0);
}

export function parentMinOffsetMinutes(timing: ScheduleRuleTiming): number {
  return timing.frequency === "hourly"
    ? 23 * 60 + timing.minute
    : (timing.hour ?? 0) * 60 + timing.minute;
}

export function ruleToTiming(rule: z.infer<typeof ruleSchema>): ScheduleRuleTiming {
  return {
    frequency: rule.frequency,
    hour: "hour" in rule ? rule.hour : null,
    minute: rule.minute,
  };
}

export function validateStepStarts(
  stepStarts: readonly (ScheduleStepStart | null)[] | undefined,
  timing?: ScheduleRuleTiming,
): string | null {
  if (!stepStarts?.length) return null;
  const minParent = timing ? parentMinOffsetMinutes(timing) : null;
  let prevIndex: number | null = null;
  let prevMinutes = -1;
  for (let i = 0; i < stepStarts.length; i++) {
    const entry = stepStarts[i];
    if (!entry) continue;
    const cur = stepStartOffsetMinutes(entry);
    if (minParent !== null && cur < minParent) {
      return timing?.frequency === "hourly"
        ? `子タスク ${i + 1} の開始時刻は毎時予定の当日最終回以降（翌日以降など）を指定してください。`
        : `子タスク ${i + 1} の開始時刻は親の予定時刻以降を指定してください。`;
    }
    if (prevIndex !== null && cur < prevMinutes) {
      return `子タスク ${i + 1} の開始時刻は子タスク ${prevIndex + 1} 以降を指定してください。`;
    }
    prevIndex = i;
    prevMinutes = cur;
  }
  return null;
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
const workflow = z.strictObject({
  overlap: z.enum(["parallel","serial"]).describe("serial は前回の終了まで着手しない"),
  depends_on: z
    .array(id)
    .max(10)
    .refine((ids) => new Set(ids).size === ids.length, "先行タスクが重複しています。")
    .describe("完了を待つ通常タスクのID"),
  steps: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(160)
        .refine((s) => !s.includes("\0"), "工程名に無効な文字が含まれています。"),
    )
    .max(20)
    .describe("順番に作成する子タスクのタイトル"),
  step_agent_ids: z.array(id.nullable()).max(20).optional()
    .describe("steps と同じ順の担当AI ID。null は親の初回担当。別AIの指定には所有者の許可が必要。list_schedules の stepAgentCandidates の id を使う"),
  step_starts: z.array(stepStartSchema.nullable()).max(20).optional()
    .describe("steps と同じ順の開始タイミング。null は前工程の完了後すぐ。親の予定日を基準に day_offset（0=当日、1=翌日、最大30）と任意の hour/minute（省略時は 00:00）を指定。親の予定時刻以降かつ前の工程以降にする"),
})
  .refine(
    w => !w.step_agent_ids || w.step_agent_ids.length === w.steps.length,
    "子タスクの担当AIの件数が工程数と一致していません。",
  )
  .refine(
    w => !w.step_starts || w.step_starts.length === w.steps.length,
    "子タスクの開始タイミングの件数が工程数と一致していません。",
  )
  .superRefine((w, ctx) => {
    const err = validateStepStarts(w.step_starts);
    if (err) ctx.addIssue({ code: "custom", path: ["step_starts"], message: err });
  });
export type ScheduleWorkflow = z.infer<typeof workflow>;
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
  const err = validateStepStarts(input.workflow?.step_starts, ruleToTiming(input.rule));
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
    if (!input.rule || !input.workflow?.step_starts) return;
    const err = validateStepStarts(input.workflow.step_starts, ruleToTiming(input.rule));
    if (err) ctx.addIssue({ code: "custom", path: ["workflow", "step_starts"], message: err });
  });
export type ScheduleChange =
  | z.infer<typeof createScheduleSchema>
  | z.infer<typeof updateScheduleSchema>;
