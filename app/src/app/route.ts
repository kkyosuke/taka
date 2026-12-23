import { redirect } from "next/navigation";
import pages from "../../.generated/pages.json";
import { renderNews } from "@/server/admin/news";
import { publicNews } from "@/server/admin/read";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { appPath } from "@/shared/routes";
import { homeLaunch } from "@/ui/home-screen";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const launch = homeLaunch(searchParams.get("launch"));
  // Preserve previously installed PWA start_url and shortcut links targeting "/?launch=...".
  if (launch) redirect(appPath + launch.query);

  const [session, announcements] = await Promise.all([
    getSession(),
    publicNews(getTaskDatabase()),
  ]);
  const html = pages.site
    .replace(
      "<!-- account-links -->",
      session
        ? `<a class="btn small" href="${appPath}">ボードを開く<svg><use href="#right" /></svg></a>`
        : '<a href="/login">ログイン</a>',
    )
    .replace("<!-- public-news -->", () => renderNews(announcements));

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
