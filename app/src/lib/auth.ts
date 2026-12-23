import "server-only";
import { headers } from "next/headers";
import { getAuth } from "@/lib/runtime";

export { getAuth, getTaskDatabase, authSchema, billingEnv } from "@/lib/runtime";

export async function getSession() {
  const requestHeaders = await headers();
  return getAuth().api.getSession({ headers: requestHeaders });
}
