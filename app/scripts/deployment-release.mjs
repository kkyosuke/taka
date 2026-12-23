export const semverTagPattern = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function parseSemverTag(value) {
  return typeof value === "string" && semverTagPattern.test(value) ? value : null;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemverTags(a, b) {
  const left = parseSemverTag(a);
  const right = parseSemverTag(b);
  if (!left || !right) throw new Error("Invalid SemVer tag");
  const la = left.slice(1).split(".").map(BigInt);
  const lb = right.slice(1).split(".").map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (la[i] !== lb[i]) return la[i] < lb[i] ? -1 : 1;
  }
  return 0;
}

// A workflow run number increases for this workflow; a retry keeps its number.
// Never infer ordering from git hashes, local build timestamps, or Next's build ID.
/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ sequence: number; revision: string } | null}
 */
export function deploymentRelease(env) {
  if (env.GITHUB_ACTIONS !== "true") return null;
  const rawNumber =
    env.TAKA_RELEASE_RUN_NUMBER !== undefined && env.TAKA_RELEASE_RUN_NUMBER !== ""
      ? env.TAKA_RELEASE_RUN_NUMBER
      : env.GITHUB_RUN_NUMBER;
  const sequence = Number(rawNumber);
  const commit = env.GITHUB_SHA;
  if (!/^[1-9]\d*$/.test(rawNumber ?? "") ||
      !Number.isSafeInteger(sequence) ||
      !/^[a-f0-9]{40}$/.test(commit ?? "")) return null;
  return { sequence, revision: commit.slice(0, 16) };
}
