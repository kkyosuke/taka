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
  async function emit(type: string) {
    let done: Promise<unknown> | undefined;
    callbacks.get(type)!({
      data: { text: () => "private" },
      notification: {
        data: { url: "https://private.example" },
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
  await emit("push");
  await emit("notificationclick");
  windows.pop();
  await emit("notificationclick");
  assert.deepEqual(actions, ["show", "close", "focus /#todo", "close", "open /?launch=home#todo"]);
});

test("未着手は本人の端末で照合したタスクだけを開き、通信障害や外部URLはTodoへ戻す", async () => {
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
  let taskId = "task-1";
  const requests: RequestInit[] = [];
  async function fetch(url: string, init: RequestInit) {
    assert.equal(url, "/api/tasks/push/notice");
    requests.push(init);
    if (!taskId) throw Error("offline");
    return Response.json({ taskId });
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
  await emit("notificationclick", options.data);
  taskId = "https://private.example.org";
  await emit("push");
  assert.equal(options.tag, "taka-question");
  await emit("notificationclick", { taskId });
  taskId = "";
  await emit("push");
  assert.match(options.body!, /Todoと定期タスク/);
  await emit("notificationclick", options.data);
  assert.deepEqual(opened, ["/?launch=home#tasks/task-1", "/?launch=home#todo", "/?launch=home#todo"]);
});
