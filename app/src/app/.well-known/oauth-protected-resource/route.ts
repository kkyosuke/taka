import { issuer, metadataHeaders, resource } from "@/server/oauth/protocol";
import release from "../../../../.generated/release.json";

// The dev runner can reach discovery while the Web API remains IP-restricted.
export function GET() {
  const headers = new Headers(metadataHeaders);
  const build = release as { sequence: number; revision: string } | null;
  if (build) headers.set("X-TAKA-Release", `${build.sequence}:${build.revision}`);
  return Response.json(
    {
      resource: resource(),
      authorization_servers: [issuer()],
      scopes_supported: ["mcp"],
      bearer_methods_supported: ["header"],
    },
    { headers },
  );
}
