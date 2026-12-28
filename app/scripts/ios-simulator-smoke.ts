// Real Xcode iOS Simulator + MobileSafari smoke verification via Apple's W3C safaridriver.
// Pure helpers and runSmokeAgainstDriver() are exported so unit and mutation tests verify
// device selection, WebDriver protocol handling, and iOS smoke assertions on any OS.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export type SimulatorDevice = {
  udid: string;
  name: string;
  state: string;
  runtime: string;
  iosVersion: [number, number, number];
};

export type SimulatorSmokeSnapshot = {
  userAgent: string;
  pageErrors: string[];
  login: {
    emailFontSize: number;
    overflow: boolean;
  };
  board: {
    viewport: string;
    appleCapable: string;
    hasZoomLock: boolean;
    htmlTouchAction: string;
    todoOverflow: boolean;
    tasksOverflow: boolean;
    schedulesOverflow: boolean;
    settingsOverflow: boolean;
    minInputFontSize: number;
    installChipVisible: boolean;
    installGuideHasSafariStep: boolean;
    pushStatusLabel: string;
    pushStatusText: string;
    todoReplySubmitted: boolean;
    taskLatestKindAfterReply: string;
  };
};

type RawSimctlOutput = {
  devices?: Record<
    string,
    Array<{
      udid?: string;
      name?: string;
      state?: string;
      isAvailable?: boolean;
    }>
  >;
};

const IOS_RUNTIME_RE = /SimRuntime\.iOS-(\d+)-(\d+)(?:-(\d+))?$/;
const IPHONE_MODEL_RE = /^iPhone\s+(\d+)/i;

