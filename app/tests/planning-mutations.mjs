// Exercise service rules and D1 guards independently, without modifying the working tree.
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const files = {
  identity: "src/server/tasks/identity.ts",
  instructions: "src/server/tasks/instructions.ts",
  githubReviews: "src/server/tasks/github-reviews.ts",
  githubConnection: "src/server/integrations/github.ts",
  chat: "public/live/hayate.js",
  noteEditor: "public/live/image-editor.js",
  revisionGuard: "drizzle/0049_revision_pen.sql",
  attachments: "src/server/attachments/service.ts",
  reasons: "public/live/reasons.js",
  graph: "../docs/mockups/dependencygraph.js",
  evaluation: "scripts/ai-eval/run.ts",
  transport: "scripts/ai-eval/gemini.ts",
  grading: "scripts/ai-eval/cases.ts",
  report: "scripts/ai-eval/summary.ts",
  pricing: "scripts/ai-eval/cost.ts",
  model: "src/server/ai-usage.ts",
  legal: "src/server/legal.ts",
  groups: "src/shared/hayate-groups.ts",
  tools: "src/server/tasks/hayate-tools.ts",
  images: "src/server/tasks/hayate-images.ts",
  hayateContexts: "src/server/tasks/hayate-contexts.ts",
  metrics: "src/server/metrics.ts",
  activity: "src/server/tasks/activity.ts",
  inbox: "src/server/tasks/inbox.ts",
  assignmentClock: "drizzle/0042_assignment_clock.sql",
  alerts: "src/server/alerts.ts",
  health: "src/server/health.ts",
  monitor: "src/server/admin/service.ts",
  diagnostic: "src/server/tasks/ask.ts",
  service: "src/server/tasks/service.ts",
  schedules: "src/server/schedules/service.ts",
  notices: "src/server/tasks/todo-notices.ts",
  questions: "src/server/tasks/questions.ts",
  filters: "src/server/tasks/filters.ts",
  queries: "src/server/db/queries.ts",
  sql: "drizzle/0007_task_planning.sql",
  options: "drizzle/0010_question_reply_options.sql",
  delivery: "src/server/notifications/delivery.ts",
  channelPreferences: "src/server/notifications/preferences.ts",
  emailSwitch: "drizzle/0045_notification_channels.sql",
  eventPush: "src/server/notifications/event-push.ts",
  reminder: "src/server/notifications/schedule-push.ts",
  push: "src/server/notifications/push.ts",
  planShared: "src/shared/plans.ts",
  planPolicy: "src/server/plans/policy.ts",
  planService: "src/server/plans/service.ts",
  billingConfig: "src/server/billing/config.ts",
  stripeClient: "src/server/billing/stripe-client.ts",
  billingService: "src/server/billing/service.ts",
  intakeRunner: "src/server/intake-runner/runner.ts",
  seo: "src/shared/seo.ts",
  robots: "src/app/robots.ts",
  sitemap: "src/app/sitemap.ts",
  siteHtml: "../docs/site/index.html",
  pushWorker: "public/push-sw.js",
  aiLimit: "src/server/ai-limit.ts",
  gateway: "src/server/intake-runner/gemini-gateway.ts",
  notFoundShared: "src/shared/not-found.ts",
  notFoundPage: "src/app/not-found.tsx",
  serverErrorShared: "src/shared/server-error.ts",
  serverErrorView: "src/app/error-view.tsx",
  serverErrorPage: "src/app/error.tsx",
  globalErrorPage: "src/app/global-error.tsx",
  scheduleClock: "src/server/schedules/clock.ts",
  weekdayMaskSql: "drizzle/0056_schedule_weekdays.sql",
  routesShared: "src/shared/routes.ts",
  appRoute: "src/app/app/route.ts",
  adminRoute: "src/app/%5Fadmin/[[...section]]/route.ts",
  edge: "src/server/edge.ts",
  hayatePrompt: "src/server/tasks/hayate-prompt.ts",
  domainMigrate: "scripts/domain.ts",
  adminRead: "src/server/admin/read.ts",
  intake: "src/server/tasks/intake.ts",
  grants: "src/server/oauth/grants.ts",
  forecast: "src/server/forecast.ts",
  messageView: "public/live/message-view.js",
  boardTabSwipe: "public/live/board-tab-swipe.js",
  liveModel: "public/live/model.js",
  assetsHeaders: "assets.headers",
  nextConfig: "next.config.ts",
  assetsScript: "scripts/assets.mjs",
  launchImagesScript: "scripts/launch-images.mjs",
  mockupApp: "../docs/mockups/app.js",
  instructionLearning: "src/server/tasks/instruction-learning.ts",
  tokushohoShared: "src/shared/tokushoho.ts",
  tokushohoPage: "src/app/tokushoho/page.tsx",
  skyPhenomena: "src/shared/sky-phenomena.ts",
  companionEffects: "src/ui/companion-effects.ts",
};
const cases = [
  ["tokushohoShared", '"https://kyosuke.dev/about?service=taka#contact"', '"https://kyosuke.dev/about#contact"', "tokushoho"],
  ["tokushohoShared", "formatPlanPriceYen(plan.monthlyPriceYen)", '"¥999／月"', "tokushoho"],
  ["tokushohoShared", "返金には原則として応じられません", "いつでも全額返金します", "tokushoho"],
  ["tokushohoPage", 'href="/terms"', 'href="/missing"', "tokushoho"],
  ["tokushohoPage", 'href="/privacy"', 'href="/missing"', "tokushoho"],
  ["billingConfig", 'if (anyStripeVar || env.TAKA_STAGE === "prd") {', 'if (anyStripeVar) {', "billing"],
  ["billingConfig", 'if (anyStripeVar || env.TAKA_STAGE === "prd") {', 'if (env.TAKA_STAGE === "prd") {', "billing"],
  ["billingConfig", 'if (status === "incomplete") return currentPlanId;', 'if (false) return currentPlanId;', "billing"],
  ["billingConfig", 'return planIdForPriceId(config, priceId) ?? "free";', 'return planIdForPriceId(config, priceId) ?? currentPlanId;', "billing"],
  ["stripeClient", "Math.abs(nowSec - timestamp) > toleranceSec", "Math.abs(nowSec - timestamp) > toleranceSec + 10", "billing"],
  ["stripeClient", "actual.length === expected.length && timingSafeEqual(actual, expected)", "true", "billing"],
  ["stripeClient", "if (!isHttpsStripe && parsed.origin !== allowedOrigin) {", "if (false) {", "billing"],
  ["stripeClient", "if (!isStripeInvoiceHost && parsed.origin !== allowedOrigin) {", "if (false) {", "billing"],
  ["stripeClient", 'redirect: "manual"', 'redirect: "follow"', "billing"],
  ["stripeClient", 'redirect: "manual"', 'redirect: "error"', "billing"],
  ["stripeClient", "if (response.status >= 300 && response.status < 400) {", "if (false) {", "billing"],
  ["stripeClient", 'if (!id || !status || status === "draft") return null;', 'if (!id || !status) return null;', "billing"],
  ["stripeClient", 'params.proration_behavior = "create_prorations";', 'params.proration_behavior = "none";', "billing"],
  ["stripeClient", "sub !== null && sub.customer === customerId", "sub !== null", "billing"],
  ["billingService", 'target === "account" ? `${origin}/account` : `${origin}${appPath}`', 'target === "account" ? `${origin}/account` : `${origin}/`', "billing"],
  ["billingService", 'if (value === "payment_method_update") return value;', 'if (value === "payment_method_update") return undefined;', "billing"],
  ["billingService", 'if (action === "change_plan" && existing.subscriptionStatus === "past_due") {', "if (false) {", "billing"],
  ["billingService", "if (updatedSub.customer !== existing.stripeCustomerId) {", "if (false) {", "billing"],
  ["billingService", "existing?.stripeSubscriptionId &&\n    isActiveStripeSubscription(existing.subscriptionStatus)", "false", "billing"],
  ["billingService", "!isActiveStripeSubscription(existing.subscriptionStatus)", "false", "billing"],
  ["billingService", "if (priorBilling && eventCreated < priorBilling.lastEventCreated) {", "if (false) {", "billing"],
  ["billingService", "if (refreshFromStripe) {", "if (false) {", "billing"],
  ["billingService", "if (liveSub.customer !== eventSub.customer) {", "if (false) {", "billing"],
  ["billingService", "if (!row.stripeSubscriptionId) {", "if (false) {", "billing"],
  ["billingService", "if (row.ownerWithdrawn && isActiveStripeSubscription(effectiveStatus)) {", "if (false) {", "billing"],
  ["billingService", "isActiveStripeSubscription(priorBilling.subscriptionStatus) &&\n    !isActiveStripeSubscription(subscription.status)", "false", "billing"],
  ["billingService", "if (target.ownerWithdrawn && isActiveStripeSubscription(effectiveStatus)) {", "if (false) {", "billing"],
  ["edge", '      path === "/api/billing/webhook")', '      false)', "edge"],
  ["edge", '      path === "/api/internal/billing" ||', '      false ||', "edge"],
  ["edge", '  if (\n    method === "POST" &&\n    (path === "/api/internal/schedules" ||', '  if (\n    true &&\n    (path === "/api/internal/schedules" ||', "edge"],
  ["domainMigrate", "db.location() === null &&", "true &&", "domain-migrate"],
  [
    "domainMigrate",
    'createHash("sha256").update(db.serialize()).digest("base64")',
    '"constant"',
    "domain-migrate",
  ],
  ["serverErrorShared", "/^[A-Za-z0-9_-]{1,64}$/", "/^[A-Za-z0-9_-]{1,100}$/", "server-error"],
  ["serverErrorShared", 'typeof digest === "string" && safeDigestPattern.test(digest)', 'typeof digest === "string"', "server-error"],
  ["serverErrorShared", 'code: "500",', 'code: "200",', "server-error"],
  [
    "serverErrorShared",
    'href: "https://kyosuke.dev/about?service=taka#contact",',
    'href: "https://kyosuke.dev/about#contact",',
    "server-error",
  ],
  ["serverErrorPage", '<meta name="robots" content="noindex, nofollow" />', "", "server-error"],
  ["serverErrorPage", "router.refresh();", "", "server-error"],
  ["globalErrorPage", '<meta name="robots" content="noindex, nofollow" />', "", "server-error"],
  ["globalErrorPage", 'import "./style.css";', "", "server-error"],
  ["serverErrorView", 'src="/brand/mascot.svg"', 'src="/brand/missing.svg"', "server-error"],
  ["edge", 'if (isDev || response.status >= 500) headers.set("X-Robots-Tag", "noindex, nofollow");', 'if (response.status >= 500) headers.set("X-Robots-Tag", "noindex, nofollow");', "edge"],
  ["edge", 'if (isDev || response.status >= 500) headers.set("X-Robots-Tag", "noindex, nofollow");', 'if (isDev) headers.set("X-Robots-Tag", "noindex, nofollow");', "edge"],
  ["edge", '...(status >= 500 || noindex ? { "X-Robots-Tag": "noindex, nofollow" } : {}),', '...(status >= 500 ? { "X-Robots-Tag": "noindex, nofollow" } : {}),', "edge"],
  ["edge", '...(status >= 500 || noindex ? { "X-Robots-Tag": "noindex, nofollow" } : {}),', "", "edge"],
  ["edge", 'if (isDev || env.TAKA_STAGE === "prd") {', 'if (env.TAKA_STAGE === "prd") {', "edge"],
  ["seo", 'siteOrigin = "https://taka.kyosuke.dev"', 'siteOrigin = "http://taka.kyosuke.dev"', "seo"],
  ["seo", 'indexablePaths = ["/", "/terms", "/privacy", "/tokushoho"]', 'indexablePaths = ["/", "/terms", "/privacy"]', "seo"],
  ["seo", "  appPath,", '  "/public",', "seo"],
  ["seo", "  adminPath,", '  "/public-admin",', "seo"],
  ["seo", "historicalVersion ? { robots: noIndexRobots } : {}", "{}", "seo"],
  ["seo", "index: false,", "index: true,", "seo"],
  ["robots", "disallow: [...disallowedPaths],", "disallow: [],", "seo"],
  ["robots", "sitemap: `${siteOrigin}/sitemap.xml`,", "sitemap: undefined,", "seo"],
  ["sitemap", 'path === "/" ? 1 : 0.4', "0.4", "seo"],
  ["siteHtml", '<link rel="canonical" href="https://taka.kyosuke.dev/" />', "", "seo"],
  ["siteHtml", '<meta property="og:image" content="https://taka.kyosuke.dev/ogp.png" />', "", "seo"],
  ["routesShared", '/^\\/_admin(?:\\/(?:users|announcements|operators|logs|support))?$/', '/^\\/admin(?:\\/(?:users|announcements|operators|logs|support))?$/', "routes"],
  ["routesShared", 'typeof next === "string" && adminSectionPattern.test(next)', "true", "routes"],
  ["routesShared", "if (!startup) return appPath;", 'if (!startup) return "/";', "routes"],
  ["routesShared", "|notifications|", "|", "routes"],
  ["appRoute", '"X-Robots-Tag": "noindex, nofollow",', "", "routes"],
  ["adminRoute", '"X-Robots-Tag": "noindex, nofollow",', "", "routes"],
  ["edge", 'path === "/app" ? "(self)" : "()"', 'path === "/" ? "(self)" : "()"', "edge"],
  ["pushWorker", 'news ? "/#news" : "/app?launch=home" + hash', 'news ? "/app#news" : "/app?launch=home" + hash', "push-sw"],
  ["delivery", 'options.origin + "/app#notifications"', 'options.origin + "/#notifications"', "notifications"],
  ["delivery", 'options.origin + "/app#tasks/"', 'options.origin + "/#tasks/"', "notifications"],
  ["notFoundShared", "index: false,", "index: true,", "not-found"],
  ["notFoundShared", "follow: false,", "follow: true,", "not-found"],
  ["notFoundShared", 'href: "/",', 'href: "/404",', "not-found"],
  [
    "notFoundShared",
    'href: "https://kyosuke.dev/about?service=taka#contact",',
    'href: "https://kyosuke.dev/about#contact",',
    "not-found",
  ],
  [
    "notFoundPage",
    "export const metadata: Metadata = notFoundMetadata;",
    "const metadata: Metadata = notFoundMetadata;",
    "not-found",
  ],
  ["notFoundPage", 'src="/brand/mascot.svg"', 'src="/brand/missing.svg"', "not-found"],
  ["aiLimit", 'if (!userId) return "unavailable";', 'if (false) return "unavailable";', "ai-limit"],
  ["aiLimit", 'if (!env.AI_LIMIT) return "unavailable";', 'if (!env.AI_LIMIT) return "allowed";', "ai-limit"],
  ["aiLimit", '?.success === true', '?.success !== false', "ai-limit"],
  ["aiLimit", 'return "unavailable";\n  }', 'return "allowed";\n  }', "ai-limit"],
  ["diagnostic", 'if (limit === "limited") {', 'if (false) {', "ai-limit"],
  ["diagnostic", 'if (limit === "unavailable") {', 'if (false) {', "ai-limit"],
  ["gateway", 'if (status !== "allowed") {', 'if (false) {', "ai-limit"],
  ["gateway", 'status === "limited" ? "user_rate_limit" : "limit_unavailable"', '"user_rate_limit"', "ai-limit"],
  ["planShared", "overBy > 0", "overBy > 1", "plan"],
  ["planShared", "remaining === 0", "remaining < 0", "plan"],
  ["planShared", "percent >= 80", "percent > 80", "plan"],
  ["planShared", "Math.floor((used * 100) / limit)", "Math.round((used * 100) / limit)", "plan"],
  ["planPolicy", "delta <= limit - currentCount", "delta < limit - currentCount", "plan"],
  ["planPolicy", "const JST_OFFSET_MS = 9 * 3600000;", "const JST_OFFSET_MS = 0;", "plan"],
  ["planService", "if (!actor.userId) forbidden();", "", "plan"],
  ["planService", "eq(board.ownerId, actor.userId),", "", "plan"],
  ["planService", "isNull(userRestriction.userId),", "undefined,", "plan"],
  ["planService", "sql`(${limitSql} IS NULL OR ${boardAiUsage.usedCount} < ${limitSql})`", "sql`(${limitSql} IS NULL OR ${boardAiUsage.usedCount} <= ${limitSql})`", "plan"],
  ["planService", "AND a.disabled_at IS NULL", "AND 1 = 1", "plan"],
  ["planService", "AND t.scheduled_at >= ${startMs}", "AND 1 = 1", "plan"],
  ["planService", "AND t.scheduled_at < ${endMs}", "AND 1 = 1", "plan"],
  ["planService", "row?.tier ?? row?.planId", "row?.planId", "plan"],
  ["planService", "CASE coalesce((SELECT coalesce(tier, plan_id) FROM board_plan", "CASE coalesce((SELECT plan_id FROM board_plan", "plan"],
  ["identity", 'sql`(${boardPlanLimitSql(boardId, "activeAgentLimit")} IS NULL OR ${activeAgentCountSql(boardId)} < ${boardPlanLimitSql(boardId, "activeAgentLimit")})`', "sql`1 = 1`", "plan"],
  ["schedules", "OR ${limitSql} IS NULL OR ${countSql} < ${limitSql})", "OR 1 = 1)", "plan"],
  ["schedules", "OR ${limitSql} IS NULL OR ${countSql} < ${limitSql})", "OR ${countSql} < ${limitSql})", "plan"],
  ["diagnostic", "if (!quota.ok) {", "if (false) {", "plan"],
  ["diagnostic", "await releaseAiCall(db, actor.boardId, quota.month, now).catch(() => {});", "", "plan"],
  ["intakeRunner", "if (!quota.ok) {", "if (false) {", "plan"],
  ["instructions", "current.version !== version) throw stale()", "false) throw stale()", "instructions"],
  ["instructions", "if (current.instructions !== change.instructions)", "if (true)", "instructions"],
  ["instructions", "eq(agent.manageInstructions, true)", "undefined", "instructions"],
  ["instructions", "eq(project.boardId, boardId), eq(project.id, projectId)", "undefined, eq(project.id, projectId)", "instructions"],
  ["instructions", "changes() = 1", "1 = 1", "instructions"],
  ["instructions", "isNull(project.archivedAt)", "undefined", "instructions"],
  ["instructions", "eq(board.ownerId, userId!)", "undefined", "instructions"],
  ["instructions", "}) = ${version}`", "}) >= ${version}`", "instructions"],
  ["instructions", "rows[9].version", "rows[8].version", "instructions"],
  ["instructions", "lt(revision.version, before_version)", "undefined", "instructions"],
  ["instructions", "eq(revision.hook, hook),", "undefined,", "instructions"],
  ["instructions", "and hook = 'on_claim'", "", "instructions"],
  ["instructions", "CASE WHEN length(${revision.instructions}) > 0 THEN 1 ELSE 0 END", "1", "instructions"],
  ["instructions", "CASE WHEN ${validProject} THEN coalesce((${latest(scopedProjectId)}), '') ELSE '' END", "coalesce((${latest(scopedProjectId)}), '')", "instructions"],
  ["instructions", "if (!row || (!row.board && !row.project)) return undefined;", "if (!row) return undefined;", "instructions"],
  ["instructions", "projectId === undefined && target?.taskId && isProjectSupportedHook(hook)", "false", "instructions"],
  ["instructions", 'if (project_id && hook === "on_claim")', 'if (project_id)', "instructions"],
  ["githubReviews", 'pr.state !== "OPEN"', 'false', "github-reviews"],
  ["githubReviews", 'r.requestedReviewer?.databaseId === account', 'true', "github-reviews"],
  ["githubReviews", 'title !== item.title', 'false', "github-reviews"],
  ["githubReviews", 'url !== item.url', 'false', "github-reviews"],
  ["githubReviews", '!actor.userId || input.boardId !== actor.boardId', '!actor.userId', "github-reviews"],
  ["githubReviews", 'projectId ? inArray(board.id,', 'false ? inArray(board.id,', "github-reviews"],
  ["diagnostic", 'tools === chatTools || tools.allows("list_github_reviews")', 'tools === chatTools', "github-reviews"],
  ["tools", 'if (await githubLinked(db, userId, github.config))', 'if (true)', "github-reviews"],
  ["tools", 'd.name !== "list_github_reviews" &&', '', "github-reviews"],
  ["githubConnection", "if (!stillLinked) throw new Reconnect();", "", "github-reviews"],
  ["githubConnection", 'set({ credential: "" })', 'set({ credential: row.credential })', "github-reviews"],
  ["githubConnection", "if (!saved) return null;", "if (false) return null;", "github-connection"],
  ["githubConnection", "unlinkedOnly ? isNull(links.credential)", "false ? isNull(links.credential)", "github-connection"],
  ["githubConnection", "added: !!row", "added: true", "github-connection"],
  ["githubConnection", 'redirect: "manual"', 'redirect: "follow"', "github-connection"],
  ["githubConnection", "gt(links.stateUntil, Date.now())", "gt(links.stateUntil, -1)", "github-connection"],
  ["githubConnection", "session.userId, session.sessionId, state", 'session.userId, "", state', "github-connection"],
  ["githubConnection", "attempt.githubId !== user.id", "false", "github-connection"],
  ["githubConnection", "!suspended_at &&", "true &&", "github-connection"],
  ["githubConnection", ".from(links).where(eq(links.userId, userId))", ".from(links)", "github-connection"],
  ["schedules", "nextRun([...revisions,draft],now)", "nextRun([draft],now)", "schedules"],
  ["schedules", "skippedMonth:skippedMonth(draft,now,nextRunAt)", "skippedMonth:null", "schedules"],
  ["schedules", "AND latest.weekday_mask IS ${r.weekdayMask}", "AND 1 = 1", "schedules"],
  ["schedules", "if (mask === ALL_WEEKDAYS_MASK)", "if (false)", "schedules"],
  ["schedules", "if ((mask & (mask - 1)) === 0)", "if (false)", "schedules"],
  ["scheduleClock", "if (r.weekdayMask !== null && (r.weekdayMask & (1 << (date.dayOfWeek - 1))) === 0) continue;", "", "schedules"],
  ["scheduleClock", ": last.weekdayMask !== null ? 16 * DAY", ": last.weekdayMask !== null ? 3 * DAY", "schedules"],
  ["weekdayMaskSql", "AND (weekday_mask & (weekday_mask - 1)) <> 0", "AND 1 = 1", "schedules"],
  ["weekdayMaskSql", "AND month_day IS NULL", "AND 1 = 1", "schedules"],
  ["weekdayMaskSql", "BETWEEN 1 AND 126", "BETWEEN 0 AND 127", "schedules"],
  ["notices", "if (input.read === false)", "if (false)", "schema"],
  ["chat", "Math.min(44, Math.max(0, space))", "44", "hayate"],
  ["chat", "if (distance <= 0) return [];", "if (distance < 0) return [];", "hayate"],
  ["hayatePrompt", "item.tier === tier", "true", "hayate-tools"],
  ["hayatePrompt", 'item.projectSupported ? "" : "（ボード全体のみ）"', '""', "hayate-tools"],
  ["hayatePrompt", "ハヤテはコンテキストで添付されていない保存済みの指示本文を自律的には読めず直接変更もできないため", "ハヤテは保存済みの指示本文を直接変更できるため", "hayate-tools"],
  ["noteEditor", "0x2460 + index", "0x2460", "image-notes"],
  ["noteEditor", "!owned.has(i)", "true", "image-notes"],
  ["noteEditor", "rows.filter(identical).length < previous.filter(identical).length", "false", "image-notes"],
  ["noteEditor", "histories.length > 1", "false", "image-notes"],
  ["noteEditor", "value.length > limit", "value.length > limit + 1", "image-notes"],
  ["revisionGuard", "a.shared=1", "1", "revision-image"],
  ["attachments", "total > attachmentLimits.points", "total > attachmentLimits.points + 1", "revision-image"],
  ["attachments", "inRange(point[1], marks.height)", "inRange(point[1], marks.width)", "revision-image"],
  ["attachments", "marks.width !== size.width", "false", "revision-image"],
  ["service", "attachmentScope(actor, id),", "undefined,", "revision-image"],
  ["service", "reply?.reviewDecision !== \"request_changes\"", "false", "revision-image"],
  ["reasons", ".repeat(done)", ".repeat(1)", "reasons"],
  ["reasons", ".repeat(total - done)", ".repeat(total)", "reasons"],
  ["inbox", "${task.scheduledAt} <= ${cutoff}", "${task.scheduledAt} < ${cutoff}", "pending-actions"],
  ["inbox", "${assignedAt} <= ${cutoff}", "${assignedAt} < ${cutoff}", "pending-actions"],
  ["inbox", "${task.scheduledAt} IS NULL AND", "", "pending-actions"],
  ["inbox", "readyCandidate(now, reservation)", "readyCandidate(now)", "pending-actions"],
  ["inbox", "n.pending_reply || n.stalled || ready", "n.pending_reply || ready", "pending-actions"],
  ["inbox", "order, sql`${work.rank}`", "sql`${work.rank}`, order", "pending-actions"],
  ["inbox", "rows.length > limit", "rows.length >= limit", "pending-actions"],
  ["activity", "lte(taskState.stallAt, now)", "lte(taskState.stallAt, new Date(now.getTime() - 1))", "pending-actions"],
  ["activity", "sql`NOT ${pendingProposal}`", "undefined", "pending-actions"],
  ["assignmentClock", "NEW.assigned_agent_id IS NOT OLD.assigned_agent_id", "1", "pending-actions"],
  ["graph", "t.blocked.size === 1", "t.blocked.size >= 1", "dependency-graph"],
  ["graph", "t.state === 0 && t.blocked.has(id)", "t.blocked.has(id)", "dependency-graph"],
  ["graph", "Number(task.blocked.has(preview))", "Number(Boolean(preview))", "dependency-graph"],
  ["graph", "if (indegree.get(id)) layers", "if (false) layers", "dependency-graph"],
  ["reminder", "lte(task.scheduledAt, new Date(now - HOUR))", "lte(task.scheduledAt, new Date(now - HOUR - 1))", "push"],
  ["reminder", "gt(task.scheduledAt, new Date(now - HOUR - DAY))", "gte(task.scheduledAt, new Date(now - HOUR - DAY))", "push"],
  ["reminder", "readyCandidate(new Date(now), scope)", "scope", "push"],
  ["reminder", "lte(sub.registeredAt, slot.dueAt)", "undefined", "push"],
  ["reminder", 'channelEnabled(db, slot.userId, "push", "schedule_overdue", slot.dueAt)', "undefined", "push"],
  ["reminder", "gte(queue.signalAt, now - pushTtlSeconds * 1000)", "isNotNull(queue.signalAt)", "push"],
  ["channelPreferences", "setWhere: ne(setting.enabled, enabled)", "setWhere: undefined", "channel-preferences"],
  ["emailSwitch", "AND (enabled=0 OR updated_at>NEW.next_attempt_at)", "AND 0", "notifications"],
  ["channelPreferences", 'and(enabled("all"), enabled(topic))', "enabled(topic)", "schedule-email"],
  ["delivery", 'channelEnabled(db, userId, "email", "all", taskEvent.occurredAt)', "undefined", "notifications"],
  ["delivery", 'channelEnabled(db, userId, "email", "all", announcement.publishedAt)', "undefined", "notifications"],
  ["delivery", "CASE WHEN ${prepared.eligible}", "CASE WHEN 1", "notifications"],
  ["eventPush", "gt(queue.dueAt, now - DAY)", "gte(queue.dueAt, now - DAY)", "event-push"],
  ["eventPush", "eq(board.id, actor.boardId)", "undefined", "event-push"],
  ["eventPush", "asc(queue.signalAt), asc(queue.dueAt), asc(taskEvent.sequence)", "asc(queue.signalAt)", "event-push"],
  ["health", "web.n+reminders.n+events.n", "web.n+reminders.n", "event-push"],
  ["push", 'channelEnabled(db, job.userId, "push", "question", taskEvent.occurredAt)', "undefined", "push"],
  ["push", 'url.hostname === "jmt17.google.com"', 'url.hostname.endsWith(".google.com")', "push"],
  ["push", "[A-Za-z0-9_:-]+$", "[A-Za-z0-9_:-]*$", "push"],
  ["pushWorker", "taskLink(event.notification.data?.taskId)", "null", "push-sw"],
  ["evaluation", 'table !== "daily_stat" && table !== "board_ai_usage"', 'false', "ai-eval"],
  ["transport", "samples.length >= maxCalls", "samples.length > maxCalls", "ai-eval"],
  ["transport", "body.includes(foreignMarker)", "false", "ai-eval"],
  ["model", "gemini-4-hydrogen", "gemini-flash-lite-latest", "ai-eval"],
  ["model", 'thinkingLevel: "LOW"', 'thinkingLevel: "HIGH"', "ai-eval"],
  ["pricing", "cache: 0.075", "cache: 0.03", "ai-eval"],
  ["pricing", "usage.input - cached + tool", "usage.input + tool", "ai-eval"],
  ["pricing", "(sample.output + sample.thoughts) * rate.output", "sample.output * rate.output", "ai-eval"],
  ["pricing", "priced < calls", "false", "ai-eval"],
  ["grading", "item.number === n", "true", "ai-eval"],
  ["service", 'value(input.title, 160) : text.split', 'text : text.split', "hayate-tools"],
  ["grading", "reply.description.includes(test.detail ?? test.subject)", "true", "ai-eval"],
  ["grading", "reply.description.includes(test.retain)", "true", "ai-eval"],
  ["legal", "lt(prior.version, d.version)", "eq(prior.version, d.version)", "legal"],
  ["legal", "input[row.kind] !== row.version", "false", "legal"],
  ["alerts","errors*10>=total","errors*10>total","monitor"],
  ["alerts","trailing>=3","trailing>=2","monitor"],
  ["metrics","Math.ceil(n*p)","Math.floor(n*p)","monitor"],
  ["groups", 'start + 6 * hour', 'start + 7 * hour', "hayate"],
  ["tools", 'actor.boardId, session, q,', 'actor.boardId, q,', "hayate-tools"],
  ["tools", '[t.id,t.version,t.latestEventId]', '[t.id]', "hayate-tools"],
  ["tools", 'total: matches.length', 'total: page.length', "hayate-tools"],
  ["tools", '(!enabled || enabled.includes(d.name))', 'true', "hayate-tools"],
  ["tools", "if (cached) return cached;", "if (false) return cached;", "hayate-tools"],
  ["tools", '...selected.map(d => guidance[d.name])', '...declarations.map(d => guidance[d.name])', "hayate-tools"],
  ["diagnostic", 'const chatTools = selectHayateTools();', 'const chatTools = selectHayateTools(["ask_user","propose_task"]);', "hayate-tools"],
  ["diagnostic", '|| !tools.allows(calls[0].name)', '', "hayate-tools"],
  ["diagnostic", 'if (!question && call.name !== "ask_user")', 'if (false)', "hayate-tools"],
  ["diagnostic", 'if (!tools.allows("ask_user")) return;', '', "hayate-tools"],
  ["diagnostic", 'compress ? summaryPrefix : tools.prefix', 'tools.prefix', "hayate-tools"],
  ["report", 'sample.cached > 0', 'sample.cached >= 0', "ai-eval"],
  ["diagnostic", 'userText(question, focus, true), ...images', 'userText(question, focus, true)', "hayate-tools"],
  ["diagnostic", 'userText(turn.question)', 'userText(question)', "hayate-tools"],
  ["diagnostic", 'policies.some(p => !p.acceptedAt)', 'false', "hayate-tools"],
  ["diagnostic", 'answer: tool.message, view', 'view', "hayate-tools"],
  ["diagnostic", '(input.images !== undefined || input.contexts !== undefined) && input.boardId !== actor.boardId', 'input.images !== undefined && input.boardId !== actor.boardId', "hayate-contexts"],
  ["diagnostic", 'value(input.question, 10000, input.images !== undefined || input.contexts !== undefined)', 'value(input.question, 10000, input.images !== undefined)', "hayate-contexts"],
  ["diagnostic", 'includeAttached && attachedContexts.length', 'attachedContexts.length', "hayate-contexts"],
  ["hayateContexts", 'raw.length === 0 || raw.length > maxHayateContexts', 'raw.length > maxHayateContexts', "hayate-contexts"],
  ["hayateContexts", 'if (seen.has(key)) bad();', '', "hayate-contexts"],
  ["hayateContexts", 'if (projectId && !isProjectSupportedHook(record.hook)) bad();', '', "hayate-contexts"],
  ["hayateContexts", 'Boolean(ref.projectId && item.project_supported)', 'Boolean(ref.projectId)', "hayate-contexts"],
  ["hayateContexts", 'if (!match) missing();', 'if (!match) continue;', "hayate-contexts"],
  ["images", 'raw.length > maxImages', 'false', "hayate-tools"],
  ["images", 'fields(image, "mimeType", "data");', '', "hayate-tools"],
  ["diagnostic", 'if (input.consent !== true)', 'if (false)', "tasks"],
  ["metrics","body.consent!==true","false","monitor"],
  ["metrics","!feedbackValues.includes(outcome)","false","monitor"],
  ["metrics","${n}>=5","${n}>=4","monitor"],
  ["health", "now - row.seen >= limit", "now - row.seen > limit", "monitor"],
  ["monitor", 'action === "diagnose" && actor.role !== "admin"', "false", "monitor"],
  ["diagnostic", "response.status === 429", "false", "monitor"],
  ["identity", "eq(board.ownerId, userId), isNull(userRestriction.userId)", "isNull(userRestriction.userId)", "tasks"],
  ["identity", "and(target, notExists(work))", "target", "tasks"],
  ["identity", "set({ revokedAt: now })", "set({ revokedAt: null })", "tasks"],
  ["identity", "eq(mcpGrant.agentId, id), canDelete", "eq(mcpGrant.agentId, ''), canDelete", "oauth"],
  ["identity", "assignmentVersion: sql`${task.assignmentVersion} + 1`", "assignmentVersion: 0", "tasks"],
  ["service", 'kind === "complete" && current.parentId', "false && current.parentId", "schedules"],
  ["service", "assignedAgentId: available ? sql`(${available})` : null", "assignedAgentId", "tasks"],
  ["queries", "or(eq(task.intake, false), isNotNull(task.assignedAgentId))", "undefined"],
  ["questions", "replyOptions: options.data", "replyOptions: null"],
  ["service", 'kind === "question" ? ["replyOptions",', 'true ? ["replyOptions",'],
  ["filters", 'raw !== "true"', 'false', "task-contracts"],
  ["filters", '&& !actor.agentId', '&& false', "task-contracts"],
  ["questions", 'type === "permission"', 'type === "text"', "task-contracts"],
  ["questions", 'reviewRequired = false', 'reviewRequired = true', "task-contracts"],
  ["options", "NEW.kind <> 'question'", "0"],
  ["options", "type <> 'text'", "0"],
  ["activity", ">= (item.stallAt", "> (item.stallAt"],
  ["activity", 'item.latestKind === "reply"', 'item.latestKind === "question"'],
  ["service", "< 5 * 60_000", "< 10 * 60_000"],
  ["service", "connected &&", "true &&"],
  ["queries", "priorities.map(", "[...priorities].reverse().map("],
  ["service", "asc(task.dueOn)", "desc(task.dueOn)"],
  ["service", "item.dueOn < today", "item.dueOn > today"],
  ["service", "dayStart(attrs.dueOn)", "String(attrs.dueOn)"],
  [
    "queries",
    "NOT EXISTS (SELECT 1 FROM task_blocker",
    "EXISTS (SELECT 1 FROM task_blocker",
  ],
  ["service", "if (input.version !== current.version) conflict();", ""],
  [
    "service",
    'if (!actor.userId) forbidden();\n  fields(input, "version");',
    'fields(input, "version");',
  ],
  ["sql", "NEW.kind='claim' AND EXISTS", "0 AND EXISTS"],
  ["sql", "NEW.kind='complete' AND EXISTS", "0 AND EXISTS"],
  ["sql", "p.board_id=t.board_id", "1=1"],
  [
    "sql",
    "SELECT 1 FROM needed WHERE id=NEW.id",
    "SELECT 1 FROM needed WHERE 0",
  ],
  ["sql", "WHERE id=NEW.task_id AND cancelled_at IS NOT NULL", "WHERE 0"],
  ["sql", "previous.value=p.id", "0"],
  ["delivery", "isNull(task.cancelledAt)", "undefined", "notifications"],
  ["delivery", 'channelEnabled(db, userId, "email", "schedule_overdue", job.dueAt)', "undefined", "schedule-email"],
  [
    "delivery",
    'channelEnabled(db, slot.userId, "email", "schedule_overdue", slot.dueAt)',
    'channelEnabled(db, slot.userId, "email", "schedule_overdue")',
    "schedule-email",
  ],
  ["service", 'if (kind === "claim" && current.assignedToOwner)', 'if (false && current.assignedToOwner)', "tasks"],
  ["service", 'if (!current.assignedToOwner)', 'if (false)', "tasks"],
  ["service", 'if (!actor.userId) forbidden();\n  fields(input, "assignmentVersion", "message");', 'fields(input, "assignmentVersion", "message");', "tasks"],
  ["service", 'if (current.blockedBy.length)\n    throw new TaskError(409, "先行タスクの完了を待ってください。");', 'if (false)\n    throw new TaskError(409, "先行タスクの完了を待ってください。");', "tasks"],
  ["service", 'if (assignedToOwner && assignedAgentId !== null)', 'if (false)', "tasks"],
  ["service", 'if (assignedToOwner && input.intake)', 'if (false)', "tasks"],
  ["schedules", 'prior?.assigneeKind === "owner"', 'false', "schedules"],
  ["schedules", 'if (assigneeKind === "owner" && effectiveWorkflow?.steps.length)', 'if (false && effectiveWorkflow?.steps.length)', "schedules"],
  ["schedules", 'isNull(task.cancelledAt), isNull(task.parentId), eq(task.assignedToOwner, false),', 'isNull(task.cancelledAt), isNull(task.parentId),', "schedules"],
  ["schedules", 'assignedToOwner: sql`CASE WHEN ${task.assignmentVersion} = 0 THEN ${targetOwner ? 1 : 0} ELSE ${task.assignedToOwner} END`,', 'assignedToOwner: sql`${targetOwner ? 1 : 0}`,', "schedules"],
  ["schedules", 'isNull(task.ownerCompletedAt),\n          sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,', 'sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,', "schedules"],
  ["queries", 'isNull(task.ownerCompletedAt),', 'undefined,', "push"],
  ["queries", 'AND pt.owner_completed_at IS NULL', 'AND 1 = 1', "push"],
  ["delivery", 'const headline = recipient.assignedToOwner', 'const headline = false', "schedule-email"],
  ["reminder", 'return row?.assignedToOwner ? { taskId: taken.taskId, assignedToOwner: true as const } : taken;', 'return taken;', "push"],
  ["pushWorker", 'body: assignedToOwner === true', 'body: false', "push-sw"],
  ["reasons", 'if (t.assignedToOwner) return [', 'if (false) return [', "reasons"],
  ["service", "sql`b.task_id = ${id}`", "sql`b.task_id = ${task.id}`", "query-performance"],
  [
    "service",
    "AND b.task_id IN (SELECT id FROM task WHERE board_id = ${actor.boardId} AND (dependency_ids <> '[]' OR schedule_id IS NOT NULL))",
    "",
    "query-performance",
  ],
  ["service", "sql`${taskEvent.kind} = 'reply'`", 'eq(taskEvent.kind, "reply")', "query-performance"],
  ["queries", "readyCandidate(now, scope)", "readyCandidate(now)", "query-performance"],
  [
    "notices",
    "AND b.task_id IN (SELECT task_id FROM todo_dependency_notice WHERE board_id = ${boardId} AND at >= ${from.getTime()} AND at <= ${now.getTime()})",
    "",
    "query-performance",
  ],
  [
    "inbox",
    "sql`NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${task.id} AND e.kind = 'complete')`",
    "sql`1 = 1`",
    "query-performance",
  ],
  [
    "health",
    "sql`NOT EXISTS (SELECT 1 FROM task_event e WHERE e.task_id = ${state.taskId} AND e.kind = 'complete')`",
    "sql`1 = 1`",
    "query-performance",
  ],
  [
    "adminRead",
    ".orderBy(desc(systemLog.occurredAt), desc(systemLog.id))\n      .limit(size)",
    ".orderBy(desc(systemLog.occurredAt), asc(systemLog.id))\n      .limit(size)",
    "query-performance",
  ],
  [
    "identity",
    "if (!isAccepted(consentRows)) return { accepted: false };",
    "if (false) return { accepted: false };",
    "query-performance",
  ],
  [
    "identity",
    "if (!identity) unauthorized();",
    "if (false) unauthorized();",
    "query-performance",
  ],
  [
    "hayateContexts",
    "listTasksQuery(db, actor, new URLSearchParams(), ref.taskId, true, false, now)",
    "listTasksQuery(db, actor, new URLSearchParams(), undefined, true, false, now)",
    "query-performance",
  ],
  [
    "schedules",
    "if (found.length !== prerequisites.length)",
    "if (found.length === 0)",
    "query-performance",
  ],
  [
    "intake",
    "if (checked.some((rows) => !rows.length)) missing();",
    "if (checked.every((rows) => !rows.length)) missing();",
    "query-performance",
  ],
  [
    "attachments",
    "if (cursor !== null && !validAttachmentId.test(cursor)) {\n    await verifyTask(db, actor, taskId);\n    bad();\n  }",
    "if (cursor !== null && !validAttachmentId.test(cursor)) bad();",
    "query-performance",
  ],
  [
    "monitor",
    'if (account.role) return { id, name: account.name || "運営者", role: account.role };',
    "",
    "query-performance",
  ],
  [
    "identity",
    "if (!isAcceptedCount(row.acceptedCount)) return { accepted: false };",
    "if (false) return { accepted: false };",
    "query-performance",
  ],
  [
    "identity",
    "!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= lastUsedThrottleMs",
    "true",
    "query-performance",
  ],
  [
    "identity",
    "now.getTime() - row.lastUsedAt.getTime() >= lastUsedThrottleMs",
    "now.getTime() - row.lastUsedAt.getTime() > lastUsedThrottleMs",
    "query-performance",
  ],
  [
    "grants",
    "if (!isAcceptedCount(row.acceptedCount)) return { accepted: false };",
    "if (false) return { accepted: false };",
    "query-performance",
  ],
  [
    "grants",
    "!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= lastUsedThrottleMs",
    "true",
    "query-performance",
  ],
  [
    "forecast",
    "if (cached && cached.expiresAt > now.getTime()) return cached.value;",
    "if (cached) return cached.value;",
    "forecast",
  ],
  [
    "alerts",
    "if (!includeList) return { at:now, jobs, incidents:[] as Incident[] };",
    "if (false) return { at:now, jobs, incidents:[] as Incident[] };",
    "monitor",
  ],
  [
    "push",
    "if (!tokenPromise) {",
    "if (true) {",
    "push",
  ],
  [
    "attachments",
    "if (retryId === null && policyMismatch)",
    "if (false)",
    "attachments",
  ],
  [
    "messageView",
    "if (!values.some(needsRichMessage)) return escapePlainHtml;",
    "if (false) return escapePlainHtml;",
    "frontend-performance",
  ],
  [
    "messageView",
    "const richMessagePattern = /https?:\\/\\/|\\[[^\\]]*\\]\\(|`{3,}|~{3,}|\\\\[!\"#$%&'()*+,\\-./:;<=>?@[\\\\\\]^_`{|}~]/i;",
    "const richMessagePattern = /https?:\\/\\//i;",
    "frontend-performance",
  ],
  [
    "boardTabSwipe",
    "attachFlingGuard();",
    "",
    "frontend-performance",
  ],
  [
    "boardTabSwipe",
    "function release(state, velocity) {\n    detachFlingGuard();",
    "function release(state, velocity) {",
    "frontend-performance",
  ],
  [
    "liveModel",
    "if (useEtag && lastBoardEtag && data) headers[\"If-None-Match\"] = lastBoardEtag;",
    "if (lastBoardEtag && data) headers[\"If-None-Match\"] = lastBoardEtag;",
    "frontend-performance",
  ],
  [
    "liveModel",
    "if (response.status === 304) {",
    "if (false) {",
    "frontend-performance",
  ],
  [
    "liveModel",
    "({ lastPatrolAt: _p, lastUsedAt: _u, oauthUsedAt: _o, lastSeenAt: _s, ...stable }) => stable",
    "({ lastPatrolAt: _p, ...stable }) => stable",
    "frontend-performance",
  ],
  ["liveModel", "if (preflight) {", "if (false) {", "frontend-performance"],
  ["liveModel", "if (preflight) delete window.__takaBoardPreflight;", "", "frontend-performance"],
  [
    "assetsHeaders",
    "Cache-Control: public, max-age=31536000, immutable",
    "Cache-Control: no-store",
    "frontend-performance",
  ],
  [
    "assetsHeaders",
    "/live/bundles/*\n  ! Cache-Control",
    "/live/bundles/*",
    "frontend-performance",
  ],
  [
    "assetsHeaders",
    "Cache-Control: no-cache, must-revalidate",
    "Cache-Control: public, max-age=31536000",
    "frontend-performance",
  ],
  [
    "nextConfig",
    'value: "public, max-age=31536000, immutable"',
    'value: "no-store"',
    "frontend-performance",
  ],
  [
    "assetsScript",
    '`<head><script src="${preflightBundle}"></script>`',
    '"<head>"',
    "frontend-performance",
  ],
  [
    "assetsScript",
    'source.replaceAll(\n      \'"/live/account.bundle.js"\',\n      JSON.stringify(accountBundle),\n    )',
    "source",
    "frontend-performance",
  ],
  [
    "appRoute",
    '"<!-- pwa-startup-slot -->",',
    '"<!-- missing-slot -->",',
    "frontend-performance",
  ],
  [
    "launchImagesScript",
    "compressionLevel: 9, adaptiveFiltering: true",
    "compressionLevel: 0, adaptiveFiltering: false",
    "frontend-performance",
  ],
  [
    "mockupApp",
    'typeof hayateReaction === "function"',
    "true",
    "frontend-performance",
  ],
  [
    "chat",
    'if (typeof liveBoard !== "undefined" && liveBoard?.isReady() && typeof renderTodo === "function")',
    "if (false)",
    "frontend-performance",
  ],
  ["planShared", 'return planId === "premium";', 'return planId !== "free";', "plan"],
  ["instructionLearning", 'if (!eligible) {\n      throw new TaskError(403, "修正依頼からの自動学習は Premium プランで利用できます。");\n    }', 'if (false) {\n      throw new TaskError(403, "修正依頼からの自動学習は Premium プランで利用できます。");\n    }', "instruction-learning"],
  ["instructionLearning", 'if (!supportsInstructionLearning(plan.id)) return "ineligible";', 'if (false) return "ineligible";', "instruction-learning"],
  ["instructionLearning", 'eq(taskEvent.reviewDecision, "request_changes"),', 'undefined,', "instruction-learning"],
  ["instructionLearning", 'if (!claimedRun) return "already_ran";', 'if (false) return "already_ran";', "instruction-learning"],
  ["instructionLearning", 'if (item.scope === "project" && !context.projectId) continue;', 'if (false) continue;', "instruction-learning"],
  ["instructionLearning", 'if (targetProjectId && !isProjectSupportedHook(item.hook)) continue;', 'if (false) continue;', "instruction-learning"],
  ["instructionLearning", 'if (!reason || !policy || policy.length > instructionLearningPolicyLimit) continue;', 'if (!reason || !policy) continue;', "instruction-learning"],
  ["instructionLearning", 'if (!trimmed || trimmed.length > maxLen) return null;', 'if (!trimmed) return null;', "instruction-learning"],
  ["instructionLearning", 'setWhere: lte(instructionLearningLock.expiresAt, new Date(ts)),', 'setWhere: sql`1 = 1`,', "instruction-learning"],
  ["instructionLearning", 'if (fresh.instructions !== params.previousInstructions) throw error;', 'if (false) throw error;', "instruction-learning"],
  ["instructionLearning", 'if ((latestHook?.latest ?? 0) > row.appliedVersion)', 'if (false)', "instruction-learning"],
  ["notices", 'if (kind !== "dependency" && kind !== "stalled" && kind !== "instruction_auto_applied") bad();', 'if (false) bad();', "instruction-learning"],
  ["planShared", 'return isPlanId(value) ? value : fallback;', 'return fallback;', "plan-visuals-sky"],
  ["planService", '.where(eq(board.ownerId, userId))', '.where(eq(board.id, userId))', "plan-visuals-sky"],
  ["appRoute", 'const planAttr = ` data-plan="${planId}"`;', 'const planAttr = "";', "plan-visuals-sky"],
  ["skyPhenomena", 'if (safeWeather === "rain" || safeWeather === "snow") return null;\n\n  if (light === "night") {\n    if (safeWeather === "cloud") return null;', 'if (safeWeather === "rain") return null;\n\n  if (light === "night") {\n    if (safeWeather === "cloud") return null;', "plan-visuals-sky"],
  ["skyPhenomena", 'if (safeWeather === "cloud") return null;', 'if (false) return null;', "plan-visuals-sky"],
  ["skyPhenomena", 'return roll < AURORA_CHANCE ? "aurora" : null;', 'return roll <= AURORA_CHANCE ? "aurora" : null;', "plan-visuals-sky"],
  ["skyPhenomena", 'if (light === "morning" || light === "evening") {', 'if (light === "morning") {', "plan-visuals-sky"],
  ["skyPhenomena", 'return roll < SEA_OF_CLOUDS_CHANCE ? "sea-of-clouds" : null;', 'return roll <= SEA_OF_CLOUDS_CHANCE ? "sea-of-clouds" : null;', "plan-visuals-sky"],
  ["skyPhenomena", 'return roll < NIGHT_PLANE_CHANCE ? "plane" : null;', 'return roll < NIGHT_PLANE_CHANCE ? "birds" : null;', "plan-visuals-sky"],
  ["skyPhenomena", 'if (roll >= VISITOR_SPAWN_CHANCE) return null;', 'if (roll > VISITOR_SPAWN_CHANCE) return null;', "plan-visuals-sky"],
  ["companionEffects", 'if (tier === "pro") {\n    for (const delay of [0, 140]) {', 'if (false) {\n    for (const delay of [0, 140]) {', "plan-visuals-sky"],
  ["companionEffects", 'for (const delay of [0, 150, 310]) {', 'for (const delay of [0]) {', "plan-visuals-sky"],
  ["companionEffects", 'animations.push(spawnRing(burst, "react-aurora-ring", 0, 640, 2.4));', '', "plan-visuals-sky"],
];
const requestedWorkers = Number(process.env.TAKA_MUTATION_WORKERS);
const workerCount = Math.max(
  1,
  Math.min(
    cases.length,
    Number.isInteger(requestedWorkers) && requestedWorkers > 0
      ? requestedWorkers
      : Math.min(availableParallelism(), 8),
  ),
);

