import { accepted, consentRequired } from "@/server/legal";
import { report } from "@/lib/operations";
import { getAuth, getSession, getTaskDatabase } from "@/lib/auth";
import { boundAuthRequest, withNoStoreAuthHeaders } from "@/server/auth-http";
export const runtime = "nodejs";
export async function GET(request: Request) {
  const bounded = await boundAuthRequest(request);
  if (bounded instanceof Response) return report("auth", bounded);
  const path = new URL(bounded.url).pathname;
  if (
    !["/api/auth/sign-out", "/api/auth/get-session"].includes(path) &&
    bounded.headers.has("cookie")
  ) {
    const session = await getSession();
    if (
      session &&
      !(await accepted(getTaskDatabase(), { userId: session.user.id }))
    )
      return consentRequired();
  }
  return report(
    "auth",
    withNoStoreAuthHeaders(await getAuth().handler(bounded)),
  );
}
export const POST = GET;
