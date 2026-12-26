import { pathToFileURL } from "node:url";

// No logs, inputs, branch names, hostnames or credentials in the payload.
export async function notify(env, send = fetch) {
  if (!/^[0-9]+$/.test(env.GITHUB_RUN_ID)) throw Error("Invalid run");
  const job = env.FAILED_JOB;
  if (!["verify", "release_head", "releasable", "release_tag", "dev", "prd"].includes(job))
    throw Error("Invalid stage");
  const url = "https://github.com/kkyosuke/taka/actions/runs/" + env.GITHUB_RUN_ID;
  const text = "TAKA のリリースに失敗しました（" + job + "） " + url;
  console.error("::error title=TAKA release::" + text);
  const hook = env.TAKA_DEPLOY_ALERT_WEBHOOK;
  if (!hook) return;
  try {
    const endpoint = new URL(hook);
    if (endpoint.origin !== "https://hooks.slack.com" || !endpoint.pathname.startsWith("/services/"))
      throw Error();
    const result = await send(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!result.ok) throw Error();
  } catch {
    throw Error("Deployment notification failed. Check Slack webhook configuration.");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  await notify(process.env);
