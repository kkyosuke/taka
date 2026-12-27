import { writeFileSync } from "node:fs";
import { relative } from "node:path";
import type { FullConfig, FullResult, Reporter, TestCase, TestResult, TestStep } from "@playwright/test/reporter";
import { localPath, recordRoute } from "./sources";

export default class ImpactReporter implements Reporter {
  private files = new Map<string, { tests: number; sources: Set<string> }>();
  private shard?: FullConfig["shard"];
  private incomplete = false;

  onBegin(config: FullConfig) {
    this.shard = config.shard;
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const data = result.annotations.find(item => item.type === "taka-impact")?.description;
    if (!data) {
      this.incomplete = true;
      return;
    }
    const spec = relative(process.cwd(), test.location.file);
    const entry = this.files.get(spec) ?? { tests: 0, sources: new Set<string>() };
    entry.tests++;
    for (const path of JSON.parse(data)) entry.sources.add(path);
    // APIRequestContext calls don't emit BrowserContext request events.
    const visit = (step: TestStep) => {
      if (step.category === "pw:api" && typeof step.params?.url === "string") {
        const path = localPath(step.params.url, test.parent.project()!.use.baseURL!);
        if (path) recordRoute(entry.sources, path);
      }
      step.steps.forEach(visit);
    };
    result.steps.forEach(visit);
    this.files.set(spec, entry);
  }

  async onEnd(result: FullResult) {
    if (result.status !== "passed") return;
    if (!this.files.size && !this.incomplete) return; // --list
    if (this.incomplete) {
      console.error("Missing Playwright impact fixture data");
      return { status: "failed" as const };
    }
    const specs = Object.fromEntries([...this.files].map(([name, entry]) =>
      [name, { tests: entry.tests, sources: [...entry.sources].sort() }]));
    writeFileSync(process.env.TAKA_IMPACT_OUTPUT!, JSON.stringify({
      sha: process.env.GITHUB_SHA,
      shard: this.shard ?? { current: 1, total: 1 },
      specs,
    }));
  }
}
