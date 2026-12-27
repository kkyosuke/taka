import { acceptedQuery, isAccepted } from "@/server/legal";
import pages from "../../../../.generated/pages.json";
import { notFound, redirect } from "next/navigation";
import { identifyQuery, resolveIdentify } from "@/server/admin/service";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { adminSections } from "@/shared/routes";

const sections = new Set<string>(adminSections);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ section?: string[] }> },
) {
  const { section = [] } = await params;
  if (section.length > 1 || (section.length && !sections.has(section[0])))
    notFound();
  const session = await getSession();
  if (!session) redirect("/login");
  const db = getTaskDatabase();
  const [consentRows, [account]] = await db.batch([
    acceptedQuery(db, { userId: session.user.id }),
    identifyQuery(db, session.user.id),
  ]);
  if (!isAccepted(consentRows))
    redirect(
      "/consent?next=" + encodeURIComponent(new URL(_request.url).pathname),
    );
  const actor = await resolveIdentify(
    db,
    session.user.id,
    account,
    section[0] === "support" ? undefined : process.env.TAKA_ADMIN_EMAILS,
  );
  if (section[0] === "support" && actor?.role !== "admin") notFound();
  if (!actor) {
    return new Response("この画面を開くには運営権限が必要です。", {
      status: 403,
      headers: {
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }
  // The role only controls the initial display. All API calls still authorize
  // the current session independently.
  const html = pages.admin.replace(
    "<body data-hosted>",
    `<body data-hosted data-role="${actor.role}">`,
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
