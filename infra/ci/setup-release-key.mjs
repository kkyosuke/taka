// Use the administrator's local gh login. The key travels to gh over stdin.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const repo = "kkyosuke/taka";
const name = "TAKA_RELEASE_KEY";
export function setupReleaseKey(gh) {
  const exists = () => {
    const keys = gh(["api", "--paginate", "repos/" + repo + "/actions/secrets", "--jq", ".secrets[].name"]);
    return keys.split(/\s+/).includes(name);
  };
  if (exists()) return "Already registered. No changes made.";
  gh(["secret", "set", name, "--repo", repo], randomBytes(32).toString("hex"));
  if (!exists()) throw Error("Could not confirm registration");
  return "TAKA_RELEASE_KEY registered";
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_ACTIONS || process.argv[2] !== "--apply")
    throw Error("Run locally with --apply");
  try {
    console.log(setupReleaseKey((args, input) =>
      execFileSync("gh", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] })));
  } catch {
    console.error("Could not verify TAKA_RELEASE_KEY. Check gh access to repository Actions secrets.");
    process.exitCode = 1;
  }
}
