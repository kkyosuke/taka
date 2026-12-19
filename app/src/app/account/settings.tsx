"use client";
import { useRouter } from "next/navigation";
import AccountContent, { type AccountData } from "./content";

export default function Settings(props: AccountData) {
  const router = useRouter();
  return <AccountContent {...props} refresh={() => router.refresh()} />;
}
