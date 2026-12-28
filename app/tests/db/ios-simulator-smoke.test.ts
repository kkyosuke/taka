import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  assertSmokeSnapshot,
  buildSafariDriverCapabilities,
  parseAvailableSimulators,
  runSmokeAgainstDriver,
  selectIphoneSimulator,
  type SimulatorSmokeSnapshot,
} from "../../scripts/ios-simulator-smoke.ts";

function validSnapshot(overrides: Partial<SimulatorSmokeSnapshot> = {}): SimulatorSmokeSnapshot {
  return {
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    pageErrors: [],
    login: { emailFontSize: 16, overflow: false },
    board: {
      viewport: "width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover",
      appleCapable: "yes",
      hasZoomLock: true,
      htmlTouchAction: "pan-x pan-y",
      todoOverflow: false,
      tasksOverflow: false,
      schedulesOverflow: false,
      settingsOverflow: false,
      minInputFontSize: 16,
      installChipVisible: true,
      installGuideHasSafariStep: true,
      pushStatusLabel: "追加が必要",
      pushStatusText: "Safariの共有から「ホーム画面に追加」を選び、追加したTAKAを開いてください。",
      todoReplySubmitted: true,
      taskLatestKindAfterReply: "reply",
    },
    ...overrides,
  };
}

test("parseAvailableSimulators と selectIphoneSimulator は利用可能な最新 iOS ランタイムの iPhone を選ぶ", () => {
  const raw = JSON.stringify({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.watchOS-11-2": [
        { udid: "AAAA-0001", name: "Apple Watch Series 10", state: "Shutdown", isAvailable: true },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-17-5": [
        { udid: "11111111-1111-1111-1111-111111111111", name: "iPhone 15", state: "Booted", isAvailable: true },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-18-5": [
        { udid: "22222222-2222-2222-2222-222222222222", name: "iPad Pro 13-inch", state: "Booted", isAvailable: true },
        { udid: "33333333-3333-3333-3333-333333333333", name: "iPhone SE (3rd generation)", state: "Shutdown", isAvailable: true },
        { udid: "44444444-4444-4444-4444-444444444444", name: "iPhone 16", state: "Shutdown", isAvailable: true },
        { udid: "55555555-5555-5555-5555-555555555555", name: "iPhone 16 Pro Max", state: "Shutdown", isAvailable: false },
      ],
    },
  });

  const devices = parseAvailableSimulators(raw);
  assert.equal(devices.length, 3);
  assert.equal(devices.some((d) => d.name.includes("iPad")), false);
  assert.equal(devices.some((d) => d.name.includes("Pro Max")), false);

  // Latest iOS runtime (18.5) wins over older booted 17.5, and standard iPhone 16 wins over SE.
  const picked = selectIphoneSimulator(devices);
  assert.equal(picked.udid, "44444444-4444-4444-4444-444444444444");
  assert.equal(picked.name, "iPhone 16");
  assert.deepEqual(picked.iosVersion, [18, 5, 0]);

  // Explicit preferred device name is honored case-insensitively.
  assert.equal(
    selectIphoneSimulator(devices, "iphone 15").udid,
    "11111111-1111-1111-1111-111111111111",
  );
  // Booted simulator on the same newest runtime takes priority.
  const withBooted = [
    ...devices,
    {
      udid: "66666666-6666-6666-6666-666666666666",
      name: "iPhone 16 Plus",
      state: "Booted",
      runtime: "com.apple.CoreSimulator.SimRuntime.iOS-18-5",
      iosVersion: [18, 5, 0] as [number, number, number],
    },
  ];
  assert.equal(selectIphoneSimulator(withBooted).udid, "66666666-6666-6666-6666-666666666666");

  assert.throws(() => selectIphoneSimulator([]), /No available iPhone simulator/);
});

