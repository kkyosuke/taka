import { execFileSync } from "node:child_process";

// Use the revision's date so rebuilding the same release after midnight is stable.
export function boardVersion(runNumber, commitDate = () =>
  execFileSync("git", ["log", "-1", "--format=%cs"], { encoding: "utf8" }).trim()
) {
  if (!runNumber) return "開発版";
  const date = commitDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[1-9]\d*$/.test(runNumber))
    throw new Error("Invalid board version metadata");
  return `${date.replaceAll("-", ".")}（ビルド ${runNumber}）`;
}
