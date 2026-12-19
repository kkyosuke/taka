import { hayateGroups } from "../../src/shared/hayate-groups.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("朝のレポートは日本時間の5時から正午未満。利用開始日や確認済みの日は除外", () => {
  const snapshot = {
    today: "2026-12-21",
    boardId: "example",
    tasks: [{ createdAt: "2026-12-20T14:59:59Z", status: "pending" }],
  };
  const panel = { hidden: true, dataset: {}, querySelector: () => ({}) };
  const now = new Date("2026-12-20T19:59:59Z");
  let dismissed = "";
  const show = runInNewContext(
    readFileSync("public/live/queue.js","utf8") + "\n" +
    readFileSync("public/live/hayate.js","utf8") + "\n" +
    readFileSync("public/live/morning.js","utf8") + "\nshowMorning",
    {
      hayateGroups,
      $: () => panel,
      Date: class extends Date { static now() { return now.getTime(); } },
      localStorage: { getItem: () => dismissed },
    },
  );
  const visible = () => {
    show(snapshot);
    return !panel.hidden;
  };
  assert.equal(visible(),false);
  now.setUTCSeconds(60);
  assert.equal(visible(),true);
  dismissed = snapshot.today;
  assert.equal(visible(),false);
  dismissed = "2026-12-20";
  now.setTime(Date.parse("2026-12-21T02:59:59Z"));
  assert.equal(visible(),true);
  snapshot.tasks[0].createdAt = "2026-12-20T15:00:00Z";
  assert.equal(visible(),false);
  snapshot.tasks[0].createdAt = "2026-12-20T14:59:59Z";
  now.setUTCSeconds(60);
  assert.equal(visible(),false);
});
