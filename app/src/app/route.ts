import { readFile } from "node:fs/promises";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";

export async function GET() {
  if (!(await getSession())) redirect("/login");
  const html = await readFile(process.cwd() + "/.generated/board.html", "utf8");
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
