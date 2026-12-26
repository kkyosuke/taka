export type Actor = { boardId: string } & (
  | { userId: string; agentId?: never }
  | { agentId: string; userId?: never }
);
