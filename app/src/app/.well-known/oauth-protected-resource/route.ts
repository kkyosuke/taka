import { issuer, metadataHeaders, resource } from "@/server/oauth/protocol";
export function GET() {
  return Response.json(
    {
      resource: resource(),
      authorization_servers: [issuer()],
      scopes_supported: ["mcp"],
      bearer_methods_supported: ["header"],
    },
    { headers: metadataHeaders },
  );
}
