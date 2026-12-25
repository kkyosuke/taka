"use client";
import { createAuthClient } from "better-auth/react";
import { emailOTPClient } from "better-auth/client/plugins";
import { passkeyClient } from "@better-auth/passkey/client";
import { clearDeviceBadge, disableDevicePush } from "../../public/live/push-device.js";

export const client = createAuthClient({
  plugins: [emailOTPClient(), passkeyClient()],
});

export async function signOut() {
  await Promise.allSettled([disableDevicePush(), clearDeviceBadge()]);
  return client.signOut();
}
