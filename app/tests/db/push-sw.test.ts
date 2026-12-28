import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("通知は固定文面に限定。タップ時はTodoを再利用し、別画面の下書きを壊さない", async () => {
  const callbacks = new Map<string, (event: object) => void>();
  const actions: string[] = [];
  const origin = "https://taka.example.org";
  const tab = (path: string) => ({
    url: origin + path,
    async focus() {
      actions.push("focus " + path);
    },
  });
  const windows = [tab("/app#create"), tab("/#todo"), tab("/app#todo")];
  const self = {
    location: { origin },
    addEventListener: callbacks.set.bind(callbacks),
    async skipWaiting() {
      actions.push("activate");
    },
    registration: {
      async showNotification(title: string, options: NotificationOptions) {
        assert.equal(title, "TAKA");
        assert.match(options.body!, /Todo/);
        assert.equal(options.icon, "/brand/icon-192.png");
        assert.doesNotMatch(JSON.stringify(options), /private/);
        actions.push("show");
      },
    },
    clients: {
      async matchAll() {
        return windows;
      },
      async openWindow(path: string) {
        actions.push("open " + path);
      },
    },
  };
  runInNewContext(readFileSync("public/push-sw.js", "utf8"), { self, URL });
  async function emit(type: string, data: object = { url: "https://private.example" }) {
    let done: Promise<unknown> | undefined;
    callbacks.get(type)!({
      data: { text: () => "private" },
      notification: {
        data,
        close() {
          actions.push("close");
        },
      },
      waitUntil(promise: Promise<unknown>) {
        done = promise;
      },
    });
    assert.ok(done);
    await done;
  }
  await emit("install");
  assert.equal(actions.pop(), "activate");
  await emit("push");
  await emit("notificationclick");
  windows.pop();
  await emit("notificationclick");
  assert.deepEqual(actions, ["show", "close", "focus /app#todo", "close", "open /app?launch=home#todo"]);
  windows.push(tab("/app#news"), tab("/#news"));
  await emit("notificationclick", { topic: "announcement", url: "https://private.example" });
  assert.equal(actions.at(-1), "focus /#news");
});

test("端末で照合した通知の種類ごとに固定文面でタスクまたは公開のお知らせを開き、不正な値や通信障害はTodoへ戻す", async () => {
  const callbacks = new Map<string, (event: object) => void>();
  const endpoint = "https://fcm.googleapis.com/fcm/send/private";
  const opened: string[] = [];
  let options: NotificationOptions = {};
  const self = {
    location: { origin: "https://taka.example.org" },
    addEventListener: callbacks.set.bind(callbacks),
    registration: {
      pushManager: { getSubscription: async () => ({ endpoint }) },
      async showNotification(title: string, notice: NotificationOptions) {
        assert.equal(title, "TAKA");
        assert.doesNotMatch(JSON.stringify(notice), /private/);
        options = notice;
      },
    },
    clients: {
      matchAll: async () => [],
      openWindow: async (path: string) => opened.push(path),
    },
  };
  let notice: { taskId?: string | null; topic?: string; eventTaskId?: string | null } | null =
    { taskId: "task-1" };
  const requests: RequestInit[] = [];
  async function fetch(url: string, init: RequestInit) {
    assert.equal(url, "/api/tasks/push/notice");
    requests.push(init);
    if (!notice) throw Error("offline");
    return Response.json({ ...notice, body: "private", url: "https://private.example" });
  }
  runInNewContext(readFileSync("public/push-sw.js", "utf8"), { self, URL, fetch, AbortSignal });
  function emit(type: string, data?: unknown) {
    return new Promise<void>((resolve) => callbacks.get(type)!({
      data: { taskId: "private" },
      notification: { data, close() {} },
      waitUntil: resolve,
    }));
  }
  await emit("push");
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].credentials, "same-origin");
  assert.equal(requests[0].redirect, "error");
  assert.equal(requests[0].body, JSON.stringify({ endpoint }));
  assert.equal(options.tag, "taka-schedule-task-1");
  assert.match(options.body!, /1時間/);
  assert.match(options.body!, /引き受けられていません/);
  assert.deepEqual({ ...options.data }, { taskId: "task-1" });
  notice = { taskId: "task-own", assignedToOwner: true } as typeof notice;
  await emit("push");
  assert.equal(options.tag, "taka-schedule-task-own");
  assert.equal(options.body, "予定時刻から1時間以上、自分担当の定期タスクが未完了です。");
  assert.deepEqual({ ...options.data }, { taskId: "task-own" });
  notice = { taskId: "task-1" };
  await emit("push");
  await emit("notificationclick", options.data);
  for (const [topic, body, tag] of [
    ["completion", "タスクが完了しました。", "taka-completion-task-1"],
    ["schedule_start", "定期タスクが始まりました。", "taka-start-task-1"],
    ["mention", "共有プロジェクトのチームメモでメンションされました。", "taka-mention-task-1"],
  ]) {
    notice = { topic, eventTaskId: "task-1" };
    await emit("push");
    assert.equal(options.body, body);
    assert.equal(options.tag, tag);
    assert.deepEqual({ ...options.data }, { taskId: "task-1" });
    await emit("notificationclick", options.data);
  }
  assert.deepEqual(opened, Array(4).fill("/app?launch=home#tasks/task-1"));
  notice = { topic: "announcement", eventTaskId: null };
  await emit("push");
  assert.equal(options.body, "運営からのお知らせが届いています。");
  assert.equal(options.tag, "taka-announcement");
  assert.deepEqual({ ...options.data }, { topic: "announcement" });
  await emit("notificationclick", options.data);
  assert.equal(opened.at(-1), "/#news");

  // An event ID is never an overdue reminder, even if its topic is missing.
  for (const invalid of [
    { eventTaskId: "task-1" },
    { topic: "unknown", eventTaskId: "task-1" },
    { topic: "completion", taskId: "task-1" },
    { topic: "schedule_start", eventTaskId: "https://private.example" },
  ]) {
    notice = invalid;
    await emit("push");
    assert.equal(options.tag, "taka-question");
    assert.equal(options.data, undefined);
  }
  notice = { taskId: "https://private.example.org" };
  await emit("push");
  assert.equal(options.tag, "taka-question");
  await emit("notificationclick", notice);
  notice = null;
  await emit("push");
  assert.match(options.body!, /Todoと定期タスク/);
  await emit("notificationclick", options.data);
  assert.deepEqual(opened.slice(5), ["/app?launch=home#todo", "/app?launch=home#todo"]);
});

