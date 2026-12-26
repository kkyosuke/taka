import { z } from "zod";
import { hasUnsafeUrlChar } from "./task-values.ts";

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });
const short = (label: string, length: number) => z.string().trim()
  .min(1, `${label}を入力してください。`)
  .max(4096, `${label}を短くしてください。`)
  .refine((s) => !/[\r\n\u2028\u2029\0]/.test(s) && Array.from(segmenter.segment(s)).length <= length,
    `${label}は1行・${length}文字以内です。`);

const link = z.strictObject({
  label: short("リンク名", 40),
  url: z.string().max(2048).refine((v) => {
    const u = URL.parse(v);
    return Boolean(u?.protocol === "https:" && !u.username && !u.password &&
      /^https:\/\/[^\s\\/?#]/.test(v) && !hasUnsafeUrlChar(v));
  }, "認証情報・空白を含まない https:// のURLを指定してください。"),
});

const linksSchema = z.array(link).max(3, "リンクは3件までです。");

const reportFields = z.strictObject({
  summary: short("要約", 120),
  checks: z.array(short("確認項目", 80)).max(3, "確認項目は3件までです。").optional(),
  links: linksSchema
    .optional()
    .describe("名前付きHTTPSリンク（最大3件）。成果確認の再依頼で省略すると直前の確認依頼のリンクを引き継ぎ、空配列 [] を指定すると引き継ぎません。"),
  details: z.string().trim().min(1).max(1500, "詳細は1500コード単位以内です。")
    .refine((s) => !s.includes("\0"), "詳細に無効な文字が含まれています。").optional(),
});
export const reportSchema = reportFields.refine((value) => reportText(value).length <= 5000, "報告全体が長すぎます。詳細やリンクを短くしてください。");

const briefFields = z.strictObject({
  goal: short("目的", 100),
  work: short("作業", 160),
  done: short("完了条件", 100),
});
export const briefSchema = briefFields.refine(
  (value) => briefText(value).length <= 10000,
  "内容全体が長すぎます。各項目を短くしてください。",
);

export type StructuredReport = z.infer<typeof reportFields>;
export type StructuredBrief = z.infer<typeof briefFields>;

// Carry forward previous review links only when links is omitted (not explicitly cleared with []).
export function inheritReportLinks(
  report: StructuredReport,
  previous?: StructuredReport | null,
): StructuredReport {
  if (report.links !== undefined) return report;
  const previousLinks = linksSchema.safeParse(previous?.links);
  if (!previousLinks.success || !previousLinks.data.length) return report;
  return { ...report, links: previousLinks.data };
}

// Keep a readable compatibility projection for existing task list, search and clients.
export function reportText(report: StructuredReport) {
  return [
    report.summary,
    report.checks?.length && "確認すること\n" + report.checks.map((item) => "・" + item).join("\n"),
    report.links?.length && "リンク\n" + report.links.map(({ label, url }) => `${label}：${url}`).join("\n"),
    report.details,
  ].filter(Boolean).join("\n\n");
}

export function briefText({ goal, work, done }: StructuredBrief) {
  return `目的：${goal}\n作業：${work}\n完了条件：${done}`;
}
