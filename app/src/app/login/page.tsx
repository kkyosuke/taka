import type { Metadata } from "next";
import { homeLaunch } from "@/ui/home-screen";
import { noIndexRobots } from "@/shared/seo";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { boardLaunchTarget } from "@/shared/routes";
import LoginForm from "../login-form";
import { startupCompanion } from "../startup-companion";

export const metadata: Metadata = {
  title: "ログイン | TAKA",
  robots: noIndexRobots,
};

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ launch?: string }>;
}) {
  const startup = homeLaunch((await searchParams).launch);
  if (await getSession()) redirect(boardLaunchTarget(startup, true));
  return <LoginForm registering={false} startup={startup ? await startupCompanion(startup.entry) : undefined} />;
}
