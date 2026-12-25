import { DatabaseSync } from "node:sqlite";
import { test, expect } from "@playwright/test";

test("認証付き定期生成 API は失敗を分離し、ページを継続・再送できる", { tag: "@api" }, async ({ request }) => {
  const date = "2020-01-02";
  const start = Date.parse(date + "T00:00:00+09:00");
  const endpoint = "/api/internal/schedules";
  const headers = { authorization: "Bearer " + process.env.TAKA_TEST_CRON_SECRET };
  const sqlite = new DatabaseSync(process.env.TAKA_TEST_DIR + "/auth.sqlite", {
    timeout: 15000,
  });
  const ids = Array.from({ length: 17 }, (_, n) => "sweep-fixture-" + String(n).padStart(2, "0"));
  const generate = async (cursor?: string) => request.post(endpoint, { headers, data: { date, cursor } });
  try {
    for (const id of ["sweep-fixture-failed", "sweep-fixture-healthy"]) {
      sqlite.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,0,0,0)").run(id, id, id + "@example.test");
      sqlite.prepare("INSERT INTO board(id,owner_id,created_at) VALUES (?,?,0)").run(id, id);
      sqlite.prepare("INSERT INTO board_plan(board_id,plan_id,tier,updated_at) VALUES (?,'pro','premium',0)").run(id);
      sqlite.prepare("INSERT INTO agent(id,board_id,name,created_at) VALUES (?,?,?,0)").run(id, id, id);
    }
    for (const [index, id] of ids.entries()) {
      const owner = index === 0 ? "sweep-fixture-failed" : "sweep-fixture-healthy";
      sqlite.prepare("INSERT INTO schedule(id,board_id,created_by,created_at) VALUES (?,?,?,?)").run(id, owner, owner, start);
      const add = sqlite.prepare(`INSERT INTO schedule_revision
        (schedule_id,effective_at,board_id,changed_by,enabled,title,description,time_zone,frequency,minute,hour,iso_weekday)
        VALUES (?,?,?,?,?,?,'synthetic description','Asia/Tokyo','daily',0,0,NULL)`);
      add.run(id, start, owner, owner, 1, id);
      // Keep fixture schedules out of other dates in this test suite.
      add.run(id, start + 86400000, owner, owner, 0, id);
    }
    sqlite.exec(`CREATE TRIGGER simulate_sweep_entrypoint_failure BEFORE INSERT ON task
      WHEN NEW.schedule_id='sweep-fixture-00'
      BEGIN SELECT RAISE(ABORT, 'private simulated database incident'); END`);

    expect((await request.post(endpoint, { data: { date } })).status()).toBe(401);
    expect((await generate("/")).status()).toBe(400);
    const first = await generate();
    expect(first.status()).toBe(503);
    expect(first.headers()["cache-control"]).toBe("no-store");
    expect(await first.json()).toEqual({ date, written: 15, failed: 1, nextCursor: ids[15] });
    const second = await generate(ids[15]);
    expect(second.status()).toBe(200);
    expect(await second.json()).toEqual({ date, written: 1 });
    expect(await (await generate(ids[15])).json()).toEqual({ date, written: 0 });

    sqlite.exec("DROP TRIGGER simulate_sweep_entrypoint_failure");
    expect(await (await generate()).json()).toEqual({ date, written: 1, failed: 0, nextCursor: ids[15] });
    expect(await (await generate(ids[15])).json()).toEqual({ date, written: 0 });
    expect(sqlite.prepare("SELECT schedule_id FROM task WHERE schedule_id GLOB 'sweep-fixture-*' ORDER BY schedule_id").all()
      .map((row) => row.schedule_id)).toEqual(ids);
  } finally {
    sqlite.exec("DROP TRIGGER IF EXISTS simulate_sweep_entrypoint_failure");
    sqlite.close();
  }
});
