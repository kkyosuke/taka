import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { compareSemverTags, parseSemverTag } from "../../app/scripts/deployment-release.mjs";

export const ACTIONS_APP_ID = 15368;
const shaPattern = /^[0-9a-f]{40}$/;
const zeroSha = "0".repeat(40);
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const runUrlPattern = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/actions\/runs\/([1-9]\d*)(?:\/|$)/;

function validSha(value) {
  return typeof value === "string" && shaPattern.test(value) && value !== zeroSha;
}

function resolveTagCommit(repo, tag, api) {
  const ref = api(`/repos/${repo}/git/ref/tags/${tag}`);
  if (ref?.ref !== "refs/tags/" + tag)
    throw new Error("GitHub did not return the requested release tag.");
  if (ref?.object?.type === "commit" && validSha(ref.object.sha)) return ref.object.sha;
  if (ref?.object?.type === "tag" && validSha(ref.object.sha)) {
    const annotated = api(`/repos/${repo}/git/tags/${ref.object.sha}`);
    if (annotated?.object?.type === "commit" && validSha(annotated.object.sha))
      return annotated.object.sha;
  }
  throw new Error("Release tag does not point directly to a commit.");
}

export function findNewerSemverTag(tag, refs) {
  if (!Array.isArray(refs)) throw new Error("Cannot read existing release tags.");
  let newest = null;
  for (const item of refs) {
    if (typeof item?.ref !== "string" || !item.ref.startsWith("refs/tags/")) continue;
    const candidate = parseSemverTag(item.ref.slice("refs/tags/".length));
    if (!candidate) continue;
    if (compareSemverTags(candidate, tag) > 0 &&
        (!newest || compareSemverTags(candidate, newest) > 0)) {
      newest = candidate;
    }
  }
  return newest;
}

export function checkLatestReleaseTag(env, api) {
  const repo = env.GITHUB_REPOSITORY ?? "";
  const sha = env.GITHUB_SHA ?? "";
  if (!repoPattern.test(repo)) throw new Error("Invalid repository identifier.");
  if (!validSha(sha)) throw new Error("Invalid workflow commit SHA.");
  if (env.GITHUB_REF_TYPE !== "tag") throw new Error("Production deploy requires a SemVer tag.");
  const tag = parseSemverTag(env.GITHUB_REF_NAME);
  if (!tag) throw new Error("Invalid SemVer tag. Use vMAJOR.MINOR.PATCH.");
  if (resolveTagCommit(repo, tag, api) !== sha)
    throw new Error("Release tag commit does not match workflow SHA.");
  const refs = api(`/repos/${repo}/git/matching-refs/tags/v`, { paginate: true });
  const newer = findNewerSemverTag(tag, refs);
  return { current: !newer, latest: newer ?? tag, version: tag };
}

