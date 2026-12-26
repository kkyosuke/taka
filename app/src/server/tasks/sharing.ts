import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { emailAddress } from "../../shared/login-id.ts";
import {
  canManageProject,
  inviteLimits,
  isProjectMemberRole,
  isValidInviteToken,
  memberDisplayName,
  projectRoleLabels,
  type ProjectAccessRole,
  type ProjectMemberRole,
} from "../../shared/sharing.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { user } from "../db/schema/auth.ts";
import { agent, board, project } from "../db/schema/board.ts";
import { userRestriction } from "../db/schema/operations.ts";
import {
  projectInvitation,
  projectInviteLink,
  projectMember,
  projectMemberPreference,
} from "../db/schema/sharing.ts";
import { task } from "../db/schema/task.ts";
import type { Mail } from "../notifications/delivery.ts";
import { isPlanId, resolveBoardPlan } from "../plans/policy.ts";
import {
  ownedSharedProjectsCountSql,
  projectMembersCountSql,
  projectSharingPlanGuardSql,
} from "../plans/service.ts";
import { DAY } from "../schedules/clock.ts";
import { projectAccessExistsSql, projectManageGuardSql, resolveProjectAccess } from "./access.ts";
import type { Actor } from "./identity.ts";
import {
  bad,
  fields,
  forbidden,
  missing,
  TaskError,
  type Input,
} from "./validation.ts";

const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

async function readOwnerSharingQuota(
  db: TaskDatabase,
  boardId: string,
  projectId: string,
) {
  const [row] = await db
    .select({
      planId: sql<string>`coalesce((SELECT coalesce(plan_tier, tier, plan_id) FROM board_plan WHERE board_id = ${boardId}), 'free')`,
      projectMembers: projectMembersCountSql(boardId, projectId),
      sharedProjects: ownedSharedProjectsCountSql(boardId),
    })
    .from(board)
    .where(eq(board.id, boardId))
    .limit(1);
  const plan = resolveBoardPlan(row && isPlanId(row.planId) ? row.planId : "free");
  return {
    plan,
    projectMembers: Number(row?.projectMembers ?? 0),
    sharedProjects: Number(row?.sharedProjects ?? 0),
  };
}

async function assertSharingQuotaForInvite(
  db: TaskDatabase,
  boardId: string,
  projectId: string,
  isOwner: boolean,
): Promise<void> {
  const { plan, projectMembers, sharedProjects } = await readOwnerSharingQuota(
    db,
    boardId,
    projectId,
  );
  if (plan.projectMembersLimit !== null && projectMembers >= plan.projectMembersLimit) {
    throw new TaskError(
      429,
      isOwner
        ? `このプロジェクトの共有メンバー数がプランの上限（${plan.projectMembersLimit}名）に達しています。プラン画面からプランを変更すると上限を増やせます。`
        : `プロジェクト所有者のプランの共有メンバー上限（${plan.projectMembersLimit}名）に達しているため招待できません。`,
    );
  }
  if (
    projectMembers === 0 &&
    plan.sharedProjectsLimit !== null &&
    sharedProjects >= plan.sharedProjectsLimit
  ) {
    throw new TaskError(
      429,
      isOwner
        ? `共有中のプロジェクト数がプランの上限（${plan.sharedProjectsLimit}件）に達しています。プラン画面からプランを変更すると上限を増やせます。`
        : `プロジェクト所有者のプランの共有プロジェクト上限（${plan.sharedProjectsLimit}件）に達しているため招待できません。`,
    );
  }
}

async function assertSharingQuotaForAccept(
  db: TaskDatabase,
  boardId: string,
  projectId: string,
): Promise<void> {
  const { plan, projectMembers, sharedProjects } = await readOwnerSharingQuota(
    db,
    boardId,
    projectId,
  );
  if (plan.projectMembersLimit !== null && projectMembers >= plan.projectMembersLimit) {
    throw new TaskError(
      429,
      `プロジェクト所有者のプランの共有メンバー上限（${plan.projectMembersLimit}名）に達しているため参加できません。`,
    );
  }
  if (
    projectMembers === 0 &&
    plan.sharedProjectsLimit !== null &&
    sharedProjects >= plan.sharedProjectsLimit
  ) {
    throw new TaskError(
      429,
      `プロジェクト所有者のプランの共有プロジェクト上限（${plan.sharedProjectsLimit}件）に達しているため参加できません。`,
    );
  }
}

export type InviteMailSender = (mail: Mail) => Promise<void>;

export function invitationEmail(params: {
  id: string;
  to: string;
  projectName: string;
  inviterName: string;
  role: ProjectMemberRole;
  inviteUrl: string;
  expiresAt: Date;
}): Mail {
  const roleLabel = projectRoleLabels[params.role];
  const expires = params.expiresAt.toISOString().slice(0, 10);
  return {
    id: `invite-${params.id}`,
    to: params.to,
    subject: `鷹 | プロジェクト「${params.projectName}」への招待`,
    text:
      `${params.inviterName} さんからプロジェクト「${params.projectName}」（権限: ${roleLabel}）に招待されました。\n\n` +
      `以下のリンクから内容を確認して参加してください（有効期限: ${expires} UTC まで）。\n` +
      `${params.inviteUrl}\n\n` +
      `心当たりがない場合は、このメールを破棄してください。`,
  };
}

function parseRole(raw: unknown): ProjectMemberRole {
  if (!isProjectMemberRole(raw)) bad("権限は管理者・編集者・閲覧者から選んでください。");
  return raw;
}

function parseExpiryDays(raw: unknown): number {
  if (raw === undefined) return inviteLimits.defaultExpiryDays;
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < inviteLimits.minExpiryDays ||
    raw > inviteLimits.maxExpiryDays
  ) {
    bad(`有効期限は ${inviteLimits.minExpiryDays}〜${inviteLimits.maxExpiryDays} 日で指定してください。`);
  }
  return raw;
}

function parseMaxUses(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < inviteLimits.minMaxUses ||
    raw > inviteLimits.maxMaxUses
  ) {
    bad(`利用回数上限は ${inviteLimits.minMaxUses}〜${inviteLimits.maxMaxUses} 回で指定してください。`);
  }
  return raw;
}

