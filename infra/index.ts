import * as cf from "@pulumi/cloudflare";
import * as pulumi from "@pulumi/pulumi";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { findZoneId } from "./zone.ts";
import {
  aiGatewayRunPolicies,
  aiGatewayRunTokenName,
  findAiGatewayRunPermissionGroupId,
} from "./ai-gateway-token.ts";
import { deployment, rateLimitBindings } from "./config.ts";
import { provisionStripe } from "./stripe.ts";
import { pushKey } from "./vapid.ts";

const cfg = deployment(process.env, pulumi.getStack());
const { accountId, origin } = cfg;
const zoneId = pulumi.output(findZoneId(accountId, cfg.hostname, cf.getZones));
const app = JSON.parse(readFileSync("../../app/wrangler.json", "utf8"));
const cron = JSON.parse(readFileSync("../../cron/wrangler.jsonc", "utf8"));
const [binding] = app.d1_databases;
const db = new cf.D1Database(
  "taka-db",
  {
    accountId,
    name: cfg.databaseName,
    primaryLocationHint: "apac",
  },
  { protect: true },
);
// No public development URL, custom domain or S3 credentials. Only the
// application Worker receives the private binding for this stack.
const attachments = new cf.R2Bucket(
  "taka-attachments",
  { accountId, name: cfg.attachmentBucket, location: "apac" },
  { protect: true },
);
export const attachmentBucketName = attachments.name;
export const databaseId = db.id;
export const url = origin;

const billing = cfg.stripe
  ? provisionStripe(cfg.stage, origin, cfg.stripe.secretKey)
  : undefined;
export const stripeStandardPriceId = billing?.standardMonthlyPriceId;
export const stripeProPriceId = billing?.proMonthlyPriceId;
export const stripeApexPriceId = billing?.apexMonthlyPriceId;
export const stripeLegacyStandardPriceIds = billing?.legacyStandardMonthlyPriceIds;
export const stripeLegacyProPriceIds = billing?.legacyProMonthlyPriceIds;
export const stripeLegacyApexPriceIds = billing?.legacyApexMonthlyPriceIds;
export const stripeReleaseCouponId = billing?.releaseCouponId;
export const stripeLegacyReleaseCouponIds = billing?.legacyReleaseCouponIds;
export const stripePortalConfigurationId = billing?.portalConfigurationId;

// Removing the key disables the binding without deleting the stack's gateway.
const gateway = new cf.AiGateway("intake-gateway", cfg.gateway, { protect: true });

// Auto-provision a least-privilege Account API Token ("AI Gateway Run" only)
// when GEMINI_API_KEY is set and no manual AI_GATEWAY_TOKEN override is given.
// Removing GEMINI_API_KEY revokes the managed token cleanly.
const aiGatewayRunPermissionGroupId =
  cfg.geminiApiKey && !cfg.aiGatewayToken
    ? pulumi.output(
        findAiGatewayRunPermissionGroupId(
          accountId,
          cf.getAccountApiTokenPermissionGroupsList,
        ),
      )
    : undefined;
const managedAiGatewayToken = aiGatewayRunPermissionGroupId
  ? new cf.AccountToken(
      "ai-gateway-live-token",
      {
        accountId,
        name: aiGatewayRunTokenName(cfg.stage),
        policies: aiGatewayRunPermissionGroupId.apply((id) =>
          aiGatewayRunPolicies(accountId, id),
        ),
      },
      { dependsOn: [gateway], additionalSecretOutputs: ["value"] },
    )
  : undefined;
const liveGatewayToken: pulumi.Input<string> | undefined =
  cfg.aiGatewayToken ?? managedAiGatewayToken?.value;

// Protect unauthenticated public pages on dev before deploying a Worker without
// the legacy IP allowlist, leaving app/auth/MCP/PWA paths directly usable.
let accessApp: cf.ZeroTrustAccessApplication | undefined;
if (cfg.access) {
  const accessPolicy = new cf.ZeroTrustAccessPolicy(
    "dev-public-access-policy",
    {
      accountId,
      name: "taka-dev-public-allow",
      decision: "allow",
      includes: cfg.access.emails.map((email) => ({
        email: { email: pulumi.secret(email) },
      })),
    },
    { additionalSecretOutputs: ["includes"] },
  );
  accessApp = new cf.ZeroTrustAccessApplication("dev-public-access-app", {
    accountId,
    type: "self_hosted",
    name: "taka-dev-public",
    domain: cfg.hostname,
    appLauncherVisible: false,
    destinations: [
      {
        type: "public",
        uri: cfg.hostname,
        overrides: cfg.access.publicPaths.map((pathPattern) => ({
          behavior: "public",
          pathPattern,
        })),
      },
    ],
    policies: [{ id: accessPolicy.id, precedence: 1 }],
  });
}

