import {
  clientMethods,
  issuer,
  metadataHeaders,
} from "@/server/oauth/protocol";
export function GET() {
  const url = issuer();
  return Response.json(
    {
      issuer: url,
      authorization_response_iss_parameter_supported: true,
      authorization_endpoint: url + "/oauth/authorize",
      token_endpoint: url + "/oauth/token",
      registration_endpoint: url + "/oauth/register",
      revocation_endpoint: url + "/oauth/revoke",
      scopes_supported: ["mcp"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: clientMethods,
      revocation_endpoint_auth_methods_supported: clientMethods,
    },
    { headers: metadataHeaders },
  );
}
