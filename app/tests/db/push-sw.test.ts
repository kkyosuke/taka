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
  const windows = [tab("/#create"), tab("/?view=plugins#todo"), tab("/#todo")];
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
  assert.deepEqual(actions, ["show", "close", "focus /#todo", "close", "open /?launch=home#todo"]);
  windows.push(tab("/#news"), tab("/?view=plugins#news"));
  await emit("notificationclick", { topic: "announcement", url: "https://private.example" });
  assert.equal(actions.at(-1), "focus /?view=plugins#news");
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
  ]) {
    notice = { topic, eventTaskId: "task-1" };
    await emit("push");
    assert.equal(options.body, body);
    assert.equal(options.tag, tag);
    assert.deepEqual({ ...options.data }, { taskId: "task-1" });
    await emit("notificationclick", options.data);
  }
  assert.deepEqual(opened, Array(3).fill("/?launch=home#tasks/task-1"));
  notice = { topic: "announcement", eventTaskId: null };
  await emit("push");
  assert.equal(options.body, "運営からのお知らせが届いています。");
  assert.equal(options.tag, "taka-announcement");
  assert.deepEqual({ ...options.data }, { topic: "announcement" });
  await emit("notificationclick", options.data);
  assert.equal(opened.at(-1), "/?view=plugins#news");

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
  assert.deepEqual(opened.slice(4), ["/?launch=home#todo", "/?launch=home#todo"]);
});
