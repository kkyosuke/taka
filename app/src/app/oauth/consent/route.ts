import { accepted, consentRequired } from "@/server/legal";
import { getSession, getTaskDatabase } from "@/lib/auth";
import { manage, resolveActor } from "@/server/tasks/identity";
import { TaskError } from "@/server/tasks/validation";
import { issueCode } from "@/server/oauth/grants";
import {
  approval,
  authorization,
  body,
  equal,
  invalid,
  issuer,
  unique,
} from "@/server/oauth/protocol";

export async function POST(request: Request) {
  if (request.headers.get("origin") !== issuer()) return invalid();
  const session = await getSession();
  if (!session) return invalid("login_required");
  const raw = await body(request, false, 40960);
  if (raw === null) return invalid();
  const p = new URLSearchParams(raw);
  const query = p.get("query") ?? "",
    time = p.get("time") ?? "",
    decision = p.get("decision");
  const age = Date.now() - Number(time);
  if (
    !unique(p) ||
    !(age >= 0 && age < 600000) ||
    !equal(p.get("approval") ?? "", approval(session.session.id, query, time))
  )
    return invalid();
  const intent = authorization(new URLSearchParams(query));
  if (!intent) return invalid();
  const callback = new URL(intent.redirectUri);
  callback.searchParams.set("iss", issuer());
  if (intent.state !== null) callback.searchParams.set("state", intent.state);
  if (decision === "deny") callback.searchParams.set("error", "access_denied");
  else if (decision === "allow") {
    const db = getTaskDatabase();
    if (!(await accepted(db, { userId: session.user.id })))
      return consentRequired();
    let owner;
    let id = p.get("agent");
    try {
      owner = await resolveActor(db, null, async () => session.user.id);
      if (id === "new") {
        const created = await manage(db, owner, ["agents"], "POST", {
          name: intent.clientName.trim().slice(0, 48),
        });
        if (!("id" in created)) return invalid();
        id = created.id;
      }
    } catch (error) {
      if (error instanceof TaskError) {
        return Response.json(
          { error: error.message },
          { status: error.status, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw error;
    }
    if (!id) return invalid();
    const code = await issueCode(db, owner.boardId, id, intent);
    if (!code) return invalid("access_denied");
    callback.searchParams.set("code", code);
  } else return invalid();
  return new Response(null, {
    status: 303,
    headers: {
      Location: callback.href,
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    },
  });
}
