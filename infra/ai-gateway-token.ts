import type { GetAccountApiTokenPermissionGroupsListArgs } from "@pulumi/cloudflare";

export const AI_GATEWAY_RUN_PERMISSION_NAME = "AI Gateway Run";
export const ACCOUNT_TOKEN_SCOPE = "com.cloudflare.api.account";

export interface AccountTokenPermissionGroup {
  id: string;
  name: string;
  scopes: string[];
  isSelectable?: boolean;
}

const accountIdPattern = /^[a-f0-9]{32}$/;
const permissionGroupIdPattern = /^[a-f0-9]{32}$/;

// Resolve the account-scoped "AI Gateway Run" permission group ID strictly by
// exact name and scope so Pulumi never falls back to a broader permission.
export async function findAiGatewayRunPermissionGroupId(
  accountId: string,
  listPermissionGroups: (
    args: GetAccountApiTokenPermissionGroupsListArgs,
  ) => Promise<{ results: AccountTokenPermissionGroup[] }>,
): Promise<string> {
  if (!accountIdPattern.test(accountId)) {
    throw Error("Invalid Cloudflare accountId for AI Gateway Run token");
  }
  const { results } = await listPermissionGroups({
    accountId,
    maxItems: 1000,
  });
  const matches = results.filter(
    (group) =>
      group.name === AI_GATEWAY_RUN_PERMISSION_NAME &&
      Array.isArray(group.scopes) &&
      group.scopes.includes(ACCOUNT_TOKEN_SCOPE),
  );
  if (matches.length !== 1) {
    throw Error(
      "Expected one Cloudflare account permission group for " +
        AI_GATEWAY_RUN_PERMISSION_NAME +
        ". Check account Account API Tokens Read/Edit permission.",
    );
  }
  const [group] = matches;
  if (
    group.isSelectable === false ||
    !permissionGroupIdPattern.test(group.id)
  ) {
    throw Error(
      "Cloudflare permission group " +
        AI_GATEWAY_RUN_PERMISSION_NAME +
        " is not selectable or has an invalid ID.",
    );
  }
  return group.id;
}

export function aiGatewayRunTokenName(stage: "dev" | "prd"): string {
  return "taka-ai-gateway-run-" + stage;
}

export function aiGatewayRunPolicies(
  accountId: string,
  permissionGroupId: string,
) {
  if (!accountIdPattern.test(accountId)) {
    throw Error("Invalid Cloudflare accountId for AI Gateway Run token");
  }
  if (!permissionGroupIdPattern.test(permissionGroupId)) {
    throw Error("Invalid permission group ID for AI Gateway Run token");
  }
  return [
    {
      effect: "allow",
      permissionGroups: [{ id: permissionGroupId }],
      resources: JSON.stringify({
        [`${ACCOUNT_TOKEN_SCOPE}.${accountId}`]: "*",
      }),
    },
  ];
}
