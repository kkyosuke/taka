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
  for (const name of ["dev", "prd"]) {
    const path = "/environments/" + name;
    if (!read(path).deployment_branch_policy?.custom_branch_policies) {
      missing.push(name);
      continue;
    }
    const policies = read(path + "/deployment-branch-policies");
    if (!policies.branch_policies.some(p => p.type === "branch" && p.name === "main") ||
        (name === "prd" && policies.total_count !== 1)) missing.push(name);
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