test("buildSafariDriverCapabilities は iOS Simulator 用 W3C capabilities を構築し不正 UDID を拒否する", () => {
  const caps = buildSafariDriverCapabilities({ udid: "44444444-4444-4444-4444-444444444444" });
  assert.deepEqual(caps, {
    capabilities: {
      alwaysMatch: {
        browserName: "Safari",
        platformName: "iOS",
        "safari:useSimulator": true,
        "safari:deviceUDID": "44444444-4444-4444-4444-444444444444",
      },
    },
  });
  assert.throws(() => buildSafariDriverCapabilities({ udid: "" }), /Invalid iOS Simulator UDID/);
  assert.throws(() => buildSafariDriverCapabilities({ udid: "bad udid!" }), /Invalid iOS Simulator UDID/);
});

test("assertSmokeSnapshot は正常系を通し、非 Safari UA・例外・16px 未満入力・横溢れ・PWA/Push/返信異常を拒否する", () => {
  assert.doesNotThrow(() => assertSmokeSnapshot(validSnapshot()));

  const invalidCases: Array<[string, SimulatorSmokeSnapshot, RegExp]> = [
    ["non-Safari Chrome UA", validSnapshot({ userAgent: "Mozilla/5.0 (iPhone) Chrome/140 Safari/537.36" }), /User-Agent/],
    ["uncaught page error", validSnapshot({ pageErrors: ["ReferenceError: boom"] }), /page errors/],
    ["login font < 16px", validSnapshot({ login: { emailFontSize: 14, overflow: false } }), /below 16px/],
    ["login overflow", validSnapshot({ login: { emailFontSize: 16, overflow: true } }), /Horizontal overflow/],
    [
      "missing viewport-fit=cover",
      validSnapshot({ board: { ...validSnapshot().board, viewport: "width=device-width,minimum-scale=1,maximum-scale=1,user-scalable=no" } }),
      /viewport-fit=cover/,
    ],
    [
      "apple-mobile-web-app-capable != yes",
      validSnapshot({ board: { ...validSnapshot().board, appleCapable: "" } }),
      /apple-mobile-web-app-capable/,
    ],
    [
      "zoom lock missing",
      validSnapshot({ board: { ...validSnapshot().board, hasZoomLock: false } }),
      /takaZoomLock/,
    ],
    [
      "unsafe touch-action manipulation",
      validSnapshot({ board: { ...validSnapshot().board, htmlTouchAction: "manipulation" } }),
      /touch-action/,
    ],
    [
      "unsafe touch-action pinch-zoom",
      validSnapshot({ board: { ...validSnapshot().board, htmlTouchAction: "pan-y pinch-zoom" } }),
      /touch-action/,
    ],
    [
      "schedules overflow",
      validSnapshot({ board: { ...validSnapshot().board, schedulesOverflow: true } }),
      /Horizontal overflow/,
    ],
    [
      "board input < 16px",
      validSnapshot({ board: { ...validSnapshot().board, minInputFontSize: 15 } }),
      /below 16px/,
    ],
    [
      "install chip missing",
      validSnapshot({ board: { ...validSnapshot().board, installChipVisible: false } }),
      /install chip/,
    ],
    [
      "install guide missing Safari step",
      validSnapshot({ board: { ...validSnapshot().board, installGuideHasSafariStep: false } }),
      /install guide/,
    ],
    [
      "push non-standalone label wrong",
      validSnapshot({ board: { ...validSnapshot().board, pushStatusLabel: "オフ" } }),
      /追加が必要/,
    ],
    [
      "todo reply not transitioned",
      validSnapshot({ board: { ...validSnapshot().board, taskLatestKindAfterReply: "question" } }),
      /Todo reply workflow failed/,
    ],
  ];

  for (const [label, snap, pattern] of invalidCases) {
    assert.throws(() => assertSmokeSnapshot(snap), pattern, label);
  }
});

