import type { Metadata } from "next";
import { noIndexRobots } from "@/shared/seo";
import { BoardChoice, type BoardChoiceAgentIcon } from "@/ui/board-choice";
import { consentStatus } from "@/server/legal";
import ConsentPanel from "../../consent/panel";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { agent, agentIcon } from "@/server/db/schema/board";
import {
  agentIconRevisionPattern,
  agentIconUrl,
  resolveAgentIcon,
} from "@/shared/agent-icons";
import { getBoardPlan } from "@/server/plans/service";
import { TaskError } from "@/server/tasks/validation";
import { resolveActor } from "@/server/tasks/identity";
import { approval, authorization, authorizationQuery } from "@/server/oauth/protocol";
import { loginId } from "@/lib/login-id";
import LoginForm from "../../login-form";

export const metadata: Metadata = {
  title: "MCP 接続の許可 | taka",
  referrer: "same-origin",
  robots: noIndexRobots,
};
export default async function Authorize({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value !== "string")
      return <p>接続リクエストが重複しています。</p>;
    params.set(key, value);
  }
  const request = authorization(params);
  if (!request)
    return (
      <p role="alert">
        接続リクエストが無効です。AI 側で接続をやり直してください。
      </p>
    );
  const session = await getSession();
  if (!session) return <LoginForm registering={false} oauth />;
  const db = getTaskDatabase();
  const documents = await consentStatus(db, session.user.id);
  if (documents.some((d) => !d.acceptedAt))
    return (
      <ConsentPanel
        documents={documents}
        email={session.user.email}
        subject={session.user.id}
      />
    );
  let owner;
  try {
    owner = await resolveActor(db, null, async () => session.user.id);
  } catch (error) {
    if (error instanceof TaskError && error.status === 403) {
      return (
        <p role="alert">
          このアカウントでは現在 MCP 接続を利用できません。
        </p>
      );
    }
    throw error;
  }
  const [choices, plan] = await Promise.all([
    db
      .select({
        id: agent.id,
        name: agent.name,
        iconPreset: agent.iconPreset,
        iconRevision: agentIcon.revision,
      })
      .from(agent)
      .leftJoin(agentIcon, eq(agentIcon.agentId, agent.id))
      .where(
        and(
          eq(agent.boardId, owner.boardId),
          isNull(agent.disabledAt),
          isNull(agent.sourceAgentId),
        ),
      )
      .orderBy(asc(agent.createdAt), asc(agent.id)),
    getBoardPlan(db, owner.boardId),
  ]);
  const agentIcons: Record<string, BoardChoiceAgentIcon> = {};
  for (const [index, choice] of choices.entries()) {
    const resolved = resolveAgentIcon(choice.name, choice.iconPreset, index + 1);
    const imageUrl =
      choice.iconRevision && agentIconRevisionPattern.test(choice.iconRevision)
        ? agentIconUrl(choice.id, choice.iconRevision)
        : undefined;
    agentIcons[choice.id] =
      resolved.kind === "preset"
        ? {
            background: resolved.background,
            preset: resolved.preset,
            svgInner: resolved.svgInner,
            imageUrl,
          }
        : {
            background: resolved.background,
            preset: "initial",
            initial: resolved.initial,
            imageUrl,
          };
  }
  const canCreateAgent =
    plan.activeAgentLimit === null || choices.length < plan.activeAgentLimit;
  const time = String(Date.now()),
    query = authorizationQuery(params);
  return (
    <section className="oauth">
      <img src="/brand/mascot.svg" width="64" alt="" />
      <h1>MCP 接続を許可しますか？</h1>
      <p>
        <strong>{loginId(session.user.email) ?? session.user.email}</strong>{" "}
        のボードに、次のアプリがアクセスを求めています。
      </p>
      <div className="account-section">
        <h2 dir="auto">{request.clientName}</h2>
        <p>
          アプリの自己申告名です。自分で接続を開始した場合だけ許可してください。
        </p>
        <p>
          戻り先　<code>{request.redirectUri}</code>
        </p>
      </div>
      <p>
        許可すると、ボード全体および参加中の共有プロジェクト（役割に応じた範囲）のタスク・会話・成果物の閲覧、タスクの登録と更新、定期タスクの操作ができます。人としての返信や設定変更はできません。プロジェクトの作成・編集や指示の更新は、ボード所有者がこの AI に個別に許可した場合のみ可能です（共有プロジェクトでは管理者役割も必要）。
      </p>
      <form method="post" action="/oauth/consent">
        <input type="hidden" name="query" value={query} />
        <input type="hidden" name="time" value={time} />
        <input
          type="hidden"
          name="approval"
          value={approval(session.session.id, query, time)}
        />
        <BoardChoice
          label="接続する AI エージェント"
          name="agent"
          agentIcons={agentIcons}
        >
          <option disabled value="">
            選択してください
          </option>
          {choices.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}（{a.id.slice(0, 8)}）
            </option>
          ))}
          <option value="new" disabled={!canCreateAgent}>
            {canCreateAgent
              ? "新しいエージェントを作成"
              : "新しいエージェントを作成（上限に達しています）"}
          </option>
        </BoardChoice>
        {!canCreateAgent && (
          <p role="note">
            現在のプラン（{plan.name}）の有効な AI エージェント上限（
            {plan.activeAgentLimit}体）に達しています。既存のエージェントを選ぶか、
            <a href="/account">アカウント設定</a>からプランを変更してください。
          </p>
        )}
        <p>
          同じエージェントの以前の OAuth 接続は置き換わります。許可は最長 30
          日間有効で、AI エージェント管理から解除できます。
        </p>
        <button className="primary" name="decision" value="allow">
          接続を許可
        </button>
        <button
          className="secondary"
          name="decision"
          value="deny"
          formNoValidate
        >
          キャンセル
        </button>
      </form>
    </section>
  );
}