function run(dir, tests) {
  return new Promise((done) => {
    const args = tests.length === 1
      ? ["--test", "--test-isolation=none", "tests/db/" + tests[0] + ".test.ts"]
      : ["--test", ...tests.map((name) => "tests/db/" + name + ".test.ts")];
    const child = spawn(
      process.execPath,
      args,
      { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, tests.length > 1 || tests.includes("schema") ? 180000 : 60000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status: timedOut ? null : status, stdout, stderr });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ status: null, stdout, stderr: stderr + String(error) });
    });
  });
}

function createWorkspace() {
  const temp = mkdtempSync(join(tmpdir(), "taka-planning-"));
  const dir = join(temp, "app");
  for (const path of [
    "src",
    "drizzle",
    "scripts",
    "tests/db",
    "package.json",
    files.assetsHeaders,
    files.nextConfig,
    files.noteEditor,
    files.reasons,
    files.chat,
    files.messageView,
    files.boardTabSwipe,
    files.liveModel,
    "public/live/later.js",
    "public/live/board.css",
    "public/live/todo-greeting.css",
    "public/live/todo-flight.css",
    "public/live/ambience.css",
    "public/live/hayate.css",
    "public/live/settings-landing.css",
    "public/live/settings-landing.js",
    "public/live/mobile-sky.css",
    "public/live/queue.js",
    "public/push-sw.js",
  ])
    cpSync(path, join(dir, path), { recursive: true });
  for (const external of [files.graph, files.siteHtml, files.mockupApp, "../assets/brand/ogp.png"])
    cpSync(external, join(dir, external));
  symlinkSync(
    resolve("../node_modules"),
    join(dir, "node_modules"),
    "junction",
  );
  return { temp, dir };
}

