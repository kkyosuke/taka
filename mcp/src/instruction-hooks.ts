export const instructionHooks = [
  "on_pick",
  "on_claim",
  "on_resume",
  "before_review",
  "on_intake",
  "on_complete",
] as const;

export type InstructionHook = typeof instructionHooks[number];

export const defaultInstructionHook: InstructionHook = "on_claim";
export const projectInstructionLimit = 1200;
export const boardInstructionLimit = 4000;

export type InstructionHookMeta = {
  readonly id: InstructionHook;
  readonly tier: "core" | "ext";
  readonly label: string;
  readonly shortLabel: string;
  readonly projectSupported: boolean;
  readonly tools: readonly string[];
  readonly when: string;
};

export const instructionHookMeta: readonly InstructionHookMeta[] = [
  {
    id: "on_pick",
    tier: "core",
    label: "タスクを選ぶとき",
    shortLabel: "巡回・取り方",
    projectSupported: false,
    tools: ["get_pending_actions", "list_tasks"],
    when: "AI が巡回やタスク一覧で次に取り組む仕事を選ぶ直前に自動同封されます。",
  },
  {
    id: "on_claim",
    tier: "core",
    label: "タスクを始めるとき",
    shortLabel: "着手・作業ルール",
    projectSupported: true,
    tools: ["claim_task"],
    when: "AI が claim_task でタスクを引き受けた瞬間に、ボード全体とプロジェクトのルールが自動で届きます。",
  },
  {
    id: "on_resume",
    tier: "core",
    label: "返信・引き継ぎで再開するとき",
    shortLabel: "再開・修正対応",
    projectSupported: true,
    tools: ["get_task (reply / handoff)", "report_progress (resume)"],
    when: "人からの返信や他 AI からの引き継ぎ後、別セッションで作業を再開するときに自動同封されます。",
  },
  {
    id: "before_review",
    tier: "core",
    label: "確認依頼・報告するとき",
    shortLabel: "報告・レビュー依頼",
    projectSupported: true,
    tools: ["submit_artifact", "get_task (in_progress)"],
    when: "成果物を提出した直後や、進行中タスクの確認時（確認依頼の直前）に自動同封されます。",
  },
  {
    id: "on_intake",
    tier: "ext",
    label: "ざっくり依頼を振り分けるとき",
    shortLabel: "受付振り分け",
    projectSupported: false,
    tools: ["list_intake"],
    when: "振り分け権限のある AI が list_intake で未割当のざっくり依頼を読んだときに自動同封されます。",
  },
  {
    id: "on_complete",
    tier: "ext",
    label: "タスクを完了したあと",
    shortLabel: "完了後の後処理",
    projectSupported: true,
    tools: ["complete_task"],
    when: "complete_task が成功した直後に自動同封されます。",
  },
];

export const instructionHookById = Object.fromEntries(
  instructionHookMeta.map((item) => [item.id, item]),
) as Record<InstructionHook, InstructionHookMeta>;

export function isProjectSupportedHook(hook: InstructionHook): boolean {
  return instructionHookById[hook].projectSupported;
}

export type AppliedInstructions = {
  hook: InstructionHook;
  label: string;
  version: number;
  board?: string;
  project?: string;
  note: string;
};
