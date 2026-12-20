import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { snapshotEligibility } from "../../src/shared/dependency-eligibility.ts";

const script = readFileSync("../docs/mockups/dependencygraph.js", "utf8");
const { dependencyGraph, dependencyFlows, dependencyImpact, dependencyStatus } =
  runInNewContext(script + "\n({dependencyGraph, dependencyFlows, dependencyImpact, dependencyStatus})",
    { awaitsAgentResume: () => false });
const task = (id: string, deps: string[] = [], k = 0, blocked = deps, readiness = "available") =>
  ({ id, k, readiness, raw: { title: id, dependencyIds: deps, blockedBy: blocked } });

test("共有する先行で合流するフローをまとめ、孤立したタスクを含めず先行待ちで絞る", () => {
  const rows = [task("a"), task("b"), task("c", ["a", "a"]), task("d", ["a", "b"]),
    task("e", ["c", "d"]), task("x", [], 3), task("y", ["x"], 0, []), task("z")];
  const graph = dependencyGraph(rows, true);
  const flows = dependencyFlows(graph, false);
  assert.equal(flows.length, 2);
  assert.equal(flows[0].id, "e");
  assert.equal(flows[0].members.size, 5);
  assert.equal(flows[0].pending, 3);
  assert.equal(graph.layers.get("e"), 3);
  assert.equal(graph.next.get("a").length, 2);
  assert.equal(dependencyFlows(graph, true).length, 1);
  assert.equal(dependencyFlows(dependencyGraph([rows[0]], true), false).length, 0);
});

test("完了後の試算は直接の未着手だけを対象とし、ほかの先行・時刻・担当の制約を残す", () => {
  const rows = [task("a", [], 2), task("b"), task("c", ["a"]), task("d", ["a", "b"]),
    task("time", ["a"], 0, ["a"], "scheduled"), task("done", ["a"], 3),
    task("cancel", ["a"], 4), task("other", ["a", "b"], 0, ["b"]), task("later", ["c"])];
  const graph = dependencyGraph(rows, true);
  const impact = dependencyImpact(graph, "a");
  assert.equal(impact.affected.length, 3);
  assert.equal(impact.released.length, 2);
  const releasedByB = (preview?: string) => Array.from(
    dependencyImpact(graph, "b", preview).released, (t: { id: string }) => t.id,
  );
  assert.deepEqual(releasedByB(), ["other"]);
  assert.deepEqual(releasedByB("a"), ["d", "other"]);
  assert.equal(dependencyImpact(graph, "a", "a").released.length, 2);
  const label = (id: string, preview?: string) => dependencyStatus(graph.tasks.get(id), preview)[0];
  assert.equal(label("a", "a"), "完了（仮）");
  assert.equal(label("c", "a"), "着手可能");
  assert.equal(label("time", "a"), "開始時刻待ち");
  for (const id of ["d", "other", "later"]) assert.equal(label(id, "a"), "先行待ち 1件");
  assert.equal(label("c"), "先行待ち 1件");
  assert.equal(label("d"), "先行待ち 2件");
  assert.equal(label("cancel", "a"), "中止");
  assert.equal(rows[2].raw.blockedBy.length, 1);
});

test("非表示の先行を推測せず、古い循環データを検出して処理を終える", () => {
  const graph = dependencyGraph([task("visible", ["hidden"]), task("a", ["b"]), task("b", ["a"])], true);
  const flows = dependencyFlows(graph, true);
  assert.equal(flows.length, 2);
  assert.equal(flows[0].cyclic, true);
  assert.equal(flows[1].members.has("hidden"), true);
  assert.equal(flows[1].nodes.length, 1);
  assert.equal(dependencyStatus(graph.tasks.get("hidden"))[0], "状態不明");
});

test("ボードと同じ条件でJSONの日時と無効な担当、受付を判定する", () => {
  const now = new Date("2030-04-01T10:00:00Z");
  const check = (assignedAgentId: string | null, intake: boolean, scheduledAt = now.toISOString()) => {
    const readiness = snapshotEligibility({ assignedAgentId, intake, scheduledAt }, new Map([["active", 1]]), now);
    return dependencyStatus(dependencyGraph([task("a", ["b"], 0, ["b"], readiness)], true).tasks.get("a"), "b")[0];
  };
  assert.equal(check("active", true), "着手可能");
  assert.equal(check("disabled", true), "担当待ち");
  assert.equal(check(null, true), "振り分け待ち");
  assert.equal(check(null, false, "2030-04-01T10:00:01Z"), "開始時刻待ち");
});
