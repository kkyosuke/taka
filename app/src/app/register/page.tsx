import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import LoginForm from "../login-form";

export default async function Register() {
  if (await getSession()) redirect("/");
  return <LoginForm registering />;
}
