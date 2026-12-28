import { getAttachmentBucket } from "@/lib/runtime";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { consentRequired } from "@/server/legal";
import { resolveSessionAccess } from "@/server/tasks/identity";
import { forbidden, missing, parseBody, TaskError } from "@/server/tasks/validation";
import { pdfPreviewHeaders, previewHeaders, renderMarkdownAttachmentHtml } from "@/server/attachments/content";
import { deleteAttachment, listAttachments, readAttachment, saveAttachment, shareAttachment } from "@/server/attachments/service";
import { isTextAttachmentMedia } from "@/shared/attachments";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string; file?: string[] }> };
const json = (value: unknown, status = 200) => Response.json(value, {
  status,
  headers: { "Cache-Control": "private, no-store" },
});

async function handle(request: Request, context: Context) {
  try {
    if (request.headers.has("authorization")) forbidden();
    if (request.method !== "GET" &&
      request.headers.get("origin") !== new URL(process.env.BETTER_AUTH_URL!).origin)
      forbidden();
    const session = await getSession();
    if (!session) return json({ error: "認証が必要です。" }, 401);
    const db = getTaskDatabase();
    const access = await resolveSessionAccess(db, session.user.id);
    if (!access.accepted) return consentRequired();
    const { actor } = access;
    const { id, file = [] } = await context.params;

    if (file.length === 0 && request.method === "GET")
      return json(await listAttachments(db, actor, id, new URL(request.url).searchParams.get("cursor"), new URL(request.url).searchParams.has("artifacts")));
    if (file.length === 0 && request.method === "POST")
      return json(await saveAttachment(db, actor, id, request, getAttachmentBucket()), 201);
    if (file.length === 1 && request.method === "PATCH")
      return json(await shareAttachment(db, actor, id, file[0], (await parseBody(request)).shared));
    if (file.length === 1 && request.method === "DELETE") {
      await deleteAttachment(db, actor, id, file[0], getAttachmentBucket());
      return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
    }
    if (file.length === 1 && request.method === "GET") {
      const { name, media, bytes } = await readAttachment(db, actor, id, file[0], getAttachmentBucket());
      const render = new URL(request.url).searchParams.get("render");
      if (media === "text/markdown" && render === "html") {
        const html = renderMarkdownAttachmentHtml(bytes);
        return new Response(new Uint8Array(html), {
          headers: {
            ...previewHeaders,
            "Content-Type": "text/html; charset=utf-8",
          },
        });
      }
      if (media === "application/pdf") {
        return new Response(bytes, {
          headers: {
            ...pdfPreviewHeaders(name),
            "Content-Type": "application/pdf",
          },
        });
      }
      return new Response(bytes, {
        headers: {
          ...previewHeaders,
          "Content-Type": isTextAttachmentMedia(media) ? `${media}; charset=utf-8` : media,
        },
      });
    }
    missing();
  } catch (error) {
    if (error instanceof TaskError) return json({ error: error.message }, error.status);
    console.error("Attachment API failed", error instanceof Error ? error.name : "Unknown");
    return json({ error: "添付ファイルを処理できませんでした。" }, 500);
  }
}
export { handle as GET, handle as POST, handle as DELETE, handle as PATCH };
