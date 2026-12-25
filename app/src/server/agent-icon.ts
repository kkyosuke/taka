import { Buffer } from "node:buffer";
import { and, eq, sql } from "drizzle-orm";
import {
  AGENT_ICON_MAX_BYTES,
  AGENT_ICON_SIZE,
  agentIconRevisionPattern,
} from "../shared/agent-icons.ts";
import {
  jpegDimensions,
  prepareAttachment,
  readAttachmentBody,
} from "./attachments/content.ts";
import { activeAgentOnBoard, type TaskDatabase } from "./db/queries.ts";
import { agent, agentIcon } from "./db/schema/board.ts";
import { missing, TaskError } from "./tasks/validation.ts";

export type AgentIconMedia = "image/jpeg" | "image/png";

const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngDimensions(bytes: Buffer) {
  if (
    !bytes.subarray(0, 8).equals(PNG_HEADER) ||
    bytes.length < 33 ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("ascii", 12, 16) !== "IHDR" ||
    bytes[28] !== 0
  ) {
    throw new Error("Invalid PNG");
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

export async function getAgentIcon(
  db: TaskDatabase,
  boardId: string,
  agentId: string,
  revision: string,
): Promise<{ media: AgentIconMedia; bytes: Buffer } | null> {
  if (!agentIconRevisionPattern.test(revision)) return null;
  const [row] = await db
    .select({
      revision: agentIcon.revision,
      media: agentIcon.media,
      data: agentIcon.data,
    })
    .from(agentIcon)
    .innerJoin(agent, eq(agent.id, agentIcon.agentId))
    .where(and(activeAgentOnBoard(boardId, agentId), eq(agentIcon.revision, revision)))
    .limit(1);
  if (!row) return null;
  return {
    media: row.media,
    bytes: Buffer.from(row.data, "base64"),
  };
}

export async function saveAgentIcon(
  db: TaskDatabase,
  boardId: string,
  agentId: string,
  request: Request,
): Promise<string> {
  const rawType = (request.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
  if (rawType !== "image/jpeg" && rawType !== "image/png") {
    throw new TaskError(415, "PNG または JPEG の画像を選び直してください。");
  }
  const media: AgentIconMedia = rawType;
  const bytes = await readAttachmentBody(request, AGENT_ICON_MAX_BYTES, () => {
    throw new TaskError(413, "アイコン画像を小さくしてもう一度お試しください。");
  });
  let normalized: Buffer;
  try {
    const { width, height } =
      media === "image/png" ? pngDimensions(bytes) : jpegDimensions(bytes);
    if (width !== AGENT_ICON_SIZE || height !== AGENT_ICON_SIZE) {
      throw new Error("Icon dimensions");
    }
    normalized = prepareAttachment(bytes, media);
  } catch {
    throw new TaskError(415, "PNG または JPEG の画像を選び直してください。");
  }
  if (normalized.length > AGENT_ICON_MAX_BYTES) {
    throw new TaskError(413, "アイコン画像を小さくしてもう一度お試しください。");
  }
  const revision = crypto.randomUUID();
  const data = normalized.toString("base64");
  const [saved] = await db
    .insert(agentIcon)
    .select(
      db
        .select({
          agentId: agent.id,
          revision: sql<string>`${revision}`.as("revision"),
          media: sql<AgentIconMedia>`${media}`.as("media"),
          data: sql<string>`${data}`.as("data"),
        })
        .from(agent)
        .where(activeAgentOnBoard(boardId, agentId)),
    )
    .onConflictDoUpdate({
      target: agentIcon.agentId,
      set: { revision, media, data },
    })
    .returning({ revision: agentIcon.revision });
  if (!saved) missing();
  return saved.revision;
}

export async function removeAgentIcon(
  db: TaskDatabase,
  boardId: string,
  agentId: string,
): Promise<null> {
  const [found] = await db
    .select({ id: agent.id })
    .from(agent)
    .where(activeAgentOnBoard(boardId, agentId))
    .limit(1);
  if (!found) missing();
  await db.delete(agentIcon).where(eq(agentIcon.agentId, agentId));
  return null;
}