export async function getProjectSharing(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  const canManage = canManageProject(access.role);

  const [ownerRows, memberRows, invRows, linkRows, quotaRows] = await db.batch([
    db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
      })
      .from(user)
      .where(eq(user.id, access.ownerId))
      .limit(1),
    db
      .select({
        userId: projectMember.userId,
        name: user.name,
        email: user.email,
        role: projectMember.role,
        joinedAt: projectMember.joinedAt,
      })
      .from(projectMember)
      .innerJoin(user, eq(user.id, projectMember.userId))
      .where(
        and(
          eq(projectMember.projectId, access.projectId),
          eq(projectMember.boardId, access.boardId),
        ),
      )
      .orderBy(asc(projectMember.joinedAt), asc(projectMember.userId)),
    canManage
      ? db
          .select({
            id: projectInvitation.id,
            email: projectInvitation.email,
            role: projectInvitation.role,
            createdAt: projectInvitation.createdAt,
            expiresAt: projectInvitation.expiresAt,
          })
          .from(projectInvitation)
          .where(
            and(
              eq(projectInvitation.projectId, access.projectId),
              eq(projectInvitation.boardId, access.boardId),
              isNull(projectInvitation.acceptedAt),
              isNull(projectInvitation.revokedAt),
              gt(projectInvitation.expiresAt, now),
            ),
          )
          .orderBy(desc(projectInvitation.createdAt))
      : db
          .select({
            id: projectInvitation.id,
            email: projectInvitation.email,
            role: projectInvitation.role,
            createdAt: projectInvitation.createdAt,
            expiresAt: projectInvitation.expiresAt,
          })
          .from(projectInvitation)
          .where(sql`0`),
    canManage
      ? db
          .select({
            id: projectInviteLink.id,
            role: projectInviteLink.role,
            createdAt: projectInviteLink.createdAt,
            expiresAt: projectInviteLink.expiresAt,
            maxUses: projectInviteLink.maxUses,
            useCount: projectInviteLink.useCount,
          })
          .from(projectInviteLink)
          .where(
            and(
              eq(projectInviteLink.projectId, access.projectId),
              eq(projectInviteLink.boardId, access.boardId),
              isNull(projectInviteLink.revokedAt),
              gt(projectInviteLink.expiresAt, now),
            ),
          )
          .orderBy(desc(projectInviteLink.createdAt))
      : db
          .select({
            id: projectInviteLink.id,
            role: projectInviteLink.role,
            createdAt: projectInviteLink.createdAt,
            expiresAt: projectInviteLink.expiresAt,
            maxUses: projectInviteLink.maxUses,
            useCount: projectInviteLink.useCount,
          })
          .from(projectInviteLink)
          .where(sql`0`),
    db
      .select({
        planId: sql<string>`coalesce((SELECT coalesce(plan_tier, tier, plan_id) FROM board_plan WHERE board_id = ${access.boardId}), 'free')`,
        sharedProjects: ownedSharedProjectsCountSql(access.boardId),
      })
      .from(board)
      .where(eq(board.id, access.boardId))
      .limit(1),
  ]);

  const owner = ownerRows[0];
  if (!owner) missing();
  const quotaRow = quotaRows[0];
  const ownerPlan = resolveBoardPlan(
    quotaRow && isPlanId(quotaRow.planId) ? quotaRow.planId : "free",
  );
  const ownedSharedProjects = Number(quotaRow?.sharedProjects ?? 0);
  const memberCount = memberRows.length;

  return {
    projectId: access.projectId,
    boardId: access.boardId,
    myRole: access.role,
    canManage,
    owner: {
      userId: owner.userId,
      name: memberDisplayName(owner.name, owner.email, "所有者"),
      ...(canManage || owner.userId === actor.userId ? { email: owner.email } : {}),
      role: "owner" as const,
      isMe: owner.userId === actor.userId,
    },
    members: memberRows.map((m) => ({
      userId: m.userId,
      name: memberDisplayName(m.name, m.email, "メンバー"),
      ...(canManage || m.userId === actor.userId ? { email: m.email } : {}),
      role: m.role,
      joinedAt: m.joinedAt,
      isMe: m.userId === actor.userId,
    })),
    invitations: invRows,
    inviteLinks: linkRows.filter(
      (link) => link.maxUses === null || link.useCount < link.maxUses,
    ),
    limits: {
      planId: ownerPlan.id,
      planName: ownerPlan.name,
      projectMembers: memberCount,
      projectMembersLimit: ownerPlan.projectMembersLimit,
      sharedProjects: ownedSharedProjects,
      sharedProjectsLimit: ownerPlan.sharedProjectsLimit,
      canInvite:
        (ownerPlan.projectMembersLimit === null ||
          memberCount < ownerPlan.projectMembersLimit) &&
        (ownerPlan.sharedProjectsLimit === null ||
          memberCount > 0 ||
          ownedSharedProjects < ownerPlan.sharedProjectsLimit),
    },
  };
}

