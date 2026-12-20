import { redirect } from "next/navigation";
import { accepted } from "@/server/legal";
import pages from "../../.generated/pages.json";
import { getProfileIconRevision, profileIconRevision } from "@/server/profile-icon";
import { renderNews } from "@/server/admin/news";
import { publicNews } from "@/server/admin/read";
import { getSession, getTaskDatabase } from "@/lib/auth";

export async function GET(request: Request) {
  const session = await getSession();
  const { searchParams } = new URL(request.url);
  const guide = searchParams.get("view") === "plugins";
  const launch = !guide && searchParams.get("launch") === "home";
  if (!session && launch) redirect("/login?launch=home#todo");
  const page = session && !guide ? "board" : "site";
  if (
    session &&
    !guide &&
    !(await accepted(getTaskDatabase(), { userId: session.user.id }))
  )
    redirect(launch ? "/consent?launch=home" : "/consent");
  let html = pages[page];
  if (launch && page === "board") {
    html = html
      .replace("</head>", '<link rel="stylesheet" href="/live/pwa-startup.css"><link rel="preload" href="/live/companion.bundle.js" as="script"><link rel="preload" href="/live/pwa-startup.js" as="script"></head>')
      .replace("<body data-authenticated>", `<body data-authenticated>
        <div class="pwa-startup" data-startup="board">
          <div class="pwa-startup-wash"></div><div class="pwa-startup-content">
            <span data-companion-art="front"></span>
            <span class="pwa-startup-label" role="status">起動中…</span>
          </div>
        </div>`)
      .replace('<script src="/live/todo-flight.js">', '<script src="/live/pwa-startup.js"></script><script src="/live/todo-flight.js">');
  }
  if (page === "board" && session) {
    const revision = await getProfileIconRevision(getTaskDatabase(), session.user.id);
    if (revision && profileIconRevision.test(revision))
      html = html.replace("<body data-authenticated>", `<body data-authenticated data-profile-icon="${revision}">`);
  }
  if (page === "site") {
    html = html.replace(
      "<!-- account-links -->",
      session ? '<a href="/#agents">戻る</a>' : '<a href="/login">ログイン</a>',
    );
    const news = renderNews(await publicNews(getTaskDatabase()));
    html = html.replace("<!-- public-news -->", () => news);
  }
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      // The authenticated detail can compile the pinned, same-origin Jiku WASM only.
      "Content-Security-Policy":
        (page === "board" ? "script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data:; " : "") +
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
