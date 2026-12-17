import { readFile } from "node:fs/promises";
import { notFound, redirect } from "next/navigation";
import { identify } from "@/server/admin/service";
import { getSession, getTaskDatabase } from "@/lib/auth";

const sections = new Set(["users", "logs", "announcements", "operators"]);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ section?: string[] }> },
) {
  const { section = [] } = await params;
  if (section.length > 1 || (section.length && !sections.has(section[0])))
    notFound();
  const session = await getSession();
  if (!session) redirect("/login");
  if (
    !(await identify(
      getTaskDatabase(),
      session.user.id,
      process.env.TAKA_ADMIN_EMAILS,
    ))
  ) {
    return new Response("この画面を開くには運営権限が必要です。", {
      status: 403,
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }
  const html = await readFile(process.cwd() + "/.generated/admin.html", "utf8");
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