function worker(baseName: string) {
  const name = baseName + cfg.workerSuffix;
  return new cf.Worker(
    name,
    {
      accountId,
      name,
      subdomain: { enabled: false, previewsEnabled: false },
      observability: { enabled: true, headSamplingRate: 0.1 },
    },
    { protect: true },
  );
}

// Keep paths stable between runners. Include file changes in the version diff.
function bundle(file: string, directory?: string, headersFile?: string) {
  const hash = createHash("sha256");
  function add(path: string) {
    hash
      .update(path + "\0")
      .update(createHash("sha256").update(readFileSync(path)).digest());
  }
  add(file);
  if (headersFile) add(headersFile);
  if (directory) {
    for (const entry of readdirSync(directory, {
      recursive: true,
      withFileTypes: true,
    }).sort((a, b) =>
      resolve(a.parentPath, a.name).localeCompare(
        resolve(b.parentPath, b.name),
      ),
    )) {
      if (entry.isFile()) add(entry.parentPath + "/" + entry.name);
    }
  }
  return {
    mainModule: "worker.js",
    modules: [
      {
        name: "worker.js",
        contentFile: resolve(file),
        contentType: "application/javascript+module",
      },
      ...(headersFile
        ? [
            {
              name: "_headers",
              contentFile: resolve(headersFile),
              contentType: "text/plain",
            },
          ]
        : []),
    ],
    annotations: { workersMessage: "sha256:" + hash.digest("hex") },
    deploy: false,
  };
}
function deploy(
  name: string,
  script: cf.Worker,
  args: Omit<cf.WorkerVersionArgs, "workerId" | "accountId">,
  dependsOn: pulumi.Resource[] = [],
) {
  const version = new cf.WorkerVersion(
    name + "-version",
    { accountId, workerId: script.id, ...args },
    {
      dependsOn,
      retainOnDelete: true,
      additionalSecretOutputs: ["bindings"],
    },
  );
  return new cf.WorkersDeployment(name + "-live", {
    accountId,
    scriptName: script.name,
    strategy: "percentage",
    versions: [{ versionId: version.id, percentage: 100 }],
  });
}
const secret = (name: string, value: pulumi.Input<string>) => ({
  name,
  type: "secret_text",
  text: pulumi.secret(value),
});
const web = worker(app.name);
const live = deploy(
  "web",
  web,
  {
    ...bundle(
      "../../app/.open-next/upload/worker.js",
      "../../app/" + app.assets.directory,
      "../../app/assets.headers",
    ),
    compatibilityDate: app.compatibility_date,
    compatibilityFlags: app.compatibility_flags,
    assets: {
      directory: resolve("../../app", app.assets.directory),
      config: {
        htmlHandling: app.assets.html_handling,
        runWorkerFirst: false,
      },
    },
    bindings: [
      { type: "assets", name: app.assets.binding },
      { type: "d1", name: binding.binding, id: db.id },
      { type: "r2_bucket", name: app.r2_buckets[0].binding, bucketName: attachments.name },
      { type: "plain_text", name: "TAKA_STAGE", text: cfg.stage },
      ...(cfg.releaseVersion
        ? [{ type: "plain_text", name: "TAKA_RELEASE_VERSION", text: cfg.releaseVersion }]
        : []),
      ...rateLimitBindings(app.ratelimits, cfg.stage),
      { type: "plain_text", name: "BETTER_AUTH_URL", text: origin },
      { type: "plain_text", name: "TAKA_SIGNUP_POLICY", text: cfg.signupPolicy },
      { type: "plain_text", name: "TAKA_EMAIL_FROM", text: cfg.from },
      ...(cfg.github ? [
        { type: "plain_text", name: "TAKA_GITHUB_CLIENT_ID", text: cfg.github.clientId },
        { type: "plain_text", name: "TAKA_GITHUB_APP_SLUG", text: cfg.github.slug },
        secret("TAKA_GITHUB_CLIENT_SECRET", cfg.github.clientSecret),
      ] : []),
      ...(cfg.stripe && billing
        ? [
            secret("STRIPE_SECRET_KEY", cfg.stripe.secretKey),
            secret("STRIPE_WEBHOOK_SECRET", billing.webhookSecret),
            { type: "plain_text", name: "STRIPE_PRICE_STANDARD_MONTHLY", text: billing.standardMonthlyPriceId },
            { type: "plain_text", name: "STRIPE_PRICE_PRO_MONTHLY", text: billing.proMonthlyPriceId },
            { type: "plain_text", name: "STRIPE_PRICE_APEX_MONTHLY", text: billing.apexMonthlyPriceId },
            { type: "plain_text", name: "STRIPE_PREVIOUS_PRICE_STANDARD_MONTHLY", text: billing.previousStandardMonthlyPriceId },
            { type: "plain_text", name: "STRIPE_PREVIOUS_PRICE_PRO_MONTHLY", text: billing.previousProMonthlyPriceId },
            { type: "plain_text", name: "STRIPE_PREVIOUS_PRICE_APEX_MONTHLY", text: billing.previousApexMonthlyPriceId },
            { type: "plain_text", name: "STRIPE_PREVIOUS_RELEASE_COUPON_ID", text: billing.previousReleaseCouponId },
            { type: "plain_text", name: "STRIPE_LEGACY_PRICE_STANDARD_MONTHLY", text: billing.legacyStandardMonthlyPriceIds },
            { type: "plain_text", name: "STRIPE_LEGACY_PRICE_PRO_MONTHLY", text: billing.legacyProMonthlyPriceIds },
            { type: "plain_text", name: "STRIPE_LEGACY_PRICE_APEX_MONTHLY", text: billing.legacyApexMonthlyPriceIds },
            { type: "plain_text", name: "STRIPE_INTRO_COUPON_ID", text: billing.releaseCouponId },
            { type: "plain_text", name: "STRIPE_LEGACY_RELEASE_COUPON_ID", text: billing.legacyReleaseCouponIds },
            { type: "plain_text", name: "STRIPE_PORTAL_CONFIGURATION_ID", text: billing.portalConfigurationId },
          ]
        : []),
      ...(cfg.geminiApiKey
        ? [
            { type: "ai", name: "AI" },
            { type: "plain_text", name: "INTAKE_GATEWAY", text: gateway.aiGatewayId },
            secret("GEMINI_API_KEY", cfg.geminiApiKey),
            ...(liveGatewayToken
              ? [
                  { type: "plain_text", name: "CLOUDFLARE_ACCOUNT_ID", text: accountId },
                  secret("AI_GATEWAY_TOKEN", liveGatewayToken),
                ]
              : []),
          ]
        : []),
      secret("BETTER_AUTH_SECRET", cfg.auth),
      secret("TAKA_VAPID_JWK", pushKey(process.env.TAKA_VAPID_JWK)),
      secret("TAKA_CRON_SECRET", cfg.cron),
      {
        type: "send_email",
        name: app.send_email[0].name,
        allowedSenderAddresses: [cfg.from],
      },
      ...(cfg.admins ? [secret("TAKA_ADMIN_EMAILS", cfg.admins)] : []),
    ],
  },
  accessApp ? [accessApp] : [],
);
const domain = new cf.WorkersCustomDomain(
  "web-domain",
  {
    accountId,
    service: web.name,
    hostname: cfg.hostname,
    zoneId,
    enabled: true,
  },
  { dependsOn: [live], protect: true },
);

const scheduler = worker(cron.name);
const scheduled = deploy(
  "cron",
  scheduler,
  {
    ...bundle("../../cron/dist/index.js"),
    compatibilityDate: cron.compatibility_date,
    bindings: [
      { type: "service", name: "WEB", service: web.name },
      { type: "plain_text", name: "TAKA_ORIGIN", text: origin },
      secret("TAKA_CRON_SECRET", cfg.cron),
    ],
  },
  [domain, live],
);
new cf.WorkersCronTrigger(
  "schedules",
  {
    accountId,
    scriptName: scheduler.name,
    schedules: cron.triggers.crons.map((cron: string) => ({ cron })),
  },
  { dependsOn: [scheduled] },
);