export async function createEmailInvitation(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  input: Input,
  options: {
    origin: string;
    sendMail?: InviteMailSender;
    now?: Date;
  },
) {
  if (!actor.userId) forbidden();
  fields(input, "email", "role", "expiresInDays");
  if (typeof input.email !== "string") bad("有効なメールアドレスを入力してください。");
  const email = emailAddress(input.email);
  if (!email) bad("有効なメールアドレスを入力してください。");
  const role = parseRole(input.role);
  const expiresInDays = parseExpiryDays(input.expiresInDays);
  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + expiresInDays * DAY);

  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (!canManageProject(access.role)) forbidden();

  const [[projectRow], [inviterRow], [ownerRow], [existingMember], [activeInvite]] =
    await db.batch([
      db
        .select({ name: project.name })
        .from(project)
        .where(and(eq(project.id, access.projectId), eq(project.boardId, access.boardId)))
        .limit(1),
      db
        .select({ name: user.name, email: user.email })
        .from(user)
        .where(eq(user.id, actor.userId))
        .limit(1),
      db
        .select({ email: user.email })
        .from(user)
        .where(eq(user.id, access.ownerId))
        .limit(1),
      db
        .select({ userId: projectMember.userId })
        .from(projectMember)
        .innerJoin(user, eq(user.id, projectMember.userId))
        .where(
          and(
            eq(projectMember.projectId, access.projectId),
            eq(projectMember.boardId, access.boardId),
            sql`lower(${user.email}) = ${email}`,
          ),
        )
        .limit(1),
      db
        .select({ id: projectInvitation.id, expiresAt: projectInvitation.expiresAt })
        .from(projectInvitation)
        .where(
          and(
            eq(projectInvitation.projectId, access.projectId),
            eq(projectInvitation.email, email),
            isNull(projectInvitation.acceptedAt),
            isNull(projectInvitation.revokedAt),
          ),
        )
        .limit(1),
    ]);

  if (!projectRow || !inviterRow || !ownerRow) missing();
  if (ownerRow.email.trim().toLowerCase() === email) {
    throw new TaskError(409, "プロジェクト所有者はすでにメンバーです。");
  }
  if (existingMember) {
    throw new TaskError(409, "このメールアドレスの利用者はすでに参加しています。");
  }

  await assertSharingQuotaForInvite(
    db,
    access.boardId,
    access.projectId,
    access.role === "owner",
  );

  // Expire any stale unaccepted invitation for the same email before inserting a fresh one.
  if (activeInvite) {
    if (activeInvite.expiresAt > now) {
      throw new TaskError(
        409,
        "このメールアドレス宛ての有効な招待がすでに存在します。取り消してから再送してください。",
      );
    }
    await db
      .update(projectInvitation)
      .set({ revokedAt: now })
      .where(
        and(
          eq(projectInvitation.id, activeInvite.id),
          isNull(projectInvitation.acceptedAt),
          isNull(projectInvitation.revokedAt),
        ),
      );
  }

  const id = randomUUID();
  const token = "inv_" + randomBytes(32).toString("base64url");
  const tokenHash = digest(token);

  let created:
    | {
        id: string;
        email: string;
        role: ProjectMemberRole;
        createdAt: Date;
        expiresAt: Date;
      }
    | undefined;
  try {
    [created] = await db
      .insert(projectInvitation)
      .select(
        db
          .select({
            id: sql<string>`${id}`.as("id"),
            boardId: project.boardId,
            projectId: project.id,
            email: sql<string>`${email}`.as("email"),
            role: sql<ProjectMemberRole>`${role}`.as("role"),
            tokenHash: sql<string>`${tokenHash}`.as("token_hash"),
            invitedBy: sql<string>`${actor.userId}`.as("invited_by"),
            createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
            expiresAt: sql<Date>`${expiresAt.getTime()}`.as("expires_at"),
            acceptedAt: sql<Date | null>`NULL`.as("accepted_at"),
            acceptedBy: sql<string | null>`NULL`.as("accepted_by"),
            revokedAt: sql<Date | null>`NULL`.as("revoked_at"),
          })
          .from(project)
          .innerJoin(board, eq(board.id, project.boardId))
          .where(
            and(
              eq(project.id, access.projectId),
              eq(project.boardId, access.boardId),
              projectManageGuardSql(actor.userId),
              projectSharingPlanGuardSql(access.boardId, access.projectId),
            ),
          ),
      )
      .returning({
        id: projectInvitation.id,
        email: projectInvitation.email,
        role: projectInvitation.role,
        createdAt: projectInvitation.createdAt,
        expiresAt: projectInvitation.expiresAt,
      });
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(String(error.cause ?? error.message))) {
      throw new TaskError(
        409,
        "このメールアドレス宛ての有効な招待がすでに存在します。",
      );
    }
    throw error;
  }

  if (!created) {
    await assertSharingQuotaForInvite(
      db,
      access.boardId,
      access.projectId,
      access.role === "owner",
    );
    forbidden();
  }

  const inviteUrl = `${new URL(options.origin).origin}/invite/${token}`;
  let mailSent = false;
  if (options.sendMail) {
    try {
      await options.sendMail(
        invitationEmail({
          id: created.id,
          to: created.email,
          projectName: projectRow.name,
          inviterName: memberDisplayName(inviterRow.name, inviterRow.email),
          role: created.role,
          inviteUrl,
          expiresAt: created.expiresAt,
        }),
      );
      mailSent = true;
    } catch (error) {
      console.error(
        "Project invitation email failed",
        error instanceof Error ? error.name : "Unknown",
      );
    }
  }

  return {
    ...created,
    inviteUrl,
    mailSent,
  };
}

export async function revokeEmailInvitation(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  invitationId: string,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (!canManageProject(access.role)) forbidden();

  const [updated] = await db
    .update(projectInvitation)
    .set({ revokedAt: now })
    .where(
      and(
        eq(projectInvitation.id, invitationId),
        eq(projectInvitation.projectId, access.projectId),
        eq(projectInvitation.boardId, access.boardId),
        isNull(projectInvitation.acceptedAt),
        isNull(projectInvitation.revokedAt),
        sql`EXISTS (
          SELECT 1 FROM project
          JOIN board ON board.id = project.board_id
          WHERE project.id = ${projectInvitation.projectId}
            AND project.board_id = ${projectInvitation.boardId}
            AND ${projectManageGuardSql(actor.userId)}
        )`,
      ),
    )
    .returning({ id: projectInvitation.id });

  if (!updated) missing();
  return { revoked: true };
}

export async function createInviteLink(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  input: Input,
  options: { origin: string; now?: Date },
) {
  if (!actor.userId) forbidden();
  fields(input, "role", "expiresInDays", "maxUses");
  const role = parseRole(input.role);
  const expiresInDays = parseExpiryDays(input.expiresInDays);
  const maxUses = parseMaxUses(input.maxUses);
  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + expiresInDays * DAY);

  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (!canManageProject(access.role)) forbidden();

  await assertSharingQuotaForInvite(
    db,
    access.boardId,
    access.projectId,
    access.role === "owner",
  );

  const id = randomUUID();
  const token = "lnk_" + randomBytes(32).toString("base64url");
  const tokenHash = digest(token);

  const [created] = await db
    .insert(projectInviteLink)
    .select(
      db
        .select({
          id: sql<string>`${id}`.as("id"),
          boardId: project.boardId,
          projectId: project.id,
          role: sql<ProjectMemberRole>`${role}`.as("role"),
          tokenHash: sql<string>`${tokenHash}`.as("token_hash"),
          createdBy: sql<string>`${actor.userId}`.as("created_by"),
          createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
          expiresAt: sql<Date>`${expiresAt.getTime()}`.as("expires_at"),
          maxUses: sql<number | null>`${maxUses}`.as("max_uses"),
          useCount: sql<number>`0`.as("use_count"),
          revokedAt: sql<Date | null>`NULL`.as("revoked_at"),
        })
        .from(project)
        .innerJoin(board, eq(board.id, project.boardId))
        .where(
          and(
            eq(project.id, access.projectId),
            eq(project.boardId, access.boardId),
            projectManageGuardSql(actor.userId),
            projectSharingPlanGuardSql(access.boardId, access.projectId),
          ),
        ),
    )
    .returning({
      id: projectInviteLink.id,
      role: projectInviteLink.role,
      createdAt: projectInviteLink.createdAt,
      expiresAt: projectInviteLink.expiresAt,
      maxUses: projectInviteLink.maxUses,
      useCount: projectInviteLink.useCount,
    });

  if (!created) {
    await assertSharingQuotaForInvite(
      db,
      access.boardId,
      access.projectId,
      access.role === "owner",
    );
    forbidden();
  }

  return {
    ...created,
    url: `${new URL(options.origin).origin}/invite/${token}`,
  };
}

