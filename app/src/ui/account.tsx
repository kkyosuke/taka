import { createRoot } from "react-dom/client";
import AccountContent, { type AccountData } from "@/app/account/content";
import BoardPlanPanel, {
  type PlanBillingData,
  type PlanSummaryData,
  type PlanUsageData,
} from "@/app/account/plan-panel";
import SupportForm from "@/app/account/support/support-form";
import { resolvePlanId, type PlanId } from "@/shared/plans";

type PlanResponse = {
  boardId: string;
  plan: Omit<PlanSummaryData, "usage" | "billing">;
  usage: PlanUsageData;
  billing?: PlanBillingData;
};

function syncBodyPlan(planId: PlanId) {
  if (document.body.hasAttribute("data-authenticated")) {
    document.body.dataset.plan = resolvePlanId(planId);
  }
}

// This bundle is fetched only when someone opens the account or plan tab.
export function mount(
  host: HTMLElement,
  identity: (name: string, email: string, iconRevision: string | null) => void,
) {
  const root = createRoot(host);
  const controller = new AbortController();
  const view = host.dataset.view;

  async function refresh() {
    const { signal } = controller;
    if (signal.aborted) return;
    try {
      if (view === "plan" || view === "usage") {
        const response = await fetch("/api/account/plan", {
          cache: "no-store",
          signal,
        });
        if (signal.aborted) return;
        if (response.status === 401) {
          location.replace("/account");
          return;
        }
        if (response.status === 403) {
          const body = (await response.json().catch(() => null)) as
            | { code?: string; error?: string }
            | null;
          if (body?.code === "CONSENT_REQUIRED") {
            location.replace("/consent" + location.hash);
            return;
          }
          root.render(
            <p role="alert">
              {body?.error ||
                (view === "usage"
                  ? "現在このボードの使用量を表示できません。"
                  : "現在このボードのプランを表示できません。")}
            </p>,
          );
          return;
        }
        if (!response.ok) throw new Error();
        const data: PlanResponse = await response.json();
        if (signal.aborted) return;
        syncBodyPlan(data.plan.id);
        root.render(
          <BoardPlanPanel
            boardId={data.boardId}
            plan={{ ...data.plan, usage: data.usage, billing: data.billing }}
            headingLevel="h2"
            section={view === "usage" ? "usage" : "plan"}
            refresh={refresh}
          />,
        );
        return;
      }
      const response = await fetch("/api/account/settings", {
        cache: "no-store",
        signal,
      });
      if (signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        location.replace("/account");
        return;
      }
      if (!response.ok) throw new Error();
      const props: AccountData = await response.json();
      if (signal.aborted) return;
      identity(props.name, props.email, props.iconRevision);
      if (props.plan?.id) syncBodyPlan(props.plan.id);
      root.render(
        view === "support" ? (
          <SupportForm />
        ) : (
          <AccountContent
            {...props}
            refresh={refresh}
            onIconSaved={(revision) => identity(props.name, props.email, revision)}
            compact
          />
        ),
      );
    } catch {
      if (!signal.aborted)
        root.render(
          <p role="alert">
            {view === "usage"
              ? "使用量を取得できませんでした。"
              : view === "plan"
                ? "プラン・お支払い情報を取得できませんでした。"
                : "設定を取得できませんでした。"}
            <button type="button" onClick={refresh}>
              再読み込み
            </button>
          </p>,
        );
    }
  }
  void refresh();
  return () => {
    controller.abort();
    root.unmount();
  };
}

