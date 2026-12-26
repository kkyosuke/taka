import { cookies } from "next/headers";
import { catalog } from "@/shared/companions";
import { homeChoice, homeCookie } from "@/shared/home-screen";

export async function savedHomeCompanion() {
  return homeChoice((await cookies()).get(homeCookie)?.value);
}

// Only presentation data and the validated launch suffix cross into the client.
export async function startupCompanion(entry: string) {
  const { name, front, launchColor } = await savedHomeCompanion() ?? catalog.fallback;
  return { name, front, launchColor, entry };
}

export type StartupCompanion = Awaited<ReturnType<typeof startupCompanion>>;
