import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const docPath =
  /^(?:(?:app\/)?(?:README|AGENTS)\.md|docs\/[a-z0-9-]+\.md|\.github\/pull_request_template\.md)$/;
const specPath = /^app\/tests\/[a-z0-9-]+\.spec\.ts$/;

export type VerificationPlan = {
  scope: "docs" | "pr-fast" | "pr-specs" | "full";
  specs: string[];
};

// PRs run lightweight verification (Option B): docs-only skips tests; code and
// config PRs run checks + @api plus only changed existing Playwright specs.
// Directories below docs/ ship with the app and are never treated as docs-only.
export function planFor(
  paths: string[],
  exists: (path: string) => boolean = () => true,
): VerificationPlan {
  if (!paths.length) return { scope: "full", specs: [] };
  const changes = paths.filter((path) => !docPath.test(path));
  if (!changes.length) return { scope: "docs", specs: [] };
  const specs = [
    ...new Set(
      changes
        .filter((path) => specPath.test(path) && exists(path))
        .map((path) => path.slice("app/".length)),
    ),
  ].sort();
  if (specs.length) return { scope: "pr-specs", specs };
  return { scope: "pr-fast", specs: [] };
}

export function verificationPlan(
  event: string,
  base: string,
  cwd = process.cwd(),
): VerificationPlan {
  if (event !== "pull_request" || !/^[0-9a-f]{40}$/.test(base))
    return { scope: "full", specs: [] };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    // GitHub checks out the PR merge commit. Compare with its first parent,
    // keeping both sides of renames and never splitting a filename on LF.
    if (git("rev-parse", "HEAD^1").trim() !== base) return { scope: "full", specs: [] };
    const diff = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--");
    return planFor(
      diff.split("\0").filter(Boolean),
      (path) => existsSync(join(cwd, path)),
    );
  } catch {
    console.warn("Could not read PR diff, running all checks");
    return { scope: "full", specs: [] };
  }
}

if (import.meta.main) {
  const plan = verificationPlan(process.env.GITHUB_EVENT_NAME ?? "", process.env.BASE_SHA ?? "");
  const specs = plan.specs.join(" ");
  console.log("Verification scope:", plan.scope, specs ? `(${specs})` : "");
  appendFileSync(process.env.GITHUB_OUTPUT!, `scope=${plan.scope}\nspecs=${specs}\n`);
}
