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
