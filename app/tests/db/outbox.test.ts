import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadOutbox() {
  const window: Record<string, unknown> = {
    addEventListener: () => {},
  };
  runInNewContext(readFileSync("public/live/outbox.js", "utf8"), {
    window,
  });
  return window.takaOutbox as {
    MAX_ITEMS: number;
    isNetworkFailure: (err: unknown, online?: boolean) => boolean;
    sanitizeOutboxItem: (item: unknown) => Record<string, unknown> | null;
    createOutboxStore: (
      storage: {
        getItem: (k: string) => string | null;
        setItem: (k: string, v: string) => void;
        removeItem: (k: string) => void;
      },
      boardId: string,
    ) => {
      read: () => Array<Record<string, unknown>>;
      enqueue: (item: unknown) => { ok: boolean; reason?: string; count?: number };
      remove: (id: string) => number;
      clear: () => void;
      flush: (
        sender: (item: Record<string, unknown>) => Promise<void>,
      ) => Promise<{ sent: number; remaining: number; failed: number }>;
    };
  };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

test("Outbox はオフライン・ネットワーク異常を判別し、不正項目や上限超過を拒否する", () => {
  const { MAX_ITEMS, isNetworkFailure, sanitizeOutboxItem, createOutboxStore } = loadOutbox();

  assert.equal(isNetworkFailure(null, false), true);
  assert.equal(isNetworkFailure(new TypeError("Failed to fetch"), true), true);
  assert.equal(isNetworkFailure({ status: 409, message: "conflict" }, true), false);
  assert.equal(isNetworkFailure({ status: 500, message: "Failed to fetch upstream" }, true), false);
  assert.equal(isNetworkFailure(null, true), false);

  assert.equal(sanitizeOutboxItem(null), null);
  assert.equal(sanitizeOutboxItem({ kind: "unknown", path: "x", method: "POST", payload: {} }), null);
  assert.equal(
    sanitizeOutboxItem({ kind: "reply", path: "https://evil.test/x", method: "POST", payload: {} }),
    null,
  );
  assert.equal(
    sanitizeOutboxItem({ kind: "reply", path: "t1/replies", method: "DELETE", payload: {} }),
    null,
  );
  assert.ok(
    sanitizeOutboxItem({ kind: "reply", path: "t1/replies", method: "POST", payload: { message: "ok" } }),
  );

  const store = createOutboxStore(memoryStorage(), "board-a");
  for (let i = 0; i < MAX_ITEMS; i++) {
    assert.equal(
      store.enqueue({ kind: "request", path: "requests", method: "POST", payload: { title: "t" + i } })
        .ok,
      true,
    );
  }
  const overflow = store.enqueue({
    kind: "request",
    path: "requests",
    method: "POST",
    payload: { title: "overflow" },
  });
  assert.deepEqual({ ...overflow }, { ok: false, reason: "full" });
});

test("Outbox flush は順次再送し、4xx競合は失敗保持・通信エラーは順序を保って残す", async () => {
  const { createOutboxStore } = loadOutbox();
  const store = createOutboxStore(memoryStorage(), "board-b");
  store.enqueue({
    id: "1",
    kind: "reply",
    label: "返信1",
    path: "t1/replies",
    method: "POST",
    payload: { message: "a" },
  });
  store.enqueue({
    id: "2",
    kind: "reply",
    label: "返信2",
    path: "t2/replies",
    method: "POST",
    payload: { message: "b" },
  });
  store.enqueue({
    id: "3",
    kind: "request",
    label: "依頼3",
    path: "requests",
    method: "POST",
    payload: { title: "c" },
  });

  const calls: string[] = [];
  const res = await store.flush(async (item) => {
    calls.push(String(item.id));
    if (item.id === "2") {
      const err = new Error("競合しました") as Error & { status?: number };
      err.status = 409;
      throw err;
    }
  });
  assert.deepEqual(calls, ["1", "2", "3"]);
  assert.deepEqual({ ...res }, { sent: 2, remaining: 1, failed: 1 });
  const left = store.read();
  assert.equal(left.length, 1);
  assert.equal(left[0].id, "2");
  assert.equal(left[0].status, "failed");

  // Network drop keeps remaining items in order
  store.clear();
  store.enqueue({ id: "a", kind: "request", path: "requests", method: "POST", payload: { title: "A" } });
  store.enqueue({ id: "b", kind: "request", path: "requests", method: "POST", payload: { title: "B" } });
  const netRes = await store.flush(async () => {
    throw new TypeError("Failed to fetch");
  });
  assert.deepEqual({ ...netRes }, { sent: 0, remaining: 2, failed: 0 });
  assert.deepEqual(
    Array.from(store.read(), (x) => x.id),
    ["a", "b"],
  );
});
