// Single source of truth for top-level application paths and safe internal redirects.
// Keep this module free of ORM/SDK dependencies.

export const sitePath = "/";
export const appPath = "/app";
export const adminPath = "/_admin";

export const adminSectionPattern =
  /^\/_admin(?:\/(?:users|announcements|operators|logs|support))?$/;

export const invitePathPattern = /^\/invite\/(?:inv|lnk)_[A-Za-z0-9_-]{32,64}$/;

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
