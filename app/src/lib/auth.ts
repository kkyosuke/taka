import "server-only";
import { betterAuth } from "better-auth";
import { headers } from "next/headers";
import { authOptions } from "./auth-options";

function initAuth() {
  return betterAuth(authOptions());
}
const runtime = globalThis as typeof globalThis & {
  takaAuth?: ReturnType<typeof initAuth>;
};
export function getAuth() {
  return (runtime.takaAuth ??= initAuth());
}
export async function getSession() {
  const requestHeaders = await headers();
  return getAuth().api.getSession({ headers: requestHeaders });
}
