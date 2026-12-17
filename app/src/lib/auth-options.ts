import { APIError } from "better-auth/api";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { passkey } from "@better-auth/passkey";
import { emailOTP } from "better-auth/plugins";
import type { BetterAuthOptions } from "better-auth";

// Shared by the Next.js server and the standalone migration command.
export function authOptions() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters.");
  const url = new URL(process.env.BETTER_AUTH_URL ?? "");
  const local = url.hostname === "localhost";
  if (
    url.href !== url.origin + "/" ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:"))
  ) {
    throw new Error(
      "Set BETTER_AUTH_URL to the HTTPS origin or http://localhost:<port>.",
    );
  }
  const localMail = process.env.TAKA_LOCAL_MAIL === "1";
  if (localMail && (!local || process.env.NODE_ENV === "production")) {
    throw new Error("Local mail is only for localhost development.");
  }
  const dir = process.env.TAKA_DATA_DIR || ".data";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(join(dir, "auth.sqlite"));
  database.exec(
    "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;",
  );

  return {
    appName: "taka",
    baseURL: url.origin,
    secret,
    database,
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            if (
              database
                .prepare("SELECT 1 FROM user_restriction WHERE user_id=?")
                .get(session.userId)
            )
              throw new APIError("FORBIDDEN", {
                message: "Account unavailable",
              });
          },
        },
      },
    },
    trustedOrigins: [url.origin],
    rateLimit: { enabled: true, storage: "database" },
    plugins: [
      emailOTP({
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in") throw new Error("Unsupported OTP purpose");
          if (localMail) {
            writeFileSync(
              join(dir, "last-email.txt"),
              email + "\n" + otp + "\n",
              { mode: 0o600 },
            );
            return;
          }
          const key = process.env.RESEND_API_KEY;
          const from = process.env.TAKA_EMAIL_FROM;
          if (!key || !from)
            throw new Error("Email delivery is not configured.");
          const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from,
              to: [email],
              subject: "taka の確認コード",
              text: `確認コードは ${otp} です。5分以内に入力してください。\nこのコードは他の人に教えないでください。心当たりがない場合は、このメールを破棄してください。`,
            }),
            signal: AbortSignal.timeout(10000),
          });
          if (!response.ok)
            throw new Error("Could not send verification email.");
        },
      }),
      passkey({
        rpID: url.hostname,
        rpName: "taka",
        origin: url.origin,
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
      }),
    ],
  } satisfies BetterAuthOptions;
}