function compareVersion(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function modelRank(name: string): number {
  if (/\bSE\b/i.test(name)) return 10;
  const match = IPHONE_MODEL_RE.exec(name);
  const gen = match ? Number(match[1]) : 0;
  const variantBonus = /\bPro\b/i.test(name) && !/\bMax\b/i.test(name) ? 3 : !/\b(Plus|Max|mini)\b/i.test(name) ? 4 : 2;
  return gen * 10 + variantBonus;
}

export function parseAvailableSimulators(rawJson: string): SimulatorDevice[] {
  const parsed = JSON.parse(rawJson) as RawSimctlOutput;
  const byRuntime = parsed?.devices;
  if (!byRuntime || typeof byRuntime !== "object") return [];
  const results: SimulatorDevice[] = [];
  for (const [runtime, entries] of Object.entries(byRuntime)) {
    const match = IOS_RUNTIME_RE.exec(runtime);
    if (!match || !Array.isArray(entries)) continue;
    const iosVersion: [number, number, number] = [
      Number(match[1]),
      Number(match[2]),
      match[3] ? Number(match[3]) : 0,
    ];
    for (const item of entries) {
      if (item.isAvailable === false) continue;
      if (typeof item.udid !== "string" || !item.udid.trim()) continue;
      if (typeof item.name !== "string" || !/^iPhone\b/i.test(item.name)) continue;
      results.push({
        udid: item.udid,
        name: item.name,
        state: typeof item.state === "string" ? item.state : "Shutdown",
        runtime,
        iosVersion,
      });
    }
  }
  return results;
}

export function selectIphoneSimulator(
  devices: readonly SimulatorDevice[],
  preferredName?: string,
): SimulatorDevice {
  if (!devices.length) {
    throw new Error("No available iPhone simulator runtime was found via xcrun simctl.");
  }
  const normalizedPreference = preferredName?.trim().toLowerCase();
  const pool = normalizedPreference
    ? devices.filter((d) => d.name.toLowerCase() === normalizedPreference)
    : [...devices];
  const candidates = pool.length ? [...pool] : [...devices];
  candidates.sort((a, b) => {
    const verDiff = compareVersion(b.iosVersion, a.iosVersion);
    if (verDiff !== 0) return verDiff;
    const bootedDiff = Number(b.state === "Booted") - Number(a.state === "Booted");
    if (bootedDiff !== 0) return bootedDiff;
    const rankDiff = modelRank(b.name) - modelRank(a.name);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });
  return candidates[0];
}

export function buildSafariDriverCapabilities(device: Pick<SimulatorDevice, "udid">) {
  if (!device.udid || !/^[0-9A-Fa-f-]{8,}$/.test(device.udid)) {
    throw new Error("Invalid iOS Simulator UDID.");
  }
  return {
    capabilities: {
      alwaysMatch: {
        browserName: "Safari",
        platformName: "iOS",
        "safari:useSimulator": true,
        "safari:deviceUDID": device.udid,
      },
    },
  };
}

export function assertSmokeSnapshot(snapshot: SimulatorSmokeSnapshot): void {
  if (!/iPhone/.test(snapshot.userAgent) || !/Safari\//.test(snapshot.userAgent) || /Chrome\//.test(snapshot.userAgent)) {
    throw new Error(`Unexpected User-Agent in iOS Simulator Safari: ${snapshot.userAgent}`);
  }
  if (snapshot.pageErrors.length > 0) {
    throw new Error(`Uncaught page errors in iOS Simulator Safari: ${snapshot.pageErrors.join("; ")}`);
  }
  if (snapshot.login.emailFontSize < 16) {
    throw new Error(`Login email input font-size (${snapshot.login.emailFontSize}px) is below 16px and will trigger iOS Safari auto-zoom.`);
  }
  if (snapshot.login.overflow) {
    throw new Error("Horizontal overflow detected on /login in iOS Simulator Safari.");
  }

  const { board } = snapshot;
  for (const token of ["viewport-fit=cover", "minimum-scale=1", "maximum-scale=1", "user-scalable=no"]) {
    if (!board.viewport.includes(token)) {
      throw new Error(`Authenticated board viewport meta missing "${token}": ${board.viewport}`);
    }
  }
  if (board.appleCapable !== "yes") {
    throw new Error(`apple-mobile-web-app-capable must be "yes", got "${board.appleCapable}".`);
  }
  if (!board.hasZoomLock) {
    throw new Error("window.takaZoomLock is not initialized in iOS Simulator Safari.");
  }
  if (
    board.htmlTouchAction === "auto" ||
    board.htmlTouchAction === "manipulation" ||
    board.htmlTouchAction.includes("pinch-zoom")
  ) {
    throw new Error(`Unsafe html touch-action in iOS Simulator Safari: "${board.htmlTouchAction}".`);
  }
  if (board.todoOverflow || board.tasksOverflow || board.schedulesOverflow || board.settingsOverflow) {
    throw new Error(
      `Horizontal overflow detected in iOS Simulator Safari (todo=${board.todoOverflow}, tasks=${board.tasksOverflow}, schedules=${board.schedulesOverflow}, settings=${board.settingsOverflow}).`,
    );
  }
  if (board.minInputFontSize < 16) {
    throw new Error(`Board input font-size (${board.minInputFontSize}px) is below 16px and triggers iOS Safari auto-zoom.`);
  }
  if (!board.installChipVisible) {
    throw new Error("iPhone Safari non-standalone install chip was not visible.");
  }
  if (!board.installGuideHasSafariStep) {
    throw new Error("iPhone Safari install guide dialog did not show Safari Share instructions.");
  }
  if (board.pushStatusLabel !== "追加が必要" || !board.pushStatusText.includes("ホーム画面に追加")) {
    throw new Error(
      `Non-standalone iOS Safari push settings expected "追加が必要" with Home Screen guide, got label="${board.pushStatusLabel}" text="${board.pushStatusText}".`,
    );
  }
  if (!board.todoReplySubmitted || board.taskLatestKindAfterReply !== "reply") {
    throw new Error(
      `Todo reply workflow failed in iOS Simulator Safari (submitted=${board.todoReplySubmitted}, latestKind=${board.taskLatestKindAfterReply}).`,
    );
  }
}

export function createWebDriverClient(endpoint: string, fetchImpl: typeof fetch = fetch) {
  const base = endpoint.replace(/\/+$/, "");

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let parsed: { value?: unknown } = {};
    try {
      parsed = text ? (JSON.parse(text) as { value?: unknown }) : {};
    } catch {
      throw new Error(`WebDriver ${method} ${path} returned non-JSON (${response.status})`);
    }
    if (!response.ok) {
      const value = parsed.value as { error?: string; message?: string } | undefined;
      const reason = value?.error ? `${value.error}: ${value.message ?? ""}` : `HTTP ${response.status}`;
      throw new Error(`WebDriver ${method} ${path} failed (${reason})`);
    }
    return parsed.value as T;
  }

  return {
    async waitReady(timeoutMs = 30_000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      let lastError = "not ready";
      while (Date.now() < deadline) {
        try {
          const status = await request<{ ready?: boolean }>("GET", "/status");
          if (status?.ready) return;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      throw new Error(`WebDriver did not become ready within ${timeoutMs}ms (${lastError})`);
    },
    async newSession(
      capabilities: ReturnType<typeof buildSafariDriverCapabilities>,
      { attempts = 3, retryDelayMs = 3_000 }: { attempts?: number; retryDelayMs?: number } = {},
    ): Promise<string> {
      let lastError: unknown;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          const value = await request<{ sessionId?: string }>("POST", "/session", capabilities);
          if (!value?.sessionId) {
            throw new Error("WebDriver POST /session did not return a sessionId.");
          }
          return value.sessionId;
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err);
          const transient = /session not created|timed out|RWIApplication/i.test(msg);
          if (!transient || attempt === attempts) throw err;
          if (retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      }
      throw lastError;
    },
    async setTimeouts(sessionId: string, timeouts: { script?: number; pageLoad?: number; implicit?: number }) {
      await request("POST", `/session/${sessionId}/timeouts`, timeouts);
    },
    async navigate(sessionId: string, url: string) {
      await request("POST", `/session/${sessionId}/url`, { url });
    },
    async execute<T>(sessionId: string, script: string, args: unknown[] = []): Promise<T> {
      return request<T>("POST", `/session/${sessionId}/execute/sync`, { script, args });
    },
    async executeAsync<T>(sessionId: string, script: string, args: unknown[] = []): Promise<T> {
      return request<T>("POST", `/session/${sessionId}/execute/async`, { script, args });
    },
    async deleteSession(sessionId: string) {
      await request("DELETE", `/session/${sessionId}`).catch(() => {});
    },
  };
}

export async function runSmokeAgainstDriver({
  driverEndpoint,
  baseURL,
  device,
  readOtp,
  fetchImpl = fetch,
  sessionRetryDelayMs = 3_000,
}: {
  driverEndpoint: string;
  baseURL: string;
  device: Pick<SimulatorDevice, "udid" | "name">;
  readOtp: (email: string) => Promise<string>;
  fetchImpl?: typeof fetch;
  sessionRetryDelayMs?: number;
}): Promise<SimulatorSmokeSnapshot> {
  const client = createWebDriverClient(driverEndpoint, fetchImpl);
  await client.waitReady();
  const sessionId = await client.newSession(buildSafariDriverCapabilities(device), {
    attempts: 3,
    retryDelayMs: sessionRetryDelayMs,
  });

  try {
    await client.setTimeouts(sessionId, { script: 60_000, pageLoad: 60_000, implicit: 0 });
    const email = "ios-sim-smoke@example.test";
    const origin = baseURL.replace(/\/+$/, "");

    // 1. Load /login and verify iPhone MobileSafari UA + input auto-zoom protection + no overflow.
    await client.navigate(sessionId, `${origin}/login`);
    const loginInfo = await client.executeAsync<{
      userAgent: string;
      emailFontSize: number;
      overflow: boolean;
      pageErrors: string[];
    }>(
      sessionId,
      `
        const done = arguments[arguments.length - 1];
        const errors = [];
        window.addEventListener("error", (e) => errors.push(e.message || "error"));
        const deadline = Date.now() + 25000;
        const poll = () => {
          const input = document.querySelector('input[autocomplete="username"], input[type="email"]');
          if (input && !input.disabled) {
            done({
              userAgent: navigator.userAgent,
              emailFontSize: parseFloat(getComputedStyle(input).fontSize) || 0,
              overflow: document.documentElement.scrollWidth > window.innerWidth,
              pageErrors: errors,
            });
            return;
          }
          if (Date.now() >= deadline) {
            done({
              userAgent: navigator.userAgent,
              emailFontSize: input ? parseFloat(getComputedStyle(input).fontSize) || 0 : 0,
              overflow: true,
              pageErrors: [...errors, input ? "login email input stayed disabled" : "login email input not found"],
            });
            return;
          }
          setTimeout(poll, 100);
        };
        poll();
      `,
    );

    // 2. Request OTP & complete session + legal consent + seed a question task inside the real Safari cookie jar.
    const otpRequested = await client.executeAsync<{ ok: boolean; error?: string }>(
      sessionId,
      `
        const [email, done] = arguments;
        (async () => {
          let lastError = "unknown";
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const res = await fetch("/api/auth/email-otp/send-verification-otp", {
                method: "POST",
                credentials: "same-origin",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ email, type: "sign-in" }),
              });
              if (res.ok) return done({ ok: true });
              lastError = "HTTP " + res.status;
              if (res.status < 500) break;
            } catch (err) {
              lastError = String(err);
            }
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
          done({ ok: false, error: lastError });
        })();
      `,
      [email],
    );
    if (!otpRequested.ok) {
      throw new Error(`Failed to request OTP from MobileSafari: ${otpRequested.error ?? "unknown"}`);
    }

    const otp = await readOtp(email);
    const seeded = await client.executeAsync<{ ok: boolean; taskId?: string; token?: string; error?: string }>(
      sessionId,
      `
        const [email, otp, done] = arguments;
        (async () => {
          const post = async (url, data, extraHeaders = {}) => {
            let lastErr;
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const res = await fetch(url, {
                  method: "POST",
                  credentials: "same-origin",
                  headers: { "content-type": "application/json", ...extraHeaders },
                  body: JSON.stringify(data),
                });
                const json = await res.json().catch(() => ({}));
                if (res.ok) return json;
                lastErr = new Error(url + " -> HTTP " + res.status);
                if (res.status < 500) throw lastErr;
              } catch (err) {
                lastErr = err;
                if (err instanceof Error && err.message.includes(" -> HTTP ")) throw err;
              }
              await new Promise((resolve) => setTimeout(resolve, 600));
            }
            throw lastErr;
          };
          await post("/api/auth/sign-in/email-otp", { email, otp });
          const legalRes = await fetch("/api/legal", { credentials: "same-origin" });
          const legal = await legalRes.json();
          const confirmed = (legal.documents || []).filter((d) => !d.acceptedAt).map((d) => d.kind);
          if (confirmed.length) {
            const versions = Object.fromEntries(legal.documents.map((d) => [d.kind, d.version]));
            await post("/api/legal", { subject: legal.subject, ...versions, confirmed });
          }
          const agent = await post("/api/tasks/agents", { name: "iOS Sim AI" });
          const key = await post("/api/tasks/agents/" + agent.id + "/key", {});
          const auth = { authorization: "Bearer " + key.token };
          const task = await post("/api/tasks", { title: "iOS Simulator 確認タスク" }, auth);
          await post("/api/tasks/" + task.id + "/claim", { assignedOnly: false }, auth);
          await post("/api/tasks/" + task.id + "/questions", { version: 1, message: "iOS Simulatorから公開してよいですか？" }, auth);
          done({ ok: true, taskId: task.id, token: key.token });
        })().catch((err) => done({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      `,
      [email, otp],
    );
    if (!seeded.ok || !seeded.taskId || !seeded.token) {
      throw new Error(`Failed to authenticate/seed task inside MobileSafari: ${seeded.error ?? "unknown"}`);
    }

    // 3. Navigate to /app#todo and exercise real iOS Safari board rendering, zoom lock, install guide, and Todo reply.
    await client.navigate(sessionId, `${origin}/app#todo`);
    const boardCheck = await client.executeAsync<SimulatorSmokeSnapshot["board"] & { pageErrors: string[] }>(
      sessionId,
      `
        const [taskId, token, done] = arguments;
        const errors = [];
        window.addEventListener("error", (e) => errors.push(e.message || "error"));
        window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason || "rejection")));
        const waitFor = (label, fn, ms = 25000) =>
          new Promise((resolve, reject) => {
            const deadline = Date.now() + ms;
            const tick = () => {
              const val = fn();
              if (val) return resolve(val);
              if (Date.now() >= deadline) {
                return reject(
                  new Error(
                    "Timed out waiting for " +
                      label +
                      " (hash=" +
                      location.hash +
                      ", cards=" +
                      document.querySelectorAll("#cards .card").length +
                      ", dialogs=" +
                      document.querySelectorAll("dialog[open]").length +
                      ")",
                  ),
                );
              }
              setTimeout(tick, 100);
            };
            tick();
          });

        (async () => {
          await waitFor("todo card", () => {
            const load = document.getElementById("load-state");
            const card = document.querySelector("#cards .card");
            return card && (!load || load.hidden);
          });
          await waitFor("install chip", () => document.body.hasAttribute("data-installable"), 15000).catch(() => {});

          const viewport = document.querySelector('meta[name="viewport"]')?.getAttribute("content") || "";
          const appleCapable = document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute("content") || "";
          const hasZoomLock = Boolean(window.takaZoomLock);
          const htmlTouchAction = getComputedStyle(document.documentElement).touchAction || "";
          const todoOverflow = document.documentElement.scrollWidth > window.innerWidth;

          const inputSizes = [...document.querySelectorAll('textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')]
            .filter((el) => el.offsetParent !== null)
            .map((el) => parseFloat(getComputedStyle(el).fontSize) || 0)
            .filter((n) => n > 0);
          const minInputFontSize = inputSizes.length ? Math.min(...inputSizes) : 0;

          const installBtn = [...document.querySelectorAll("taka-install button")].find(
            (b) => b.textContent && b.textContent.includes("ホーム画面に追加"),
          );
          const installChipVisible = Boolean(installBtn && document.body.hasAttribute("data-installable"));
          let installGuideHasSafariStep = false;
          if (installBtn) {
            installBtn.click();
            const guide = await waitFor("install guide", () => document.querySelector("dialog.install-guide"));
            installGuideHasSafariStep = Boolean(guide.textContent && guide.textContent.includes("Safari の共有ボタン"));
            guide.querySelector("button")?.click();
            if (guide.isConnected && guide.open && typeof guide.close === "function") guide.close();
            await waitFor("install guide closed", () => !document.querySelector("dialog.install-guide"));
          }

          // Reply to the seeded question card on Todo after modal inert state is fully cleared.
          const card = document.querySelector("#cards .card");
          const replyForm = card?.querySelector("form.reply");
          const textarea = replyForm?.querySelector("textarea") || card?.querySelector("textarea");
          if (textarea) {
            textarea.value = "Simulatorから確認しました";
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
          }
          const sendBtn =
            replyForm?.querySelector('button[type="submit"]') ||
            card?.querySelector('button[type="submit"]') ||
            [...(card?.querySelectorAll("button") || [])].find((b) => /返信|送信/.test(b.textContent || ""));
          let todoReplySubmitted = false;
          if (sendBtn) {
            await waitFor("reply submit enabled", () => !sendBtn.disabled);
            if (replyForm && typeof replyForm.requestSubmit === "function") {
              replyForm.requestSubmit(sendBtn);
            } else {
              sendBtn.click();
            }
            await waitFor("reply clear", () => !document.querySelector("#cards .card textarea") || document.querySelector("#cards .card textarea")?.value === "");
            todoReplySubmitted = true;
          }

          // Poll backend until the human reply event is persisted.
          let taskLatestKindAfterReply = "";
          const replyDeadline = Date.now() + 10000;
          while (Date.now() < replyDeadline) {
            const taskRes = await fetch("/api/tasks/" + taskId, {
              headers: { authorization: "Bearer " + token },
            });
            const taskJson = await taskRes.json();
            taskLatestKindAfterReply = String(taskJson.latestKind || "");
            if (taskLatestKindAfterReply === "reply") break;
            await new Promise((resolve) => setTimeout(resolve, 200));
          }

          // Check #tasks and #schedules overflow.
          location.hash = "#tasks";
          await waitFor("tasks page", () => !document.getElementById("page-tasks")?.hidden);
          const tasksOverflow = document.documentElement.scrollWidth > window.innerWidth;

          location.hash = "#schedules";
          await waitFor("schedules page", () => !document.getElementById("page-schedules")?.hidden);
          const schedulesOverflow = document.documentElement.scrollWidth > window.innerWidth;

          // Check non-standalone iOS Push gate in #notifications.
          location.hash = "#notifications";
          const pushBadge = await waitFor("push badge", () => {
            const badge = document.querySelector("#notices .device-push h3 small");
            return badge && badge.textContent && badge.textContent !== "確認中" ? badge : null;
          });
          const settingsOverflow = document.documentElement.scrollWidth > window.innerWidth;
          const pushStatusLabel = (pushBadge.textContent || "").trim();
          const pushStatusText = (document.querySelector('#notices .device-push [role="status"]')?.textContent || "").trim();

          done({
            viewport,
            appleCapable,
            hasZoomLock,
            htmlTouchAction,
            todoOverflow,
            tasksOverflow,
            schedulesOverflow,
            settingsOverflow,
            minInputFontSize,
            installChipVisible,
            installGuideHasSafariStep,
            pushStatusLabel,
            pushStatusText,
            todoReplySubmitted,
            taskLatestKindAfterReply,
            pageErrors: errors,
          });
        })().catch((err) =>
          done({
            viewport: "",
            appleCapable: "",
            hasZoomLock: false,
            htmlTouchAction: "auto",
            todoOverflow: true,
            tasksOverflow: true,
            schedulesOverflow: true,
            settingsOverflow: true,
            minInputFontSize: 0,
            installChipVisible: false,
            installGuideHasSafariStep: false,
            pushStatusLabel: "",
            pushStatusText: "",
            todoReplySubmitted: false,
            taskLatestKindAfterReply: "",
            pageErrors: [...errors, err instanceof Error ? err.message : String(err)],
          }),
        );
      `,
      [seeded.taskId, seeded.token],
    );

    const { pageErrors: boardErrors, ...board } = boardCheck;
    const snapshot: SimulatorSmokeSnapshot = {
      userAgent: loginInfo.userAgent,
      pageErrors: [...loginInfo.pageErrors, ...boardErrors],
      login: {
        emailFontSize: loginInfo.emailFontSize,
        overflow: loginInfo.overflow,
      },
      board,
    };
    assertSmokeSnapshot(snapshot);
    return snapshot;
  } finally {
    await client.deleteSession(sessionId);
  }
}

async function waitForHttpOk(url: string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* server starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main(): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error(
      "iOS Simulator smoke requires macOS with Xcode and /usr/bin/safaridriver. Use `bun run test:e2e:ios` for cross-platform Playwright WebKit tests.",
    );
  }

  const rawDevices = execFileSync("xcrun", ["simctl", "list", "devices", "available", "-j"], {
    encoding: "utf8",
  });
  const device = selectIphoneSimulator(
    parseAvailableSimulators(rawDevices),
    process.env.TAKA_IOS_SIMULATOR_DEVICE,
  );
  console.log(
    `Selected iOS Simulator: ${device.name} (iOS ${device.iosVersion.join(".")}, UDID ${device.udid}, state=${device.state})`,
  );

  const bootedHere = device.state !== "Booted";
  if (bootedHere) {
    execFileSync("xcrun", ["simctl", "boot", device.udid], { stdio: "inherit" });
  }
  execFileSync("xcrun", ["simctl", "bootstatus", device.udid, "-b"], { stdio: "inherit" });
  // Pre-launch MobileSafari while db:migrate and next dev start so RWIApplication is ready for safaridriver.
  try {
    execFileSync("xcrun", ["simctl", "launch", device.udid, "com.apple.mobilesafari"], { stdio: "inherit" });
  } catch {
    /* safaridriver will launch MobileSafari on demand if pre-launch fails */
  }

  const appPort = Number(process.env.TAKA_IOS_SIM_PORT) || 3144;
  const driverPort = Number(process.env.TAKA_SAFARIDRIVER_PORT) || 4444;
  const baseURL = `http://localhost:${appPort}`;
  const dataDir = join(process.cwd(), ".data", "ios-sim-" + randomUUID());

  const serverEnv: NodeJS.ProcessEnv = {
    ...process.env,
    BETTER_AUTH_URL: baseURL,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    TAKA_LOCAL_MAIL: "1",
    TAKA_GITHUB_CLIENT_ID: "Iv1.taka-local-test",
    TAKA_GITHUB_CLIENT_SECRET: randomBytes(32).toString("hex"),
    TAKA_GITHUB_APP_SLUG: "taka-local-test",
    TAKA_DATA_DIR: dataDir,
    TAKA_CRON_SECRET: randomBytes(32).toString("hex"),
    TAKA_VAPID_JWK: JSON.stringify(
      generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" }),
    ),
    TAKA_ADMIN_EMAILS: "operator@example.test",
  };

  execFileSync("bun", ["run", "db:migrate"], { env: serverEnv, stdio: "inherit" });

  const children: ChildProcess[] = [];
  // Omit --hostname so Node binds dual-stack (::1 + 127.0.0.1) for http://localhost on macOS.
  const server = spawn("bun", ["run", "dev", "--port", String(appPort)], {
    env: serverEnv,
    stdio: "inherit",
  });
  children.push(server);

  const driver = spawn("/usr/bin/safaridriver", ["--port", String(driverPort)], {
    stdio: "inherit",
  });
  children.push(driver);

  try {
    await waitForHttpOk(`${baseURL}/login`);
    // Pre-compile API/app routes before MobileSafari issues in-page fetches.
    await Promise.all([
      fetch(`${baseURL}/api/auth/get-session`).catch(() => {}),
      fetch(`${baseURL}/app`, { redirect: "manual" }).catch(() => {}),
    ]);
    const snapshot = await runSmokeAgainstDriver({
      driverEndpoint: `http://127.0.0.1:${driverPort}`,
      baseURL,
      device,
      readOtp: async (expectedEmail) => {
        const mailPath = join(dataDir, "last-email.txt");
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          if (existsSync(mailPath)) {
            const [to, otp] = readFileSync(mailPath, "utf8").split("\n");
            if (to === expectedEmail && otp) return otp.trim();
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("Timed out waiting for local test OTP file.");
      },
    });
    const summary = {
      device: device.name,
      iosVersion: device.iosVersion.join("."),
      userAgent: snapshot.userAgent,
      loginEmailFontSize: snapshot.login.emailFontSize,
      minInputFontSize: snapshot.board.minInputFontSize,
      installChipVisible: snapshot.board.installChipVisible,
      pushStatusLabel: snapshot.board.pushStatusLabel,
      taskLatestKindAfterReply: snapshot.board.taskLatestKindAfterReply,
    };
    console.log("iOS Simulator MobileSafari smoke passed:", JSON.stringify(summary));
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## iOS Simulator MobileSafari スモーク結果\n\n- 端末: ${device.name} (iOS ${device.iosVersion.join(".")})\n- ログイン入力 font-size: ${snapshot.login.emailFontSize}px / ボード最小入力 font-size: ${snapshot.board.minInputFontSize}px\n- PWA案内表示: ${snapshot.board.installChipVisible} / Push表示: ${snapshot.board.pushStatusLabel}\n- Todo返信後の最新イベント: ${snapshot.board.taskLatestKindAfterReply}\n`,
      );
    }
  } finally {
    for (const child of children) {
      if (!child.killed) child.kill("SIGTERM");
    }
    if (bootedHere) {
      try {
        execFileSync("xcrun", ["simctl", "shutdown", device.udid], { stdio: "ignore" });
      } catch {
        /* ignore cleanup error */
      }
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
