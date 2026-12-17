import { readFile } from "node:fs/promises";
import { renderNews } from "@/server/admin/news";
import { publicNews } from "@/server/admin/read";
import { getSession, getTaskDatabase } from "@/lib/auth";

export async function GET() {
  const page = (await getSession()) ? "board" : "site";
  let html = await readFile(process.cwd() + `/.generated/${page}.html`, "utf8");
  if (page === "site") {
    const news = renderNews(await publicNews(getTaskDatabase()));
    html = html.replace("<!-- public-news -->", () => news);
  }
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
