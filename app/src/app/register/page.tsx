import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import LoginForm from "../login-form";

export default async function Register({
  searchParams,
}: {
  searchParams: Promise<{ launch?: string }>;
}) {
  const startup = (await searchParams).launch === "home";
  if (await getSession()) redirect(startup ? "/?launch=home#todo" : "/");
  return <LoginForm registering startup={startup} />;
}
