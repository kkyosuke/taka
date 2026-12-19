import release from "../../../../.generated/release.json";

export const dynamic = "force-dynamic";

export function GET() {
  // This route never reads a session, board or DB. Both the document and this
  // response come from the same artifact; neither reports a queued deployment.
  return Response.json(release, {
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
