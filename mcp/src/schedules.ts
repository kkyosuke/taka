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

const rule = z.discriminatedUnion("frequency", [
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
  depends_on: z.array(id).max(10).describe("完了を待つ通常タスクのID"),
  steps: z.array(z.string().trim().min(1).max(160)).max(20).describe("順番に作成する子タスクのタイトル"),
  step_agent_ids: z.array(id.nullable()).max(20).optional()
    .describe("steps と同じ順の担当AI ID。null は親の初回担当。別AIの指定には所有者の許可が必要。list_schedules の stepAgentCandidates の id を使う"),
}).refine(w => !w.step_agent_ids || w.step_agent_ids.length === w.steps.length);
export type ScheduleWorkflow = z.infer<typeof workflow>;
export const createScheduleSchema = z.strictObject({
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
  rule,
});
export const updateScheduleSchema = createScheduleSchema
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
  );
export type ScheduleChange =
  | z.infer<typeof createScheduleSchema>
  | z.infer<typeof updateScheduleSchema>;
