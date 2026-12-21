import { homeLaunch } from "@/ui/home-screen";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import LoginForm from "../login-form";
import { startupCompanion } from "../startup-companion";

export default async function Register({
  searchParams,
}: {
  searchParams: Promise<{ launch?: string }>;
}) {
  const startup = homeLaunch((await searchParams).launch);
  if (await getSession()) redirect(startup ? "/" + startup.entry : "/");
  return <LoginForm registering startup={startup ? await startupCompanion(startup.entry) : undefined} />;
}
