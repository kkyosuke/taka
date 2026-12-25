// Exercise the actual Pulumi provider without connecting to a Cloudflare account.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";

const state = process.argv[2];
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const queries = [];
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const page = Number(url.searchParams.get("page") || 1);
  const name = url.searchParams.get("name");
  if (
    req.method !== "GET" ||
    !url.pathname.endsWith("/zones") ||
    url.searchParams.get("account.id") !== accountId
  ) {
    res.writeHead(400).end("Unexpected request " + url.pathname);
    return;
  }
  if (page === 1) queries.push(name);
  const result =
    page === 1 && name === "example.org"
      ? [
          {
            name,
            account: { id: accountId },
            id: "a".repeat(32),
            status: "active",
          },
        ]
      : [];
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      success: true,
      errors: [],
      messages: [],
      result,
      result_info: {
        page,
        per_page: 20,
        count: result.length,
        total_count: result.length,
        total_pages: 1,
      },
    }),
  );
});
async function pulumi(...args) {
  let output = "";
  const child = spawn("pulumi", [...args, "--non-interactive"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  child.stdout.on("data", (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  return output;
}
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  for (const stack of ["dev", "prd"]) {
    const config = state + "/Pulumi." + stack + ".yaml";
    await pulumi("-C", state, "stack", "init", stack, "--no-select");
    appendFileSync(
      config,
      "\nconfig:\n  cloudflare:baseUrl: http://127.0.0.1:" +
        server.address().port +
        "/client/v4/\n",
    );
    process.env.STRIPE_SECRET_KEY =
      (stack === "prd" ? "sk_" + "live_" : "sk_" + "test_") + "0".repeat(24);
    const preview = await pulumi("preview", "--stack", stack, "--config-file", config);
    assert.deepEqual(queries.splice(0), ["taka.example.org", "example.org"]);
    assert.match(preview, /stripe:index:Coupon\s+taka-coupon-release-half-price/);
    assert.match(preview, /stripe:index:Price\s+taka-price-pro-monthly-regular/);
    assert.match(preview, /stripe:index:Price\s+taka-price-premium-monthly-regular/);
    assert.match(preview, /stripe:index:Price\s+taka-price-pro-monthly\b/);
    assert.match(preview, /stripe:index:Price\s+taka-price-premium-monthly\b/);
    if (stack === "dev") {
      assert.match(preview, /ZeroTrustAccessPolicy\s+dev-public-access-policy/);
      assert.match(preview, /ZeroTrustAccessApplication\s+dev-public-access-app/);
    } else {
      assert.doesNotMatch(preview, /ZeroTrustAccess/);
    }
  }
} finally {
  server.close();
}