export async function revokeInviteLink(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  linkId: string,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (!canManageProject(access.role)) forbidden();

  const [updated] = await db
    .update(projectInviteLink)
    .set({ revokedAt: now })
    .where(
      and(
        eq(projectInviteLink.id, linkId),
        eq(projectInviteLink.projectId, access.projectId),
        eq(projectInviteLink.boardId, access.boardId),
        isNull(projectInviteLink.revokedAt),
        sql`EXISTS (
          SELECT 1 FROM project
          JOIN board ON board.id = project.board_id
          WHERE project.id = ${projectInviteLink.projectId}
            AND project.board_id = ${projectInviteLink.boardId}
            AND ${projectManageGuardSql(actor.userId)}
        )`,
      ),
    )
    .returning({ id: projectInviteLink.id });

  if (!updated) missing();
  return { revoked: true };
}

export type InviteInspection =
  | Readonly<{ status: "invalid" | "expired" | "revoked" | "used" }>
  | Readonly<{
      status: "valid" | "already_member" | "email_mismatch";
      kind: "email" | "link";
      projectId: string;
      projectName: string;
      projectColor: string;
      projectIcon: string | null;
      ownerName: string;
      role: ProjectMemberRole;
      existingRole?: ProjectAccessRole;
      expiresAt: Date;
    }>;

