import { z } from "zod";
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
]);
const id = z.string().trim().min(1).max(128);
export const createScheduleSchema = z.strictObject({
  title: z.string().max(160).trim().min(1),
  brief: briefSchema,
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
