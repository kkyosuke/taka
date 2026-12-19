import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";

export const legalKinds = ["terms", "privacy"] as const;
export const legalDocument = sqliteTable(
  "legal_document",
  {
    kind: text("kind", { enum: legalKinds }).notNull(),
    version: integer("version").notNull(),
    publishedOn: text("published_on").notNull(),
    summary: text("summary").notNull(),
    body: text("body").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.version] }),
    check("legal_kind", sql`${t.kind} in ('terms','privacy')`),
    check(
      "legal_revision",
      sql`typeof(${t.version})='integer' and ${t.version}>0 and length(trim(${t.summary}))>0 and length(trim(${t.body}))>0`,
    ),
  ],
);

export const legalAcceptance = sqliteTable(
  "legal_acceptance",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: legalKinds }).notNull(),
    version: integer("version").notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.kind, t.version] }),
    foreignKey({
      columns: [t.kind, t.version],
      foreignColumns: [legalDocument.kind, legalDocument.version],
    }),
    check("legal_time", sql`${t.acceptedAt} > 0`),
  ],
);

// Optional and revocable; general legal acceptance is not a grant for Gemini chat.
export const hayateChatConsent = sqliteTable("hayate_chat_consent", {
  userId: text("user_id").notNull().primaryKey().references(() => user.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [
  check("hayate_chat_version", sql`typeof(${t.version})='integer' and ${t.version}>0`),
  check("hayate_chat_time", sql`${t.acceptedAt}>0`),
]);
