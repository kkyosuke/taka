// Single source of truth for SemVer release tag parsing and comparison.
// Keep this module free of ORM/SDK/Node dependencies.

export const semverTagPattern = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export function parseSemverTag(value: unknown): string | null {
  return typeof value === "string" && semverTagPattern.test(value) ? value : null;
}

export function compareSemverTags(a: string, b: string): number {
  const left = parseSemverTag(a);
  const right = parseSemverTag(b);
  if (!left || !right) throw new Error("Invalid SemVer tag");
  const la = left.slice(1).split(".").map(BigInt);
  const lb = right.slice(1).split(".").map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (la[i]! !== lb[i]!) return la[i]! < lb[i]! ? -1 : 1;
  }
  return 0;
}
