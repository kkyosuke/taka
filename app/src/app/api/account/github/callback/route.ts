import { finishGithub, githubConfig } from "@/server/integrations/github";
import { githubOwner, privateHeaders } from "../access";

// Never forward the authorization code, GitHub error text or a supplied return URL.
export async function GET(request: Request) {
  let result = "failed";
  try {
    const owner = await githubOwner(request);
    if (owner instanceof Response) {
      result = "invalid";
    } else {
      const config = githubConfig();
      if (config) result = await finishGithub(owner.db, config, owner, new URL(request.url).searchParams);
    }
  } catch {
    // The existing connection remains available if reauthorization fails.
  }
  return new Response(null, {
    status: 303,
    headers: { ...privateHeaders, Location: "/app#integrations/" + result },
  });
}
