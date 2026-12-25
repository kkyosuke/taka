// Single source of truth for project sharing roles, permissions, and invite limits.
// Keep this module free of ORM/SDK dependencies.

export const projectMemberRoles = ["admin", "editor", "viewer"] as const;
export type ProjectMemberRole = (typeof projectMemberRoles)[number];

export const projectAccessRoles = ["owner", ...projectMemberRoles] as const;
export type ProjectAccessRole = (typeof projectAccessRoles)[number];

export const projectRoleLabels: Readonly<Record<ProjectAccessRole, string>> = Object.freeze({
  owner: "所有者",
  admin: "管理者",
  editor: "編集者",
  viewer: "閲覧者",
});

export const projectRoleDescriptions: Readonly<Record<ProjectMemberRole, string>> = Object.freeze({
  admin: "メンバー招待・権限変更・プロジェクト設定・AIへの指示・タスク操作ができます。",
  editor: "タスクの作成・編集・確認への返信・自分のAIエージェント連携ができます。",
  viewer: "タスク・進捗・成果物・定期予定・AIへの指示を閲覧できます。",
});

export const inviteTokenPattern = /^(?:inv|lnk)_[A-Za-z0-9_-]{32,64}$/;

export const inviteLimits = Object.freeze({
  defaultExpiryDays: 7,
  minExpiryDays: 1,
  maxExpiryDays: 30,
  minMaxUses: 1,
  maxMaxUses: 100,
});

export function isProjectMemberRole(value: unknown): value is ProjectMemberRole {
  return typeof value === "string" && (projectMemberRoles as readonly string[]).includes(value);
}

export function isProjectAccessRole(value: unknown): value is ProjectAccessRole {
  return typeof value === "string" && (projectAccessRoles as readonly string[]).includes(value);
}

export function canReadProject(role: ProjectAccessRole | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "editor" || role === "viewer";
}

export function canEditProjectTasks(role: ProjectAccessRole | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "editor";
}

export function canManageProject(role: ProjectAccessRole | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function isProjectOwner(role: ProjectAccessRole | null | undefined): boolean {
  return role === "owner";
}

export function isValidInviteToken(token: unknown): token is string {
  return typeof token === "string" && inviteTokenPattern.test(token);
}

export function memberDisplayName(
  name: string | null | undefined,
  email: string | null | undefined,
  fallback = "ユーザー",
): string {
  const trimmed = name?.trim();
  if (trimmed) return trimmed;
  if (email) {
    const local = email.split("@")[0]?.trim();
    if (local) return local;
  }
  return fallback;
}
