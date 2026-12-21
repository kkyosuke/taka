import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

// Only narrow a PR when every changed path is understood. The directories
// below docs/ include HTML, CSS and JS that are shipped with the app.
export function scopeFor(paths: string[]) {
  if (!paths.length) return "full";
  const changes = paths.filter(path =>
    !/^(?:(?:app\/)?(?:README|AGENTS)\.md|docs\/[a-z0-9-]+\.md|\.github\/pull_request_template\.md)$/.test(path)
  );
  if (!changes.length) return "docs";
  if (changes.every(path => /^app\/tests\/[a-z0-9-]+\.spec\.ts$/.test(path)))
    return "playwright";
  if (changes.every(path =>
    /^(?:app\/tests\/db|(?:infra|mcp|cron)\/tests)\/[a-z0-9-]+\.test\.ts$/.test(path) ||
    /^(?:infra\/(?:config|index|vapid|zone)|cron\/src\/index)\.ts$/.test(path)
  )) return "no-browser";
  return "full";
}

export function verificationScope(event: string, base: string, cwd = process.cwd()) {
  if (event !== "pull_request" || !/^[0-9a-f]{40}$/.test(base)) return "full";
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    // GitHub checks out the PR merge commit. Compare with its first parent,
    // keeping both sides of renames and never splitting a filename on LF.
    if (git("rev-parse", "HEAD^1").trim() !== base) return "full";
    const diff = git("diff", "--no-renames", "--name-only", "-z", base, "HEAD", "--");
    return scopeFor(diff.split("\0").filter(Boolean));
  } catch {
    console.warn("Could not read PR diff, running all checks");
    return "full";
  }
}

if (import.meta.main) {
  const scope = verificationScope(process.env.GITHUB_EVENT_NAME ?? "", process.env.BASE_SHA ?? "");
  console.log("Verification scope:", scope);
  appendFileSync(process.env.GITHUB_OUTPUT!, `scope=${scope}\n`);
}
