// Read-only audit for a local administrator. Never write a ruleset or change environments.
import { execFileSync } from "node:child_process";

export function audit(read) {
  const missing = [];
  const rules = read("/rules/branches/main");
  for (const type of ["deletion", "non_fast_forward", "pull_request"])
    if (!rules.some(rule => rule.type === type)) missing.push("main/" + type);
  if (!rules.some(rule => rule.type === "required_status_checks" &&
      rule.parameters.required_status_checks.some(check =>
        check.context === "verify" && check.integration_id === 15368)))
    missing.push("main/verify");

  const tagRules = (read("/rulesets?targets=tag") ?? [])
    .filter(set => set.target === "tag" && set.enforcement === "active")
    .map(set => read("/rulesets/" + set.id))
    .filter(set => {
      const include = set?.conditions?.ref_name?.include ?? [];
      const exclude = set?.conditions?.ref_name?.exclude ?? [];
      const coversV = include.includes("~ALL") || include.includes("refs/tags/v*");
      const excludesV = exclude.some(pattern => pattern === "refs/tags/v*" || pattern === "~ALL");
      return coversV && !excludesV;
    })
    .flatMap(set => set.rules ?? []);
  for (const type of ["update", "deletion", "non_fast_forward"])
    if (!tagRules.some(rule => rule.type === type)) missing.push("tags/v*/" + type);
  if (!tagRules.some(rule => rule.type === "required_status_checks" &&
      rule.parameters?.do_not_enforce_on_create !== true &&
      rule.parameters?.required_status_checks?.some(check =>
        check.context === "releasable" && check.integration_id === 15368)))
    missing.push("tags/v*/releasable");

  for (const name of ["dev", "prd"]) {
    const path = "/environments/" + name;
    if (!read(path).deployment_branch_policy?.custom_branch_policies) {
      missing.push(name);
      continue;
    }
    const policies = read(path + "/deployment-branch-policies");
    if (name === "dev") {
      if (!policies.branch_policies.some(p => p.type === "branch" && p.name === "main"))
        missing.push(name);
    } else {
      const allowed = policies.branch_policies.every(
        p => (p.type === "tag" && p.name === "v*") || (p.type === "branch" && p.name === "main"),
      );
      if (!policies.branch_policies.some(p => p.type === "tag" && p.name === "v*") ||
          !allowed ||
          policies.total_count !== policies.branch_policies.length)
        missing.push(name);
    }
  }
  const settings = read("").security_and_analysis;
  for (const name of ["secret_scanning", "secret_scanning_push_protection"])
    if (settings?.[name]?.status !== "enabled") missing.push(name);
  return missing;
}

if (import.meta.main) {
  const missing = audit(path => JSON.parse(execFileSync("gh", ["api", "repos/kkyosuke/taka" + path])));
  if (missing.length) {
    console.error("Missing or insufficient visibility:", missing.join(", "));
    process.exitCode = 1;
  } else console.log("TAKA protections verified");
}
