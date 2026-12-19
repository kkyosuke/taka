// A workflow run number increases for this workflow; a retry keeps its number.
// Never infer ordering from git hashes, local build timestamps, or Next's build ID.
export function deploymentRelease(env) {
  if (env.GITHUB_ACTIONS !== "true") return null;
  const sequence = Number(env.GITHUB_RUN_NUMBER);
  const commit = env.GITHUB_SHA;
  if (!/^[1-9]\d*$/.test(env.GITHUB_RUN_NUMBER ?? "") ||
      !Number.isSafeInteger(sequence) ||
      !/^[a-f0-9]{40}$/.test(commit ?? "")) return null;
  return { sequence, revision: commit.slice(0, 16) };
}
