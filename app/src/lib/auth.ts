import "server-only";
import { betterAuth } from "better-auth";
import { headers } from "next/headers";
import { authOptions } from "./auth-options";

import { localDatabase } from "@/server/db/local";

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
export async function getSession() {
  const requestHeaders = await headers();
  return getAuth().api.getSession({ headers: requestHeaders });
}
