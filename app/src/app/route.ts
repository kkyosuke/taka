import { readFile } from "node:fs/promises";
import { getSession } from "@/lib/auth";

export async function GET() {
  const page = (await getSession()) ? "board" : "site";
  const html = await readFile(
    process.cwd() + `/.generated/${page}.html`,
    "utf8",
  );
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
