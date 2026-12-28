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
export const MAX_WORKFLOW_STEPS = 20;

export type ScheduleStepStart = {
  day_offset: number;
  hour?: number | undefined;
  minute?: number | undefined;
};

export type WorkflowLane = {
  title: string;
  agent_id?: string | null | undefined;
  start?: ScheduleStepStart | null | undefined;
};

export type WorkflowStage = {
  lanes: WorkflowLane[];
  merge?: "all" | undefined;
};

export type TaskWorkflow = {
  steps: string[];
  step_agent_ids?: (string | null)[] | undefined;
  step_starts?: (ScheduleStepStart | null)[] | undefined;
  stages?: WorkflowStage[] | undefined;
};

export type WorkflowLike = Partial<
  Pick<TaskWorkflow, "steps" | "step_agent_ids" | "step_starts" | "stages">
>;

export type ScheduleRuleTiming = {
  frequency: "hourly" | "daily" | "weekdays" | "weekly" | "monthly";
  hour: number | null;
  minute: number;
};

export function normalizeWorkflowStages(
  flow: WorkflowLike | null | undefined,
): WorkflowStage[] {
  if (!flow) return [];
  if (Array.isArray(flow.stages) && flow.stages.length > 0) {
    return flow.stages.map((stage) => ({
      lanes: stage.lanes.map((lane) => ({
        title: lane.title,
        ...(lane.agent_id ? { agent_id: lane.agent_id } : {}),
        ...(lane.start ? { start: lane.start } : {}),
      })),
      merge: "all" as const,
    }));
  }
  if (Array.isArray(flow.steps) && flow.steps.length > 0) {
    return flow.steps.map((step, i) => ({
      lanes: [
        {
          title: step,
          ...(flow.step_agent_ids?.[i] ? { agent_id: flow.step_agent_ids[i] } : {}),
          ...(flow.step_starts?.[i] ? { start: flow.step_starts[i] } : {}),
        },
      ],
      merge: "all" as const,
    }));
  }
  return [];
}

export function hasParallelStages(flow: WorkflowLike | null | undefined): boolean {
  return normalizeWorkflowStages(flow).some((stage) => stage.lanes.length > 1);
}

export function countWorkflowLanes(flow: WorkflowLike | null | undefined): number {
  return normalizeWorkflowStages(flow).reduce((sum, stage) => sum + stage.lanes.length, 0);
}

export function workflowLaneStepIndex(
  stages: readonly WorkflowStage[],
  stageIndex: number,
  laneIndex: number,
): number {
  let offset = 0;
  for (let s = 0; s < stageIndex && s < stages.length; s++) {
    offset += stages[s]!.lanes.length;
  }
  return offset + laneIndex;
}

export function workflowAgentIds(flow: WorkflowLike | null | undefined): string[] {
  const ids = new Set<string>();
  for (const stage of normalizeWorkflowStages(flow)) {
    for (const lane of stage.lanes) {
      if (lane.agent_id) ids.add(lane.agent_id);
    }
  }
  return [...ids];
}

export function stepStartOffsetMinutes(start: ScheduleStepStart): number {
  return start.day_offset * 1440 + (start.hour ?? 0) * 60 + (start.minute ?? 0);
}

export function parentMinOffsetMinutes(timing: ScheduleRuleTiming): number {
  return timing.frequency === "hourly"
    ? 23 * 60 + timing.minute
    : (timing.hour ?? 0) * 60 + timing.minute;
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

export function validateStageStarts(
  stages: readonly WorkflowStage[] | undefined,
  timing?: ScheduleRuleTiming,
): string | null {
  if (!stages?.length) return null;
  const minParent = timing ? parentMinOffsetMinutes(timing) : null;
  let prevStageIndex: number | null = null;
  let prevStageMaxMinutes = -1;
  let flatIndex = 0;
  for (let s = 0; s < stages.length; s++) {
    const stage = stages[s]!;
    let stageMax = -1;
    for (let l = 0; l < stage.lanes.length; l++) {
      const entry = stage.lanes[l]?.start ?? null;
      const curIndex = flatIndex++;
      if (!entry) continue;
      const cur = stepStartOffsetMinutes(entry);
      if (minParent !== null && cur < minParent) {
        return timing?.frequency === "hourly"
          ? `子タスク ${curIndex + 1} の開始時刻は毎時予定の当日最終回以降（翌日以降など）を指定してください。`
          : `子タスク ${curIndex + 1} の開始時刻は親の予定時刻以降を指定してください。`;
      }
      if (prevStageIndex !== null && cur < prevStageMaxMinutes) {
        return `子タスク ${curIndex + 1}（ステージ ${s + 1}）の開始時刻は前ステージ（ステージ ${prevStageIndex + 1}）以降を指定してください。`;
      }
      if (cur > stageMax) stageMax = cur;
    }
    if (stageMax >= 0) {
      prevStageIndex = s;
      prevStageMaxMinutes = stageMax;
    }
  }
  return null;
}