test("Push 受信時の badgeCount でホーム画面アイコンの件数バッジを更新・解除し、欠落や例外で通知を妨げない", async () => {
  const callbacks = new Map<string, (event: object) => void>();
  const badgeOps: string[] = [];
  const shown: string[] = [];
  let failBadge = false;
  const self = {
    location: { origin: "https://taka.example.org" },
    addEventListener: callbacks.set.bind(callbacks),
    navigator: {
      async setAppBadge(n: number) {
        if (failBadge) throw Error("denied");
        badgeOps.push("set:" + n);
      },
      async clearAppBadge() {
        if (failBadge) throw Error("denied");
        badgeOps.push("clear");
      },
    },
    registration: {
      pushManager: {
        getSubscription: async () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/ok" }),
      },
      async showNotification(_title: string, notice: NotificationOptions) {
        shown.push(notice.tag ?? "");
      },
    },
    clients: { matchAll: async () => [], openWindow: async () => {} },
  };
  let payload: Record<string, unknown> | null = { taskId: null, badgeCount: 3 };
  async function fetch() {
    if (!payload) throw Error("offline");
    return Response.json(payload);
  }
  runInNewContext(readFileSync("public/push-sw.js", "utf8"), { self, URL, fetch, AbortSignal });
  const push = () =>
    new Promise<void>((resolve) =>
      callbacks.get("push")!({ waitUntil: resolve }),
    );

  await push();
  assert.deepEqual(badgeOps, ["set:3"]);
  assert.deepEqual(shown, ["taka-question"]);

  payload = { topic: "completion", eventTaskId: "task-1", badgeCount: 0 };
  await push();
  assert.deepEqual(badgeOps, ["set:3", "clear"]);
  assert.equal(shown.at(-1), "taka-completion-task-1");

  // Missing, negative, fractional, or non-numeric badgeCount must not mutate badge.
  for (const invalid of [{ taskId: null }, { taskId: null, badgeCount: -1 }, { taskId: null, badgeCount: 1.5 }, { taskId: null, badgeCount: "2" }]) {
    payload = invalid;
    await push();
  }
  payload = null;
  await push();
  assert.deepEqual(badgeOps, ["set:3", "clear"]);

  // Failing Badging API must never block showNotification.
  failBadge = true;
  payload = { taskId: null, badgeCount: 2 };
  await push();
  assert.equal(shown.length, 8);
});
