"use client";
import { useRef, useState } from "react";
import { agentIconRevisionPattern } from "@/shared/agent-icons";

const rotationSafeSize = 8 * 1024 * 1024;

async function makeIcon(file: File) {
  if (!["image/jpeg", "image/png"].includes(file.type) || file.size > rotationSafeSize)
    throw Error("Choose a JPEG or PNG up to 8 MiB");
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const size = Math.min(bitmap.width, bitmap.height);
    if (!size) throw Error("Empty image");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw Error("Canvas unavailable");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 128, 128);
    ctx.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 128, 128);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", .86));
    if (!blob || blob.type !== "image/jpeg") throw Error("JPEG unavailable");
    return { blob, src: canvas.toDataURL("image/jpeg", .86) };
  } finally {
    bitmap.close();
  }
}

export function IconImage({ src }: { src: string }) {
  return <img src={src} alt="" onError={(event) => { event.currentTarget.hidden = true; }} />;
}

export const iconUrl = (revision: string) => "/api/account/profile-icon?v=" + encodeURIComponent(revision);

export default function ProfileIcon({ revision, initials, onSaved }: {
  revision: string | null;
  initials: string;
  onSaved: (revision: string | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ blob: Blob; src: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const src = preview?.src ?? (revision ? iconUrl(revision) : null);

  async function choose(file?: File) {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setPreview(null);
    try {
      setPreview(await makeIcon(file));
    } catch {
      setError("8 MB 以下の JPEG または PNG を選んでください。");
    } finally {
      if (input.current) input.current.value = "";
      setBusy(false);
    }
  }

  async function save(remove = false) {
    if (busy || (!remove && !preview)) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await fetch("/api/account/profile-icon", remove ? { method: "DELETE" } : {
        method: "POST", body: preview!.blob, headers: { "Content-Type": "image/jpeg" },
      });
      if (!result.ok) throw Error("Profile icon save failed");
      const { revision } = await result.json();
      if (!(remove ? revision === null : typeof revision === "string" && agentIconRevisionPattern.test(revision)))
        throw Error("Missing icon revision");
      onSaved(revision);
      setPreview(null);
      setNotice(remove ? "文字アイコンに戻しました。" : "アイコンを保存しました。");
    } catch {
      setError("アイコンを更新できませんでした。通信を確認して、もう一度お試しください。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="profile-icon-editor" aria-label="個人のアイコン">
      <div className="profile-icon-row">
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png"
          aria-label="アイコン画像"
          hidden
          onChange={(event) => {
            void choose(event.currentTarget.files?.[0]);
          }}
        />
        <button
          type="button"
          className="profile-icon-sample"
          aria-label="画像を選ぶ"
          title="画像を選ぶ"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <span className="profile-icon-frame" aria-hidden="true">
            <span className="profile-icon-initials">{initials}</span>
            {src && <IconImage key={src} src={src} />}
          </span>
          <span className="profile-icon-badge" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 8h3l2-2h6l2 2h3v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z" />
              <circle cx="12" cy="13" r="3" />
            </svg>
          </span>
        </button>
        <div className="profile-icon-meta">
          <strong>個人のアイコン</strong>
          <small>
            {preview
              ? "プレビュー中・保存で反映"
              : revision
                ? "タップして画像を変更"
                : "JPEG・PNG / 8MBまで"}
          </small>
        </div>
        {(preview || revision) && (
          <button
            type="button"
            className="profile-icon-clear"
            disabled={busy}
            title={preview ? "選択を取り消す" : "個人のアイコンを削除"}
            aria-label={preview ? "選択を取り消す" : "個人のアイコンを削除"}
            onClick={() => {
              if (preview) setPreview(null);
              else void save(true);
            }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        )}
      </div>
      {preview && (
        <div className="profile-icon-actions">
          <button
            type="button"
            className="secondary profile-icon-save"
            disabled={busy}
            onClick={() => {
              void save();
            }}
          >
            アイコンを保存
          </button>
        </div>
      )}
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        notice && <p role="status">{notice}</p>
      )}
    </section>
  );
}
