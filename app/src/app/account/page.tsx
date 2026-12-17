import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth, getSession } from "@/lib/auth";
import Settings from "./settings";

export default async function Account() {
  const session = await getSession();
  if (!session) redirect("/login");
  const keys = await getAuth().api.listPasskeys({ headers: await headers() });
  return (
    <Settings
      email={session.user.email}
      name={session.user.name}
      keys={keys.map(({ id, name, createdAt }) => ({
        id,
        name: name || "パスキー",
        date: new Date(createdAt).toLocaleDateString("ja-JP", {
          timeZone: "Asia/Tokyo",
        }),
      }))}
    />
  );
}
