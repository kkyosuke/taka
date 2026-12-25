import type { Metadata } from "next";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { loginId } from "@/lib/login-id";
import { consentStatus } from "@/server/legal";
import { inspectInviteToken } from "@/server/tasks/sharing";
import { appPath } from "@/shared/routes";
import { noIndexRobots } from "@/shared/seo";
import {
  isValidInviteToken,
  projectRoleDescriptions,
  projectRoleLabels,
} from "@/shared/sharing";
import ConsentPanel from "../../consent/panel";
import LoginForm from "../../login-form";
import AcceptInviteForm from "./accept-form";

export const metadata: Metadata = {
  title: "プロジェクトへの招待 | TAKA",
  referrer: "no-referrer",
  robots: noIndexRobots,
};

function statusCopy(status: "invalid" | "expired" | "revoked" | "used") {
  switch (status) {
    case "expired":
      return {
        heading: "招待の有効期限が切れています",
        body: "プロジェクトの管理者に新しい招待を依頼してください。",
      };
    case "revoked":
      return {
        heading: "この招待は取り消されました",
        body: "プロジェクトの管理者によって無効化されています。",
      };
    case "used":
      return {
        heading: "この招待はすでに利用済みです",
        body: "利用回数の上限に達したか、すでに承諾されています。",
      };
    default:
      return {
        heading: "招待が見つかりません",
        body: "URL が正しいか確認するか、プロジェクトの管理者にお問い合わせください。",
      };
  }
}

export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const { token } = await params;
  const { mode } = await searchParams;
  if (!isValidInviteToken(token)) {
    const copy = statusCopy("invalid");
    return (
      <section className="oauth invite-card">
        <img src="/brand/mascot.svg" width="64" alt="" />
        <h1>{copy.heading}</h1>
        <p>{copy.body}</p>
        <div className="actions">
          <a className="button-link" href={appPath}>
            ボードへ戻る
          </a>
        </div>
      </section>
    );
  }

  const session = await getSession();
  if (!session) {
    const registering = mode === "register";
    return (
      <LoginForm
        registering={registering}
        oauth
        switchHref={registering ? `/invite/${token}` : `/invite/${token}?mode=register`}
      />
    );
  }

  const db = getTaskDatabase();
  const documents = await consentStatus(db, session.user.id);
  if (documents.some((d) => !d.acceptedAt)) {
    return (
      <ConsentPanel
        documents={documents}
        email={session.user.email}
        subject={session.user.id}
      />
    );
  }

  const inspection = await inspectInviteToken(db, token, {
    id: session.user.id,
    email: session.user.email,
    emailVerified: Boolean(session.user.emailVerified),
  });

  if (!("projectId" in inspection)) {
    const copy = statusCopy(inspection.status);
    return (
      <section className="oauth invite-card">
        <img src="/brand/mascot.svg" width="64" alt="" />
        <h1>{copy.heading}</h1>
        <p>{copy.body}</p>
        <div className="actions">
          <a className="button-link" href={appPath}>
            ボードへ戻る
          </a>
        </div>
      </section>
    );
  }

  const currentAccount = loginId(session.user.email) ?? session.user.email;

  return (
    <section className="oauth invite-card">
      <img src="/brand/mascot.svg" width="64" alt="" />
      <h1>プロジェクトへの招待</h1>
      <p>
        <strong>{currentAccount}</strong> としてログイン中です。
      </p>
      <div className="account-section invite-project-box">
        <div className="invite-project-head">
          <span
            className="invite-project-tile"
            style={{ backgroundColor: inspection.projectColor }}
            aria-hidden="true"
          >
            {inspection.projectIcon ? (
              <img src={inspection.projectIcon} width="32" height="32" alt="" />
            ) : null}
          </span>
          <div>
            <h2 dir="auto">{inspection.projectName}</h2>
            <p className="invite-meta">
              所有者: {inspection.ownerName} ・ 付与される権限:{" "}
              <strong>{projectRoleLabels[inspection.role]}</strong>
            </p>
          </div>
        </div>
        <p className="invite-role-desc">
          {projectRoleDescriptions[inspection.role]}
        </p>
      </div>

      {inspection.status === "already_member" ? (
        <div className="invite-notice">
          <p role="status">
            すでにこのプロジェクトに（
            {projectRoleLabels[inspection.existingRole ?? inspection.role]}
            ）として参加しています。
          </p>
          <div className="actions">
            <a className="button-link primary" href={`${appPath}#tasks`}>
              ボードを開く
            </a>
          </div>
        </div>
      ) : inspection.status === "email_mismatch" ? (
        <div className="invite-notice">
          <p className="error" role="alert">
            この招待は別のメールアドレス宛てに発行されています。招待を受け取ったメールアドレスのアカウントでログインし直してください。
          </p>
          <div className="actions">
            <a className="button-link" href={appPath}>
              ボードへ戻る
            </a>
          </div>
        </div>
      ) : (
        <AcceptInviteForm
          token={token}
          projectName={inspection.projectName}
        />
      )}
    </section>
  );
}
