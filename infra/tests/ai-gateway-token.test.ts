import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCOUNT_TOKEN_SCOPE,
  AI_GATEWAY_RUN_PERMISSION_NAME,
  aiGatewayRunPolicies,
  aiGatewayRunTokenName,
  findAiGatewayRunPermissionGroupId,
} from "../ai-gateway-token.ts";

const accountId = "a".repeat(32);
const runGroupId = "b".repeat(32);
const readGroupId = "c".repeat(32);
const writeGroupId = "d".repeat(32);

const runGroup = {
  id: runGroupId,
  name: AI_GATEWAY_RUN_PERMISSION_NAME,
  scopes: [ACCOUNT_TOKEN_SCOPE],
  isSelectable: true,
};

test("アカウントスコープの AI Gateway Run 権限グループを完全一致で1件だけ解決する", async () => {
  const captured: unknown[] = [];
  const id = await findAiGatewayRunPermissionGroupId(accountId, async (args) => {
    captured.push(args);
    return {
      results: [
        {
          id: readGroupId,
          name: "AI Gateway Read",
          scopes: [ACCOUNT_TOKEN_SCOPE],
          isSelectable: true,
        },
        {
          id: writeGroupId,
          name: "AI Gateway Write",
          scopes: [ACCOUNT_TOKEN_SCOPE],
          isSelectable: true,
        },
        {
          id: "1".repeat(32),
          name: AI_GATEWAY_RUN_PERMISSION_NAME,
          scopes: ["com.cloudflare.api.user"],
          isSelectable: true,
        },
        runGroup,
      ],
    };
  });
  assert.equal(id, runGroupId);
  assert.deepEqual(captured, [{ accountId, maxItems: 1000 }]);
});

test("権限不足・該当なし・重複・選択不可・不正ID・不正アカウントIDを拒否する", async () => {
  await assert.rejects(
    findAiGatewayRunPermissionGroupId("not-hex", async () => ({ results: [runGroup] })),
    /accountId/,
  );
  const lookup = (results: (typeof runGroup)[]) =>
    findAiGatewayRunPermissionGroupId(accountId, async () => ({ results }));
  await assert.rejects(lookup([]), /Account API Tokens/);
  await assert.rejects(
    lookup([
      {
        id: readGroupId,
        name: "AI Gateway Read",
        scopes: [ACCOUNT_TOKEN_SCOPE],
        isSelectable: true,
      },
    ]),
    /AI Gateway Run/,
  );
  await assert.rejects(
    lookup([{ ...runGroup, scopes: ["com.cloudflare.api.account.zone"] }]),
    /AI Gateway Run/,
  );
  await assert.rejects(lookup([runGroup, { ...runGroup, id: "b".repeat(32) }]), /Expected one/);
  await assert.rejects(
    lookup([{ ...runGroup, isSelectable: false }]),
    /not selectable/,
  );
  await assert.rejects(
    lookup([{ ...runGroup, id: "short-id" }]),
    /invalid ID/,
  );
  await assert.rejects(
    findAiGatewayRunPermissionGroupId(accountId, async () => {
      throw Error("403 Forbidden");
    }),
    /403/,
  );
});

test("環境別のトークン名と最小権限（AI Gateway Run のみ・対象アカウント限定）のポリシーを生成する", () => {
  assert.equal(aiGatewayRunTokenName("dev"), "taka-ai-gateway-run-dev");
  assert.equal(aiGatewayRunTokenName("prd"), "taka-ai-gateway-run-prd");

  const policies = aiGatewayRunPolicies(accountId, runGroupId);
  assert.deepEqual(policies, [
    {
      effect: "allow",
      permissionGroups: [{ id: runGroupId }],
      resources: JSON.stringify({ [`com.cloudflare.api.account.${accountId}`]: "*" }),
    },
  ]);

  assert.throws(() => aiGatewayRunPolicies("short", runGroupId), /accountId/);
  assert.throws(() => aiGatewayRunPolicies(accountId, "bad-id"), /permission group ID/);
});