test("runSmokeAgainstDriver は W3C WebDriver セッション作成・ナビゲーション・実行・終了を完走し異常時もセッションを解放する", async (t) => {
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  let asyncStep = 0;
  let failOnStep = -1;

  let sessionAttempts = 0;
  let failFirstSession = true;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method ?? "", url: req.url ?? "", body });
      res.setHeader("content-type", "application/json");

      if (req.method === "GET" && req.url === "/status") {
        res.end(JSON.stringify({ value: { ready: true } }));
        return;
      }
      if (req.method === "POST" && req.url === "/session") {
        sessionAttempts++;
        if (failFirstSession && sessionAttempts === 1) {
          res.statusCode = 500;
          res.end(
            JSON.stringify({
              value: {
                error: "session not created",
                message: "The session timed out while waiting for its RWIApplication to appear.",
              },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ value: { sessionId: "sim-session-1" } }));
        return;
      }
      if (req.method === "POST" && req.url === "/session/sim-session-1/timeouts") {
        res.end(JSON.stringify({ value: null }));
        return;
      }
      if (req.method === "POST" && req.url === "/session/sim-session-1/url") {
        res.end(JSON.stringify({ value: null }));
        return;
      }
      if (req.method === "POST" && req.url === "/session/sim-session-1/execute/async") {
        const current = asyncStep++;
        if (current === failOnStep) {
          res.statusCode = 500;
          res.end(JSON.stringify({ value: { error: "javascript error", message: "synthetic fail" } }));
          return;
        }
        const ok = validSnapshot();
        if (current === 0) {
          res.end(JSON.stringify({ value: { userAgent: ok.userAgent, ...ok.login, pageErrors: [] } }));
          return;
        }
        if (current === 1) {
          res.end(JSON.stringify({ value: { ok: true } }));
          return;
        }
        if (current === 2) {
          res.end(JSON.stringify({ value: { ok: true, taskId: "task-1", token: "tok-1" } }));
          return;
        }
        res.end(JSON.stringify({ value: { ...ok.board, pageErrors: [] } }));
        return;
      }
      if (req.method === "DELETE" && req.url === "/session/sim-session-1") {
        res.end(JSON.stringify({ value: null }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ value: { error: "unknown command" } }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${port}`;

  let result: SimulatorSmokeSnapshot | undefined;
  await assert.doesNotReject(async () => {
    result = await runSmokeAgainstDriver({
      driverEndpoint: endpoint,
      baseURL: "http://localhost:3144",
      device: { udid: "44444444-4444-4444-4444-444444444444", name: "iPhone 16" },
      sessionRetryDelayMs: 0,
      readOtp: async (email) => {
        assert.equal(email, "ios-sim-smoke@example.test");
        return "123456";
      },
    });
  });

  assert.equal(sessionAttempts, 2);
  assert.equal(result?.board.taskLatestKindAfterReply, "reply");
  const sessionReq = requests.find((r) => r.method === "POST" && r.url === "/session");
  assert.deepEqual(sessionReq?.body, {
    capabilities: {
      alwaysMatch: {
        browserName: "Safari",
        platformName: "iOS",
        "safari:useSimulator": true,
        "safari:deviceUDID": "44444444-4444-4444-4444-444444444444",
      },
    },
  });
  assert.equal(requests.filter((r) => r.method === "DELETE" && r.url === "/session/sim-session-1").length, 1);
  const loginExec = requests.find(
    (r) => r.method === "POST" && r.url === "/session/sim-session-1/execute/async",
  );
  const loginScript = (loginExec?.body as { script?: string } | undefined)?.script ?? "";
  assert.match(loginScript, /input\[autocomplete="username"\]/);

  // Even when a WebDriver step errors mid-way, DELETE /session MUST still be called.
  requests.length = 0;
  asyncStep = 0;
  failOnStep = 1;
  failFirstSession = false;
  await assert.rejects(
    runSmokeAgainstDriver({
      driverEndpoint: endpoint,
      baseURL: "http://localhost:3144",
      device: { udid: "44444444-4444-4444-4444-444444444444", name: "iPhone 16" },
      sessionRetryDelayMs: 0,
      readOtp: async () => "123456",
    }),
    /javascript error/,
  );
  assert.equal(requests.filter((r) => r.method === "DELETE" && r.url === "/session/sim-session-1").length, 1);
});