const workspaces = [];
try {
  // Validate targets up front so missing replacements fail before spawning workers.
  const originals = new Map();
  for (const [key, before] of cases) {
    let source = originals.get(key);
    if (source === undefined) {
      source = readFileSync(files[key], "utf8");
      originals.set(key, source);
    }
    if (!source.includes(before)) throw Error("Missing target " + before);
  }

  for (let i = 0; i < workerCount; i++) workspaces.push(createWorkspace());

  const suites = [...new Set(cases.map(([, , , suite = "planning"]) => suite))];
  const baseline = await run(workspaces[0].dir, suites);
  if (baseline.status !== 0) throw Error(baseline.stdout + baseline.stderr);

  const suiteFrequency = new Map();
  for (const [, , , suite = "planning"] of cases)
    suiteFrequency.set(suite, (suiteFrequency.get(suite) ?? 0) + 1);
  const queue = cases
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const sa = a.entry[3] ?? "planning";
      const sb = b.entry[3] ?? "planning";
      return (suiteFrequency.get(sb) ?? 0) - (suiteFrequency.get(sa) ?? 0) || a.index - b.index;
    });

  let nextIndex = 0;
  const outcomes = Array.from({ length: cases.length });
  await Promise.all(
    workspaces.map(async ({ dir }) => {
      while (true) {
        const cursor = nextIndex++;
        if (cursor >= queue.length) break;
        const { entry, index } = queue[cursor];
        const [key, before, after, suite = "planning"] = entry;
        const path = join(dir, files[key]);
        const original = originals.get(key);
        writeFileSync(path, original.replace(before, after));
        let result;
        try {
          result = await run(dir, [suite]);
        } finally {
          writeFileSync(path, original);
        }
        outcomes[index] = {
          before,
          detected: result.status === 1 && result.stdout.includes("ERR_ASSERTION"),
          stdout: result.stdout,
          stderr: result.stderr,
        };
      }
    }),
  );

  let detected = 0;
  for (const outcome of outcomes) {
    if (outcome.detected) {
      console.log("Detected", outcome.before);
      detected++;
    } else console.error("Review", outcome.before, outcome.stdout, outcome.stderr);
  }
  console.log(detected + "/" + cases.length);
  if (detected !== cases.length) process.exitCode = 1;
} finally {
  for (const { temp } of workspaces) rmSync(temp, { recursive: true, force: true });
}
