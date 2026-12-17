import { readFile } from "node:fs/promises";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";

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
  // Demo role edits never grant access to this route.
  const allowed = (process.env.TAKA_ADMIN_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim().toLowerCase())
    .filter(Boolean);
  if (
    !session.user.emailVerified ||
    !allowed.includes(session.user.email.toLowerCase())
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
