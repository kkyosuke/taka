// Single source of truth for top-level application paths and safe internal redirects.
// Keep this module free of ORM/SDK dependencies.

import { inviteTokenPattern } from "./sharing.ts";

export const sitePath = "/";
export const appPath = "/app";
export const adminPath = "/_admin";

export const adminSections = [
  "users",
  "announcements",
  "operators",
  "logs",
  "support",
] as const;

export const adminSectionPattern = new RegExp(
  `^\\/_admin(?:\\/(?:${adminSections.join("|")}))?$`,
);

export const boardScreenNames = [
  "Todo",
  "タスク一覧",
  "タスク詳細",
  "依存関係",
  "定期タスク",
  "お知らせ",
  "作成",
  "設定",
] as const;

export const invitePathPattern = new RegExp(
  `^\\/invite\\/${inviteTokenPattern.source.replace(/^\^|\$$/g, "")}$`,
);

// Legacy board hashes kept for backward compatibility with sent emails and bookmarks on "/".
export const legacyBoardHashPattern =
  /^#(todo|tasks(?:\/[a-zA-Z0-9_-]+)?|schedules(?:\/plan\/[a-zA-Z0-9_-]+)?|notices(?:\/[a-zA-Z0-9_-]+)?|notifications|agents|integrations|instructions|account|plan|support|create|projects|display|mcp\/[a-zA-Z0-9_-]+)$/;

export function isAllowedAdminNext(next: unknown): next is string {
  return typeof next === "string" && adminSectionPattern.test(next);
}

export function isAllowedInviteNext(next: unknown): next is string {
  return typeof next === "string" && invitePathPattern.test(next);
}

export function boardLaunchTarget(
  startup?: { query: string; entry: string },
  useEntry = false,
): string {
  if (!startup) return appPath;
  return appPath + (useEntry ? startup.entry : startup.query);
}
