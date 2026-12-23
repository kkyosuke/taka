import { test, expect } from "@playwright/test";
import { setup, capture } from "./workflow";
test("接続と担当の巡回を区別する", async ({page}) => {
  const {agent} = await setup(page,"patrol");
  await page.goto("/app#agents");
  await page.reload();
  const row = page.locator(".s-line").filter({hasText:"Codex"});
  await expect(row).toContainText("担当巡回 未確認");
  const response = await page.request.post("/mcp",{
    headers:{Authorization:"Bearer "+agent.token,Accept:"application/json, text/event-stream"},
    data:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"list_tasks",arguments:{assigned_only:true}}}
  });
  expect(response.ok()).toBe(true);
  await page.reload();
  await expect(row.locator(".agent-times time")).toHaveCount(2);
  await expect(row).toContainText(/担当巡回\s*\d+:\d+/);
  await expect(row).not.toContainText("進行中 0");
  expect((await row.boundingBox())!.height).toBeLessThan(110);
  await capture(page,"patrol");
});