export async function inspectInviteToken(
  db: TaskDatabase,
  token: string,
  currentUser: { id: string; email: string; emailVerified?: boolean } | null = null,
  now = new Date(),
): Promise<InviteInspection> {
  if (!isValidInviteToken(token)) return { status: "invalid" };
  const tokenHash = digest(token);
  const isEmail = token.startsWith("inv_");

  if (isEmail) {
    const [row] = await db
      .select({
        projectId: projectInvitation.projectId,
        boardId: projectInvitation.boardId,
        email: projectInvitation.email,
        role: projectInvitation.role,
        expiresAt: projectInvitation.expiresAt,
        acceptedAt: projectInvitation.acceptedAt,
        revokedAt: projectInvitation.revokedAt,
        projectName: project.name,
        projectColor: project.color,
        projectDefaults: project.defaults,
        projectArchivedAt: project.archivedAt,
        ownerId: board.ownerId,
        ownerName: user.name,
        ownerEmail: user.email,
        ownerRestricted: userRestriction.userId,
      })
      .from(projectInvitation)
      .innerJoin(
        project,
        and(
          eq(project.id, projectInvitation.projectId),
          eq(project.boardId, projectInvitation.boardId),
        ),
      )
      .innerJoin(board, eq(board.id, project.boardId))
      .innerJoin(user, eq(user.id, board.ownerId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(eq(projectInvitation.tokenHash, tokenHash))
      .limit(1);

    if (!row || row.projectArchivedAt || row.ownerRestricted) {
      return { status: "invalid" };
    }
    if (row.revokedAt) return { status: "revoked" };
    if (row.acceptedAt) return { status: "used" };
    if (row.expiresAt <= now) return { status: "expired" };

    let status: "valid" | "already_member" | "email_mismatch" = "valid";
    let existingRole: ProjectAccessRole | undefined;

    if (currentUser) {
      if (row.ownerId === currentUser.id) {
        status = "already_member";
        existingRole = "owner";
      } else {
        const [member] = await db
          .select({ role: projectMember.role })
          .from(projectMember)
          .where(
            and(
              eq(projectMember.projectId, row.projectId),
              eq(projectMember.userId, currentUser.id),
            ),
          )
          .limit(1);
        if (member) {
          status = "already_member";
          existingRole = member.role;
        } else if (
          currentUser.emailVerified === false ||
          currentUser.email.trim().toLowerCase() !== row.email
        ) {
          status = "email_mismatch";
        }
      }
    }

    return {
      status,
      kind: "email",
      projectId: row.projectId,
      projectName: row.projectName,
      projectColor: row.projectColor,
      projectIcon: row.projectDefaults?.icon ?? null,
      ownerName: memberDisplayName(row.ownerName, row.ownerEmail, "所有者"),
      role: row.role,
      ...(existingRole ? { existingRole } : {}),
      expiresAt: row.expiresAt,
    };
  }

  const [row] = await db
    .select({
      projectId: projectInviteLink.projectId,
      boardId: projectInviteLink.boardId,
      role: projectInviteLink.role,
      expiresAt: projectInviteLink.expiresAt,
      maxUses: projectInviteLink.maxUses,
      useCount: projectInviteLink.useCount,
      revokedAt: projectInviteLink.revokedAt,
      projectName: project.name,
      projectColor: project.color,
      projectDefaults: project.defaults,
      projectArchivedAt: project.archivedAt,
      ownerId: board.ownerId,
      ownerName: user.name,
      ownerEmail: user.email,
      ownerRestricted: userRestriction.userId,
    })
    .from(projectInviteLink)
    .innerJoin(
      project,
      and(
        eq(project.id, projectInviteLink.projectId),
        eq(project.boardId, projectInviteLink.boardId),
      ),
    )
    .innerJoin(board, eq(board.id, project.boardId))
    .innerJoin(user, eq(user.id, board.ownerId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(eq(projectInviteLink.tokenHash, tokenHash))
    .limit(1);

  if (!row || row.projectArchivedAt || row.ownerRestricted) {
    return { status: "invalid" };
  }
  if (row.revokedAt) return { status: "revoked" };
  if (row.expiresAt <= now) return { status: "expired" };
  if (row.maxUses !== null && row.useCount >= row.maxUses) {
    return { status: "used" };
  }

  let status: "valid" | "already_member" = "valid";
  let existingRole: ProjectAccessRole | undefined;
  if (currentUser) {
    if (row.ownerId === currentUser.id) {
      status = "already_member";
      existingRole = "owner";
    } else {
      const [member] = await db
        .select({ role: projectMember.role })
        .from(projectMember)
        .where(
          and(
            eq(projectMember.projectId, row.projectId),
            eq(projectMember.userId, currentUser.id),
          ),
        )
        .limit(1);
      if (member) {
        status = "already_member";
        existingRole = member.role;
      }
    }
  }

  return {
    status,
    kind: "link",
    projectId: row.projectId,
    projectName: row.projectName,
    projectColor: row.projectColor,
    projectIcon: row.projectDefaults?.icon ?? null,
    ownerName: memberDisplayName(row.ownerName, row.ownerEmail, "所有者"),
    role: row.role,
    ...(existingRole ? { existingRole } : {}),
    expiresAt: row.expiresAt,
  };
}

export async function acceptInviteToken(
  db: TaskDatabase,
  actor: Actor,
  input: Input,
  userInfo: { email: string; emailVerified: boolean },
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  fields(input, "token");
  const token = input.token;
  if (!isValidInviteToken(token)) {
    throw new TaskError(404, "招待が見つからないか、無効になっています。");
  }
  const tokenHash = digest(token);
  const isEmail = token.startsWith("inv_");
  const normalizedEmail = userInfo.email.trim().toLowerCase();

  if (isEmail) {
    const [inv] = await db
      .select({
        id: projectInvitation.id,
        boardId: projectInvitation.boardId,
        projectId: projectInvitation.projectId,
        email: projectInvitation.email,
        role: projectInvitation.role,
        invitedBy: projectInvitation.invitedBy,
        expiresAt: projectInvitation.expiresAt,
        acceptedAt: projectInvitation.acceptedAt,
        revokedAt: projectInvitation.revokedAt,
        projectArchivedAt: project.archivedAt,
        ownerId: board.ownerId,
        ownerRestricted: userRestriction.userId,
      })
      .from(projectInvitation)
      .innerJoin(
        project,
        and(
          eq(project.id, projectInvitation.projectId),
          eq(project.boardId, projectInvitation.boardId),
        ),
      )
      .innerJoin(board, eq(board.id, project.boardId))
      .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
      .where(eq(projectInvitation.tokenHash, tokenHash))
      .limit(1);

    if (!inv || inv.projectArchivedAt || inv.ownerRestricted || inv.revokedAt) {
      throw new TaskError(404, "招待が見つからないか、無効になっています。");
    }
    if (inv.acceptedAt) {
      throw new TaskError(409, "この招待はすでに使用されています。");
    }
    if (inv.expiresAt <= now) {
      throw new TaskError(410, "この招待は有効期限が切れています。");
    }
    if (inv.ownerId === actor.userId) {
      throw new TaskError(409, "すでにこのプロジェクトの所有者です。");
    }
    if (!userInfo.emailVerified || normalizedEmail !== inv.email) {
      throw new TaskError(
        403,
        "招待されたメールアドレスで確認済みのアカウントでログインしてください。",
      );
    }

    const [existing] = await db
      .select({ role: projectMember.role })
      .from(projectMember)
      .where(
        and(
          eq(projectMember.projectId, inv.projectId),
          eq(projectMember.userId, actor.userId),
        ),
      )
      .limit(1);
    if (existing) {
      throw new TaskError(409, "すでにこのプロジェクトに参加しています。");
    }

    await assertSharingQuotaForAccept(db, inv.boardId, inv.projectId);

    const [[consumed], [joined]] = await db.batch([
      db
        .update(projectInvitation)
        .set({ acceptedAt: now, acceptedBy: actor.userId })
        .where(
          and(
            eq(projectInvitation.id, inv.id),
            isNull(projectInvitation.acceptedAt),
            isNull(projectInvitation.revokedAt),
            gt(projectInvitation.expiresAt, now),
            projectSharingPlanGuardSql(inv.boardId, inv.projectId),
            sql`EXISTS (
              SELECT 1 FROM project p JOIN board b ON b.id = p.board_id
              WHERE p.id = ${inv.projectId} AND p.board_id = ${inv.boardId}
                AND p.archived_at IS NULL
                AND b.owner_id <> ${actor.userId}
                AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = b.owner_id)
                AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${actor.userId})
                AND NOT EXISTS (SELECT 1 FROM project_member pm WHERE pm.project_id = ${inv.projectId} AND pm.user_id = ${actor.userId})
            )`,
          ),
        )
        .returning({ id: projectInvitation.id }),
      db
        .insert(projectMember)
        .select(
          db
            .select({
              projectId: projectInvitation.projectId,
              boardId: projectInvitation.boardId,
              userId: sql<string>`${actor.userId}`.as("user_id"),
              role: projectInvitation.role,
              invitedBy: projectInvitation.invitedBy,
              joinedAt: sql<Date>`${now.getTime()}`.as("joined_at"),
              updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
            })
            .from(projectInvitation)
            .where(and(eq(projectInvitation.id, inv.id), sql`changes() = 1`)),
        )
        .returning({
          projectId: projectMember.projectId,
          role: projectMember.role,
        }),
      db
        .insert(projectMemberPreference)
        .select(
          db
            .select({
              projectId: projectMember.projectId,
              boardId: projectMember.boardId,
              userId: projectMember.userId,
              showInTodo: sql<boolean>`CASE WHEN ${projectMember.role} = 'viewer' THEN 0 ELSE 1 END`.as(
                "show_in_todo",
              ),
              emailEnabled: sql<boolean>`1`.as("email_enabled"),
              pushEnabled: sql<boolean>`1`.as("push_enabled"),
              updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
              emailUpdatedAt: sql<number>`0`.as("email_updated_at"),
              pushUpdatedAt: sql<number>`0`.as("push_updated_at"),
            })
            .from(projectMember)
            .where(
              and(
                eq(projectMember.projectId, inv.projectId),
                eq(projectMember.userId, actor.userId),
                sql`changes() = 1`,
              ),
            ),
        )
        .onConflictDoNothing(),
      ...(inv.role !== "viewer"
        ? [reactivateMemberProxyAgents(db, inv.boardId, inv.projectId, actor.userId)]
        : []),
    ]);

    if (!consumed || !joined) {
      await assertSharingQuotaForAccept(db, inv.boardId, inv.projectId);
      throw new TaskError(409, "招待の承諾が競合したか、すでに無効になっています。");
    }
    return {
      projectId: joined.projectId,
      role: joined.role,
    };
  }

  const [link] = await db
    .select({
      id: projectInviteLink.id,
      boardId: projectInviteLink.boardId,
      projectId: projectInviteLink.projectId,
      role: projectInviteLink.role,
      createdBy: projectInviteLink.createdBy,
      expiresAt: projectInviteLink.expiresAt,
      maxUses: projectInviteLink.maxUses,
      useCount: projectInviteLink.useCount,
      revokedAt: projectInviteLink.revokedAt,
      projectArchivedAt: project.archivedAt,
      ownerId: board.ownerId,
      ownerRestricted: userRestriction.userId,
    })
    .from(projectInviteLink)
    .innerJoin(
      project,
      and(
        eq(project.id, projectInviteLink.projectId),
        eq(project.boardId, projectInviteLink.boardId),
      ),
    )
    .innerJoin(board, eq(board.id, project.boardId))
    .leftJoin(userRestriction, eq(userRestriction.userId, board.ownerId))
    .where(eq(projectInviteLink.tokenHash, tokenHash))
    .limit(1);

  if (!link || link.projectArchivedAt || link.ownerRestricted || link.revokedAt) {
    throw new TaskError(404, "招待リンクが見つからないか、無効になっています。");
  }
  if (link.expiresAt <= now) {
    throw new TaskError(410, "この招待リンクは有効期限が切れています。");
  }
  if (link.maxUses !== null && link.useCount >= link.maxUses) {
    throw new TaskError(409, "この招待リンクは利用回数の上限に達しています。");
  }
  if (link.ownerId === actor.userId) {
    throw new TaskError(409, "すでにこのプロジェクトの所有者です。");
  }

  const [existing] = await db
    .select({ role: projectMember.role })
    .from(projectMember)
    .where(
      and(
        eq(projectMember.projectId, link.projectId),
        eq(projectMember.userId, actor.userId),
      ),
    )
    .limit(1);
  if (existing) {
    throw new TaskError(409, "すでにこのプロジェクトに参加しています。");
  }

  await assertSharingQuotaForAccept(db, link.boardId, link.projectId);

  const [[consumed], [joined]] = await db.batch([
    db
      .update(projectInviteLink)
      .set({ useCount: sql`${projectInviteLink.useCount} + 1` })
      .where(
        and(
          eq(projectInviteLink.id, link.id),
          isNull(projectInviteLink.revokedAt),
          gt(projectInviteLink.expiresAt, now),
          sql`(${projectInviteLink.maxUses} IS NULL OR ${projectInviteLink.useCount} < ${projectInviteLink.maxUses})`,
          projectSharingPlanGuardSql(link.boardId, link.projectId),
          sql`EXISTS (
            SELECT 1 FROM project p JOIN board b ON b.id = p.board_id
            WHERE p.id = ${link.projectId} AND p.board_id = ${link.boardId}
              AND p.archived_at IS NULL
              AND b.owner_id <> ${actor.userId}
              AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = b.owner_id)
              AND NOT EXISTS (SELECT 1 FROM user_restriction ur WHERE ur.user_id = ${actor.userId})
              AND NOT EXISTS (SELECT 1 FROM project_member pm WHERE pm.project_id = ${link.projectId} AND pm.user_id = ${actor.userId})
          )`,
        ),
      )
      .returning({ id: projectInviteLink.id }),
    db
      .insert(projectMember)
      .select(
        db
          .select({
            projectId: projectInviteLink.projectId,
            boardId: projectInviteLink.boardId,
            userId: sql<string>`${actor.userId}`.as("user_id"),
            role: projectInviteLink.role,
            invitedBy: projectInviteLink.createdBy,
            joinedAt: sql<Date>`${now.getTime()}`.as("joined_at"),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
          })
          .from(projectInviteLink)
          .where(and(eq(projectInviteLink.id, link.id), sql`changes() = 1`)),
      )
      .returning({
        projectId: projectMember.projectId,
        role: projectMember.role,
      }),
    db
      .insert(projectMemberPreference)
      .select(
        db
          .select({
            projectId: projectMember.projectId,
            boardId: projectMember.boardId,
            userId: projectMember.userId,
            showInTodo: sql<boolean>`CASE WHEN ${projectMember.role} = 'viewer' THEN 0 ELSE 1 END`.as(
              "show_in_todo",
            ),
            emailEnabled: sql<boolean>`1`.as("email_enabled"),
            pushEnabled: sql<boolean>`1`.as("push_enabled"),
            updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
            emailUpdatedAt: sql<number>`0`.as("email_updated_at"),
            pushUpdatedAt: sql<number>`0`.as("push_updated_at"),
          })
          .from(projectMember)
          .where(
            and(
              eq(projectMember.projectId, link.projectId),
              eq(projectMember.userId, actor.userId),
              sql`changes() = 1`,
            ),
          ),
      )
      .onConflictDoNothing(),
    ...(link.role !== "viewer"
      ? [reactivateMemberProxyAgents(db, link.boardId, link.projectId, actor.userId)]
      : []),
  ]);

  if (!consumed || !joined) {
    await assertSharingQuotaForAccept(db, link.boardId, link.projectId);
    throw new TaskError(409, "招待リンクの上限に達したか、すでに無効になっています。");
  }
  return {
    projectId: joined.projectId,
    role: joined.role,
  };
}

function unassignInactiveMemberTasks(
  db: TaskDatabase,
  boardId: string,
  projectId: string,
  targetUserId: string,
) {
  return db
    .update(task)
    .set({
      assignedToOwner: false,
      assignedUserId: null,
      assignedAgentId: null,
      assignmentVersion: sql`${task.assignmentVersion} + 1`,
    })
    .where(
      and(
        eq(task.boardId, boardId),
        eq(task.projectId, projectId),
        eq(task.assignedToOwner, true),
        eq(task.assignedUserId, targetUserId),
        isNull(task.cancelledAt),
        isNull(task.ownerCompletedAt),
        sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
        sql`NOT EXISTS (
          SELECT 1 FROM project_member pm
          WHERE pm.project_id = ${projectId}
            AND pm.board_id = ${boardId}
            AND pm.user_id = ${targetUserId}
            AND pm.role IN ('admin', 'editor')
        )`,
      ),
    );
}

// Atomically releases unstarted reservations, clears project default AI, and disables
// proxy agent rows belonging to a downgraded/removed/departed member.
// In-progress / waiting_for_input tasks keep their history & state intact while the
// disabled proxy row immediately blocks further writes so admins can hand off or cancel.
function disableInactiveMemberProxyAgents(
  db: TaskDatabase,
  boardId: string,
  projectId: string,
  targetUserId: string,
  now: Date,
) {
  const inactiveMemberGuard = sql`NOT EXISTS (
    SELECT 1 FROM project_member pm
    WHERE pm.project_id = ${projectId}
      AND pm.board_id = ${boardId}
      AND pm.user_id = ${targetUserId}
      AND pm.role IN ('admin', 'editor')
  )`;
  const memberProxyIdsSql = sql`(
    SELECT a.id FROM agent a
    WHERE a.board_id = ${boardId}
      AND a.proxy_project_id = ${projectId}
      AND a.proxy_user_id = ${targetUserId}
      AND a.source_agent_id IS NOT NULL
  )`;
  return [
    db
      .update(task)
      .set({
        assignedAgentId: null,
        intakeRoutingReason: null,
        hayateUntil: null,
        assignmentVersion: sql`${task.assignmentVersion} + 1`,
      })
      .where(
        and(
          eq(task.boardId, boardId),
          eq(task.projectId, projectId),
          sql`${task.assignedAgentId} IN ${memberProxyIdsSql}`,
          isNull(task.cancelledAt),
          isNull(task.ownerCompletedAt),
          sql`NOT EXISTS (SELECT 1 FROM task_event WHERE task_id = ${task.id})`,
          inactiveMemberGuard,
        ),
      ),
    db
      .update(project)
      .set({
        defaults: sql`json_set(${project.defaults}, '$.agentId', NULL)`,
      })
      .where(
        and(
          eq(project.boardId, boardId),
          eq(project.id, projectId),
          sql`json_extract(${project.defaults}, '$.agentId') IN ${memberProxyIdsSql}`,
          inactiveMemberGuard,
        ),
      ),
    db
      .update(agent)
      .set({
        disabledAt: now,
        manageProjects: false,
        manageInstructions: false,
        routeIntake: false,
        assignScheduleSteps: false,
      })
      .where(
        and(
          eq(agent.boardId, boardId),
          eq(agent.proxyProjectId, projectId),
          eq(agent.proxyUserId, targetUserId),
          isNotNull(agent.sourceAgentId),
          isNull(agent.disabledAt),
          inactiveMemberGuard,
        ),
      ),
  ] as const;
}

function reactivateMemberProxyAgents(
  db: TaskDatabase,
  boardId: string,
  projectId: string,
  targetUserId: string,
) {
  return db
    .update(agent)
    .set({
      disabledAt: null,
    })
    .where(
      and(
        eq(agent.boardId, boardId),
        eq(agent.proxyProjectId, projectId),
        eq(agent.proxyUserId, targetUserId),
        isNotNull(agent.sourceAgentId),
        isNotNull(agent.disabledAt),
        sql`EXISTS (
          SELECT 1 FROM project_member pm
          WHERE pm.project_id = ${projectId}
            AND pm.board_id = ${boardId}
            AND pm.user_id = ${targetUserId}
            AND pm.role IN ('admin', 'editor')
        )`,
        sql`EXISTS (
          SELECT 1 FROM agent sa
          JOIN board sb ON sb.id = sa.board_id
          WHERE sa.id = ${agent.sourceAgentId}
            AND sb.owner_id = ${targetUserId}
            AND sa.source_agent_id IS NULL
            AND sa.disabled_at IS NULL
        )`,
      ),
    );
}

export async function updateMemberRole(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  targetUserId: string,
  input: Input,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  fields(input, "role");
  const role = parseRole(input.role);
  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (!canManageProject(access.role)) forbidden();
  if (targetUserId === access.ownerId) {
    throw new TaskError(403, "プロジェクト所有者の権限は変更できません。");
  }
  if (targetUserId === actor.userId) {
    throw new TaskError(403, "自分自身の権限は変更できません。");
  }

  const [[updated]] = await db.batch([
    db
      .update(projectMember)
      .set({ role, updatedAt: now })
      .where(
        and(
          eq(projectMember.projectId, access.projectId),
          eq(projectMember.boardId, access.boardId),
          eq(projectMember.userId, targetUserId),
          ne(projectMember.userId, access.ownerId),
          sql`EXISTS (
            SELECT 1 FROM project
            JOIN board ON board.id = project.board_id
            WHERE project.id = ${projectMember.projectId}
              AND project.board_id = ${projectMember.boardId}
              AND ${projectManageGuardSql(actor.userId)}
          )`,
        ),
      )
      .returning({
        userId: projectMember.userId,
        role: projectMember.role,
        updatedAt: projectMember.updatedAt,
      }),
    ...(role === "viewer"
      ? [
          db
            .update(projectMemberPreference)
            .set({ showInTodo: false, updatedAt: now })
            .where(
              and(
                eq(projectMemberPreference.projectId, access.projectId),
                eq(projectMemberPreference.userId, targetUserId),
                sql`changes() = 1`,
              ),
            ),
          unassignInactiveMemberTasks(db, access.boardId, access.projectId, targetUserId),
          ...disableInactiveMemberProxyAgents(db, access.boardId, access.projectId, targetUserId, now),
        ]
      : [reactivateMemberProxyAgents(db, access.boardId, access.projectId, targetUserId)]),
  ]);

  if (!updated) missing();
  return updated;
}

export async function removeMember(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  targetUserId: string,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (!canManageProject(access.role)) forbidden();
  if (targetUserId === access.ownerId) {
    throw new TaskError(403, "プロジェクト所有者は削除できません。");
  }
  if (targetUserId === actor.userId) {
    bad("自分自身を外す場合はプロジェクトから退出してください。");
  }

  const [[removed]] = await db.batch([
    db
      .delete(projectMember)
      .where(
        and(
          eq(projectMember.projectId, access.projectId),
          eq(projectMember.boardId, access.boardId),
          eq(projectMember.userId, targetUserId),
          ne(projectMember.userId, access.ownerId),
          sql`EXISTS (
            SELECT 1 FROM project
            JOIN board ON board.id = project.board_id
            WHERE project.id = ${projectMember.projectId}
              AND project.board_id = ${projectMember.boardId}
              AND ${projectManageGuardSql(actor.userId)}
          )`,
        ),
      )
      .returning({ userId: projectMember.userId }),
    db
      .delete(projectMemberPreference)
      .where(
        and(
          eq(projectMemberPreference.projectId, access.projectId),
          eq(projectMemberPreference.userId, targetUserId),
          sql`changes() = 1`,
        ),
      ),
    unassignInactiveMemberTasks(db, access.boardId, access.projectId, targetUserId),
    ...disableInactiveMemberProxyAgents(db, access.boardId, access.projectId, targetUserId, now),
  ]);

  if (!removed) missing();
  return { removed: true };
}

export async function leaveProject(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (access.role === "owner") {
    throw new TaskError(403, "プロジェクト所有者は自分のプロジェクトから退出できません。");
  }

  const [[left]] = await db.batch([
    db
      .delete(projectMember)
      .where(
        and(
          eq(projectMember.projectId, access.projectId),
          eq(projectMember.boardId, access.boardId),
          eq(projectMember.userId, actor.userId),
        ),
      )
      .returning({ userId: projectMember.userId }),
    db
      .delete(projectMemberPreference)
      .where(
        and(
          eq(projectMemberPreference.projectId, access.projectId),
          eq(projectMemberPreference.userId, actor.userId),
        ),
      ),
    unassignInactiveMemberTasks(db, access.boardId, access.projectId, actor.userId),
    ...disableInactiveMemberProxyAgents(db, access.boardId, access.projectId, actor.userId, now),
  ]);

  if (!left) missing();
  return { left: true };
}

export async function updateProjectPreferences(
  db: TaskDatabase,
  actor: Actor,
  projectId: string,
  input: Input,
  now = new Date(),
) {
  if (!actor.userId) forbidden();
  fields(input, "showInTodo", "emailEnabled", "pushEnabled");
  const hasShowInTodo = input.showInTodo !== undefined;
  const hasEmailEnabled = input.emailEnabled !== undefined;
  const hasPushEnabled = input.pushEnabled !== undefined;
  if (!hasShowInTodo && !hasEmailEnabled && !hasPushEnabled) bad();
  if (
    (hasShowInTodo && typeof input.showInTodo !== "boolean") ||
    (hasEmailEnabled && typeof input.emailEnabled !== "boolean") ||
    (hasPushEnabled && typeof input.pushEnabled !== "boolean")
  ) {
    bad();
  }

  const access = await resolveProjectAccess(db, actor, projectId);
  if (!access) missing();
  if (access.role === "viewer" && input.showInTodo === true) {
    throw new TaskError(403, "閲覧者は Todo 表示を有効にできません。");
  }

  const [existing] = await db
    .select({
      showInTodo: projectMemberPreference.showInTodo,
      emailEnabled: projectMemberPreference.emailEnabled,
      pushEnabled: projectMemberPreference.pushEnabled,
    })
    .from(projectMemberPreference)
    .where(
      and(
        eq(projectMemberPreference.projectId, access.projectId),
        eq(projectMemberPreference.userId, actor.userId),
      ),
    )
    .limit(1);

  const desiredShowInTodo =
    access.role === "viewer"
      ? false
      : hasShowInTodo
        ? (input.showInTodo as boolean)
        : (existing?.showInTodo ?? true);
  const desiredEmailEnabled = hasEmailEnabled
    ? (input.emailEnabled as boolean)
    : (existing?.emailEnabled ?? true);
  const desiredPushEnabled = hasPushEnabled
    ? (input.pushEnabled as boolean)
    : (existing?.pushEnabled ?? true);

  const requiredLevel = input.showInTodo === true ? "edit" : "read";
  const accessGuard = projectAccessExistsSql(
    actor.userId,
    access.boardId,
    access.projectId,
    requiredLevel,
  );
  const editGuard = projectAccessExistsSql(
    actor.userId,
    access.boardId,
    access.projectId,
    "edit",
  );
  const clampShowInTodo = (val: ReturnType<typeof sql>) =>
    sql<boolean>`CASE WHEN ${editGuard} THEN ${val} ELSE 0 END`;

  const nowMs = now.getTime();
  const initialEmailUpdatedAt = desiredEmailEnabled ? 0 : nowMs;
  const initialPushUpdatedAt = desiredPushEnabled ? 0 : nowMs;
  const nextEmailUpdatedAt = sql<number>`CASE WHEN ${projectMemberPreference.emailEnabled} != ${Number(desiredEmailEnabled)} THEN ${nowMs} ELSE ${projectMemberPreference.emailUpdatedAt} END`;
  const nextPushUpdatedAt = sql<number>`CASE WHEN ${projectMemberPreference.pushEnabled} != ${Number(desiredPushEnabled)} THEN ${nowMs} ELSE ${projectMemberPreference.pushUpdatedAt} END`;

  const [, [saved]] = await db.batch([
    db
      .insert(projectMemberPreference)
      .select(
        db
          .select({
            projectId: project.id,
            boardId: project.boardId,
            userId: sql<string>`${actor.userId}`.as("user_id"),
            showInTodo: clampShowInTodo(sql`${Number(desiredShowInTodo)}`).as("show_in_todo"),
            emailEnabled: sql<boolean>`${Number(desiredEmailEnabled)}`.as("email_enabled"),
            pushEnabled: sql<boolean>`${Number(desiredPushEnabled)}`.as("push_enabled"),
            updatedAt: sql<Date>`${nowMs}`.as("updated_at"),
            emailUpdatedAt: sql<number>`${initialEmailUpdatedAt}`.as("email_updated_at"),
            pushUpdatedAt: sql<number>`${initialPushUpdatedAt}`.as("push_updated_at"),
          })
          .from(project)
          .where(
            and(
              eq(project.id, access.projectId),
              eq(project.boardId, access.boardId),
              accessGuard,
            ),
          ),
      )
      .onConflictDoNothing(),
    db
      .update(projectMemberPreference)
      .set({
        showInTodo: clampShowInTodo(
          hasShowInTodo ? sql`${Number(desiredShowInTodo)}` : sql`${projectMemberPreference.showInTodo}`,
        ),
        ...(hasEmailEnabled
          ? { emailEnabled: desiredEmailEnabled, emailUpdatedAt: nextEmailUpdatedAt }
          : {}),
        ...(hasPushEnabled
          ? { pushEnabled: desiredPushEnabled, pushUpdatedAt: nextPushUpdatedAt }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(projectMemberPreference.projectId, access.projectId),
          eq(projectMemberPreference.userId, actor.userId),
          accessGuard,
        ),
      )
      .returning({
        showInTodo: projectMemberPreference.showInTodo,
        emailEnabled: projectMemberPreference.emailEnabled,
        pushEnabled: projectMemberPreference.pushEnabled,
      }),
  ]);

  if (!saved) {
    if (input.showInTodo === true) {
      const latest = await resolveProjectAccess(db, actor, projectId);
      if (latest?.role === "viewer") {
        throw new TaskError(403, "閲覧者は Todo 表示を有効にできません。");
      }
    }
    missing();
  }

  return {
    projectId: access.projectId,
    preferences: {
      showInTodo: saved.showInTodo,
      emailEnabled: saved.emailEnabled,
      pushEnabled: saved.pushEnabled,
    },
  };
}
