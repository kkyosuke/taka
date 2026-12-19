import { redirect } from "next/navigation";
import { accepted } from "@/server/legal";
import pages from "../../.generated/pages.json";
import { renderNews } from "@/server/admin/news";
import { publicNews } from "@/server/admin/read";
import { getSession, getTaskDatabase } from "@/lib/auth";

export async function GET(request: Request) {
  const session = await getSession();
  const { searchParams } = new URL(request.url);
  if (!session && searchParams.get("launch") === "home")
    redirect("/login#todo");
  const guide = searchParams.get("view") === "plugins";
  const page = session && !guide ? "board" : "site";
  if (
    session &&
    !guide &&
    !(await accepted(getTaskDatabase(), { userId: session.user.id }))
  )
    redirect("/consent");
  let html = pages[page];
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
