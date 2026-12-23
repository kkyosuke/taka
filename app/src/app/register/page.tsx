import { homeLaunch } from "@/ui/home-screen";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { boardLaunchTarget } from "@/shared/routes";
import LoginForm from "../login-form";
import { startupCompanion } from "../startup-companion";

export default async function Register({
  searchParams,
}: {
  searchParams: Promise<{ launch?: string }>;
}) {
  const startup = homeLaunch((await searchParams).launch);
  if (await getSession()) redirect(boardLaunchTarget(startup, true));
  return <LoginForm registering startup={startup ? await startupCompanion(startup.entry) : undefined} />;
}