export function verifyReleaseTag(env, api) {
  const latest = checkLatestReleaseTag(env, api);
  if (!latest.current) {
    throw new Error(
      `Release tag ${latest.version} is older than existing release ${latest.latest}.`,
    );
  }
  const repo = env.GITHUB_REPOSITORY;
  const sha = env.GITHUB_SHA;
  const compare = api(`/repos/${repo}/compare/main...${sha}`);
  if ((compare?.status !== "identical" && compare?.status !== "behind") ||
      compare?.ahead_by !== 0) {
    throw new Error("Tagged commit is not on main. Only verified main commits can be released.");
  }

  const checkRuns = api(`/repos/${repo}/commits/${sha}/check-runs?check_name=releasable&per_page=100`);
  const releasableRunIds = new Set();
  for (const check of checkRuns?.check_runs ?? []) {
    if (check?.name !== "releasable" ||
        check?.app?.id !== ACTIONS_APP_ID ||
        check?.status !== "completed" ||
        check?.conclusion !== "success") continue;
    const match = runUrlPattern.exec(check.details_url ?? "");
    if (match && match[1].toLowerCase() === repo.toLowerCase()) releasableRunIds.add(match[2]);
  }
  if (!releasableRunIds.size) {
    throw new Error("Commit has not passed the releasable check on main.");
  }

  const runsResponse = api(
    `/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&branch=main&status=success&per_page=100`,
  );
  const runs = (runsResponse?.workflow_runs ?? [])
    .filter((run) =>
      Number.isSafeInteger(run?.id) && run.id > 0 &&
      Number.isSafeInteger(run?.run_number) && run.run_number > 0 &&
      Number.isSafeInteger(run?.run_attempt) && run.run_attempt > 0 &&
      run.head_sha === sha &&
      run.event === "push" &&
      run.head_branch === "main" &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      releasableRunIds.has(String(run.id)),
    )
    .sort((a, b) => b.run_number - a.run_number);
  if (!runs.length) {
    throw new Error("No passing main push workflow run matches the releasable check.");
  }

  const prefix = `release-${sha}-`;
  for (const run of runs) {
    const artifactsResponse = api(`/repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`);
    let best = null;
    for (const artifact of artifactsResponse?.artifacts ?? []) {
      if (artifact?.expired !== false ||
          !Number.isSafeInteger(artifact?.id) || artifact.id <= 0 ||
          typeof artifact?.name !== "string" || !artifact.name.startsWith(prefix)) continue;
      const attemptText = artifact.name.slice(prefix.length);
      if (!/^[1-9]\d*$/.test(attemptText)) continue;
      const attempt = Number(attemptText);
      if (attempt > run.run_attempt) continue;
      if (!best || attempt > best.attempt) best = { id: artifact.id, attempt };
    }
    if (best) {
      return {
        artifact: String(best.id),
        runId: String(run.id),
        runNumber: String(run.run_number),
        version: latest.version,
      };
    }
  }
  throw new Error("Verified release artifact is missing or expired. Re-run CI on main first.");
}

function ghApi(path, { paginate = false } = {}) {
  const args = ["api", ...(paginate ? ["--paginate", "--slurp"] : []), path];
  let output;
  try {
    output = execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error("Cannot read GitHub release metadata.");
  }
  const parsed = JSON.parse(output);
  return paginate ? parsed.flat() : parsed;
}

export function formatReleaseTagSummary(verified, sha = "") {
  const shortSha = validSha(sha) ? `\`${sha.slice(0, 7)}\`` : "—";
  return [
    `## 🏷️ 本番リリース照合　\`${verified.version}\``,
    "",
    "| 項目 | 内容 |",
    "| --- | --- |",
    `| バージョン | \`${verified.version}\` |`,
    `| 対象コミット | ${shortSha}（\`main\` / \`releasable\` 確認済み） |`,
    `| 参照ビルド | \`#${verified.runNumber}\`（検証済み成果物を復元） |`,
    "",
  ].join("\n");
}

if (import.meta.main) {
  const checkLatestOnly = process.argv.includes("--check-latest");
  try {
    if (checkLatestOnly) {
      const result = checkLatestReleaseTag(process.env, ghApi);
      appendFileSync(process.env.GITHUB_OUTPUT, `current=${result.current}\n`);
      if (!result.current) {
        console.log(
          `::notice title=Deployment superseded::Release tag ${result.version} is older than ${result.latest}. Pulumi skipped.`,
        );
        if (process.env.GITHUB_STEP_SUMMARY) {
          appendFileSync(
            process.env.GITHUB_STEP_SUMMARY,
            `### Deployment superseded\n\nRelease tag \`${result.version}\` is older than \`${result.latest}\`. Pulumi was not run.\n`,
          );
        }
      }
    } else {
      const verified = verifyReleaseTag(process.env, ghApi);
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `artifact=${verified.artifact}\nrun_id=${verified.runId}\nrun_number=${verified.runNumber}\nversion=${verified.version}\n`,
      );
      if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          formatReleaseTagSummary(verified, process.env.GITHUB_SHA ?? ""),
        );
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Release tag verification failed.";
    console.error(`::error title=Release tag::${message}`);
    process.exit(1);
  }
}
