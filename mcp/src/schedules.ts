import { z } from "zod";
import { id, title } from "./fields.ts";
import { briefSchema } from "./authoring.ts";

const minute = z.number().int().min(0).max(59);
const hour = z.number().int().min(0).max(23);
const rule = z.discriminatedUnion("frequency", [
  z.strictObject({ frequency: z.literal("hourly"), minute }),
  z.strictObject({ frequency: z.literal("daily"), hour, minute }),
  z.strictObject({
    frequency: z.literal("weekly"),
    hour,
    minute,
    iso_weekday: z.number().int().min(1).max(7).describe("月曜=1、日曜=7"),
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
});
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
