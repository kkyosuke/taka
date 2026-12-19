// Run locally with an administrator's existing gh login. No credentials in CI.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repo = "repos/kkyosuke/taka";
const policy = {
  name: "TAKA main",
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "pull_request", parameters: {
      required_approving_review_count: 0, require_code_owner_review: false,
      require_last_push_approval: false, dismiss_stale_reviews_on_push: false,
      required_review_thread_resolution: true,
    } },
    { type: "required_status_checks", parameters: {
      strict_required_status_checks_policy: true,
      required_status_checks: [{ context: "verify", integration_id: 15368 }],
    } },
  ],
};

export function protect(api, apply) {
  const read = (path) => api("GET", repo + path);
  const missing = [];
  const check = (name, valid, install) => {
    if (valid()) return;
    if (apply) {
      install();
      if (valid()) return;
    }
    missing.push(name);
  };
  check("main", () => {
    const rules = read("/rules/branches/main");
    return policy.rules.every(({ type }) => rules.some((rule) =>
      rule.type === type && (type !== "required_status_checks" ||
        rule.parameters.required_status_checks.some((c) => c.context === "verify" && c.integration_id === 15368))));
  }, () => {
    if (read("/rulesets").some((r) => r.name === policy.name)) throw Error("Review existing TAKA main ruleset");
    api("POST", repo + "/rulesets", policy);
  });
  for (const env of ["prd", "dev"]) {
    const path = "/environments/" + env;
    const policies = path + "/deployment-branch-policies";
    const valid = () => {
      if (!read(path).deployment_branch_policy?.custom_branch_policies) return false;
      const result = read(policies);
      return result.total_count === 1 && result.branch_policies[0]?.name === "main"
        && result.branch_policies[0].type === "branch";
    };
    check(env, valid, () => {
      const current = read(path);
      // Do not replace reviewer rules or remove an existing allowlist.
      if (!current.deployment_branch_policy && !current.protection_rules.length) {
        api("PUT", repo + path, {
          deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
        });
      }
      if (!read(path).deployment_branch_policy?.custom_branch_policies || read(policies).total_count !== 0)
        throw Error("Review existing deployment restrictions on " + env);
      api("POST", repo + policies, { type: "branch", name: "main" });
    });
  }
  const security = {
    secret_scanning: { status: "enabled" },
    secret_scanning_push_protection: { status: "enabled" },
  };
  check("secret protection", () => {
    const settings = read("").security_and_analysis;
    return Object.keys(security).every((key) => settings?.[key]?.status === "enabled");
  }, () => api("PATCH", repo, { security_and_analysis: security }));
  return missing;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv[2] === "--apply";
  if (process.env.GITHUB_ACTIONS || (process.argv[2] && !apply)) throw Error("Run locally, check first, then use --apply");
  const missing = protect((method, path, body) => {
    const output = execFileSync("gh", ["api", path, "-X", method, ...(body ? ["--input", "-"] : [])], {
      input: body ? JSON.stringify(body) : undefined, encoding: "utf8",
    });
    return output ? JSON.parse(output) : null;
  }, apply);
  if (missing.length) {
    console.error("Missing or insufficient visibility:", missing.join(", "));
    process.exitCode = 1;
  } else console.log("TAKA protections verified");
}
