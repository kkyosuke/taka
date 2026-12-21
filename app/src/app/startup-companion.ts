import { cookies } from "next/headers";
import { catalog } from "@/ui/companions";
import { homeChoice, homeCookie } from "@/ui/home-screen";

export async function savedHomeCompanion() {
  return homeChoice((await cookies()).get(homeCookie)?.value);
}

// Only presentation data crosses into the login and consent client components.
export async function startupCompanion() {
  const { name, front, launchColor } = await savedHomeCompanion() ?? catalog.fallback;
  return { name, front, launchColor };
}

export type StartupCompanion = Awaited<ReturnType<typeof startupCompanion>>;
