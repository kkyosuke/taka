import { previewDeleteOnly } from "@/server/attachments/policy";
import { redirect } from "next/navigation";
import { accepted } from "@/server/legal";
import pages from "../../../.generated/pages.json";
import { getProfileIconRevision, profileIconRevision } from "@/server/profile-icon";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { homeLaunch, homeScreen } from "@/ui/home-screen";
import { savedHomeCompanion } from "../startup-companion";

export async function GET(request: Request) {
  const session = await getSession();
  const { searchParams } = new URL(request.url);
  const launch = homeLaunch(searchParams.get("launch"));
  if (!session) redirect(launch ? "/login" + launch.entry : "/login");
  if (!(await accepted(getTaskDatabase(), { userId: session.user.id })))
    redirect(launch ? "/consent" + launch.query : "/consent");

  let html = pages.board;
  if (launch) {
    html = html
      .replace(
        "</head>",
        '<link rel="stylesheet" href="/live/pwa-startup.css"><link rel="preload" href="/live/companion.bundle.js" as="script"><link rel="preload" href="/live/pwa-startup.js" as="script"></head>',
      )
      .replace(
        "<body data-authenticated>",
        `<body data-authenticated>
        <div class="pwa-startup" data-startup="board">
          <div class="pwa-startup-wash"></div><div class="pwa-startup-content">
            <span data-companion-art="front"></span>
            <span class="pwa-startup-label" role="status">起動中…</span>
          </div>
        </div>`,
      )
      .replace(
        '<script src="/live/todo-flight.js">',
        '<script src="/live/pwa-startup.js"></script><script src="/live/todo-flight.js">',
      );
  }
  // Installers may read the original document before the UI initializes.
  const choice = await savedHomeCompanion();
  if (choice) {
    const home = homeScreen(choice);
    const original = homeScreen();
    html = html
      .replace(
        `href="${original.manifest}"`,
        `href="${home.manifest}" data-home-companion="${choice.id}"`,
      )
      .replace(`href="${original.appleIcon}"`, `href="${home.appleIcon}"`)
      .replaceAll(`href="${original.launchPrefix}`, `href="${home.launchPrefix}`);
  }
  const revision = await getProfileIconRevision(getTaskDatabase(), session.user.id);
  const icon =
    revision && profileIconRevision.test(revision)
      ? ` data-profile-icon="${revision}"`
      : "";
  // Match the OS background while the board's first script is loading.
  const tint =
    launch && choice ? ` style="--launch-background:${choice.launchColor}"` : "";
  const policy = previewDeleteOnly() ? " data-attachment-delete-only" : "";
  html = html.replace(
    "<body data-authenticated>",
    `<body data-authenticated${policy}${icon}${tint}>`,
  );

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
      // The authenticated detail can compile the pinned, same-origin Jiku WASM only.
      "Content-Security-Policy":
        "script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data:; default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}
