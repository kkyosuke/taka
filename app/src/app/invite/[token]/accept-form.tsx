"use client";

import { useState } from "react";
import { appPath } from "@/shared/routes";
import { BusyButton } from "@/ui/loading-ui";

export default function AcceptInviteForm({
  token,
  projectName,
}: {
  token: string;
  projectName: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function accept() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/tasks/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error || "招待を承諾できませんでした。");
        return;
      }
      location.replace(`${appPath}#tasks`);
    } catch {
      setError("通信に失敗しました。もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="invite-actions">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <BusyButton
          type="button"
          className="primary"
          busy={busy}
          busyLabel="参加しています…"
          onClick={accept}
        >
          {`「${projectName}」に参加する`}
        </BusyButton>
        <a className="button-link" href={appPath}>
          ボードへ戻る
        </a>
      </div>
    </div>
  );
}
