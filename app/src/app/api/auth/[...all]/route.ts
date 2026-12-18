import { accepted, consentRequired } from "@/server/legal";
import { report } from "@/lib/operations";
import { getAuth, getSession, getTaskDatabase } from "@/lib/auth";
export const runtime = "nodejs";
export async function GET(request: Request) {
  const path = new URL(request.url).pathname;
  if (
    !["/api/auth/sign-out", "/api/auth/get-session"].includes(path) &&
    request.headers.has("cookie")
  ) {
    const session = await getSession();
    if (
      session &&
      !(await accepted(getTaskDatabase(), { userId: session.user.id }))
    )
      return consentRequired();
  }
  return report("auth", await getAuth().handler(request));
}
export const POST = GET;
