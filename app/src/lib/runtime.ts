import "server-only";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth-options";

import { localDatabase } from "@/server/db/local";
export { notificationMailer } from "@/server/notifications/mail";
export const authSchema = "local" as const;

function initAuth() {
  const options = authOptions();
  return { auth: betterAuth(options), db: localDatabase(options.database) };
}
const runtime = globalThis as typeof globalThis & {
  takaServices?: ReturnType<typeof initAuth>;
};
function services() {
  return (runtime.takaServices ??= initAuth());
}
export function getAuth() {
  return services().auth;
}
export function getTaskDatabase() {
  return services().db;
}
