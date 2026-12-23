import release from "../../../../.generated/release.json";
import { releaseVersion } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export function GET() {
  // This route never reads a session, board or DB. Both the document and this
  // response come from the same artifact; neither reports a queued deployment.
  const build = release as { sequence: number; revision: string } | null;
  const version = build ? releaseVersion() : null;
  const payload = build && version ? { ...build, version } : build;
  return Response.json(payload, {
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
