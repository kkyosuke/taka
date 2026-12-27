import { test as base, type BrowserContext, type Page, type Request } from "playwright/test";
import { assetLookup, localPath, recordRoute } from "./sources";

// tsconfig.impact.json redirects @playwright/test only during instrumented runs.
// playwright/test is the original entry point that @playwright/test re-exports.
export * from "playwright/test";

let lookup: ReturnType<typeof assetLookup>;
type Observations = { sources: Set<string>; requested: Set<string>; primary?: Page };

export const test = base.extend<{ impact: Observations }>({
  impact: [async ({ browser, baseURL }, use, info) => {
    lookup ??= assetLookup();
    const sources = new Set<string>();
    const requested = new Set<string>();
    const impact: Observations = { sources, requested };
    const watch = (context: BrowserContext) => {
      context.on("request", request => {
        const path = localPath(request.url(), baseURL!);
        if (!path) return;
        if (/\.(css|js)$/.test(path)) {
          if (impact.primary && !request.serviceWorker() && request.frame().page() === impact.primary) {
            requested.add(path);
          } else {
            lookup(path).forEach(file => sources.add(file));
          }
        } else recordRoute(sources, path);
      });
    };
    browser.on("context", watch);
    try {
      await use(impact);
    } finally {
      browser.off("context", watch);
      // Include whole requested bundles for secondary/closed pages without a profile.
      for (const path of requested) lookup(path).forEach(file => sources.add(file));
      info.annotations.push({ type: "taka-impact", description: JSON.stringify([...sources]) });
    }
  }, { auto: true }],

  page: async ({ page, impact, baseURL }, use) => {
    impact.primary = page;
    // Capture rule usage before navigation drops the outgoing document. The last
    // document alone misses e.g. opening the plan dialog and returning to settings.
    const session = await page.context().newCDPSession(page);
    const sheets = new Map<string, string>();
    session.on("CSS.styleSheetAdded", ({ header }) => {
      const path = localPath(header.sourceURL, baseURL!);
      if (path?.endsWith(".css")) sheets.set(header.styleSheetId, path);
    });
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    await session.send("CSS.startRuleUsageTracking");
    await session.send("Profiler.enable");
    await session.send("Profiler.startPreciseCoverage", { callCount: false, detailed: false });
    const used = new Map<string, { start: number; end: number }[]>();
    let complete = true;
    async function snapshot() {
      const { coverage } = await session.send("CSS.takeCoverageDelta");
      for (const rule of coverage) {
        const path = sheets.get(rule.styleSheetId);
        if (!path || !rule.used) continue;
        if (!used.has(path)) used.set(path, []);
        used.get(path)!.push({ start: rule.startOffset, end: rule.endOffset });
      }
    }
    const pending: Promise<void>[] = [];
    const capture = () => pending.push(snapshot().catch(() => { complete = false; }));
    // Save intermediate states (such as a dialog closed after submitting).
    const beforeChange = (request: Request) => {
      if (request.isNavigationRequest() || request.method() !== "GET") capture();
    };
    page.on("request", beforeChange);
    await use(page);
    page.off("request", beforeChange);
    capture();
    await Promise.all(pending);
    if (page.isClosed()) return;
    const { result } = await session.send("Profiler.takePreciseCoverage");
    await session.detach();
    for (const entry of result) {
      const path = localPath(entry.url, baseURL!);
      if (path && entry.functions.some(fn => fn.ranges.some(range => range.count > 0))) {
        lookup(path).forEach(file => impact.sources.add(file));
        impact.requested.delete(path);
      }
    }
    if (complete) for (const [path, ranges] of used) {
      lookup(path, ranges).forEach(file => impact.sources.add(file));
      impact.requested.delete(path);
    }
  },
});
