import { execFileSync } from "node:child_process";
import { deploymentRelease, parseSemverTag } from "./deployment-release.mjs";

// Use the same release for the menu, document and API. Keep the display date
// out of the public manifest and stable across rebuilds after midnight.
export function boardRelease(env, commitDate = () =>
  execFileSync("git", ["log", "-1", "--format=%cs"], { encoding: "utf8" }).trim()
) {
  const release = deploymentRelease(env);
  if (!release) return { release: null, version: "開発版" };
  const tag =
    parseSemverTag(env.TAKA_RELEASE_VERSION) ??
    (env.GITHUB_REF_TYPE === "tag" ? parseSemverTag(env.GITHUB_REF_NAME) : null);
  if (tag) return { release, version: tag };
  const date = commitDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    throw new Error("Invalid board version metadata");
  return { release, version: `${date.replaceAll("-", ".")}（ビルド ${release.sequence}）` };
}
