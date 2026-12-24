import { previewDeleteOnly } from "@/server/attachments/policy";
import { redirect } from "next/navigation";
import { acceptedQuery, isAccepted } from "@/server/legal";
import assets from "../../../.generated/assets.json";
import pages from "../../../.generated/pages.json";
import { ownerPlanQuery } from "@/server/plans/service";
import { profileIconRevision, profileIconRevisionQuery } from "@/server/profile-icon";
import { resolvePlanId } from "@/shared/plans";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { homeLaunch, homeScreen } from "@/ui/home-screen";
import { releaseVersion } from "@/lib/runtime";
import { savedHomeCompanion } from "../startup-companion";

export async function GET(request: Request) {
  const session = await getSession();
  const { searchParams } = new URL(request.url);
  const launch = homeLaunch(searchParams.get("launch"));
  if (!session) redirect(launch ? "/login" + launch.entry : "/login");
  const db = getTaskDatabase();
  const [[consentRows, [iconRow], [planRow]], choice] = await Promise.all([
    db.batch([
      acceptedQuery(db, { userId: session.user.id }),
      profileIconRevisionQuery(db, session.user.id),
      ownerPlanQuery(db, session.user.id),
    ]),
    savedHomeCompanion(),
  ]);
  if (!isAccepted(consentRows))
    redirect(launch ? "/consent" + launch.query : "/consent");

  let html = pages.board;
  const version = releaseVersion();
  if (version) {
    html = html.replaceAll(
      /<small class="board-version">[^<]*<\/small>/g,
      `<small class="board-version">バージョン ${version}</small>`,
    );
  }
  if (launch) {
    html = html
      .replace(
        "</head>",
        `<link rel="stylesheet" href="/live/pwa-startup.css"><link rel="preload" href="${assets.companionBundle}" as="script"><link rel="preload" href="/live/pwa-startup.js" as="script"></head>`,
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
        "<!-- pwa-startup-slot -->",
        '<script src="/live/pwa-startup.js"></script>',
      );
  }
  // Installers may read the original document before the UI initializes.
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
  const revision = iconRow?.revision ?? null;
  const icon =
    revision && profileIconRevision.test(revision)
      ? ` data-profile-icon="${revision}"`
      : "";
  const planId = resolvePlanId(planRow?.tier ?? planRow?.planId);
  const planAttr = ` data-plan="${planId}"`;
  // Match the OS background while the board's first script is loading.
  const tint =
    launch && choice ? ` style="--launch-background:${choice.launchColor}"` : "";
  const policy = previewDeleteOnly() ? " data-attachment-delete-only" : "";
  html = html.replace(
    "<body data-authenticated>",
    `<body data-authenticated${policy}${icon}${planAttr}${tint}>`,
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
