import { createHash } from "node:crypto";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { passkey } from "@better-auth/passkey";
import { emailOTP } from "better-auth/plugins";
import type { BetterAuthOptions } from "better-auth";

import { eq } from "drizzle-orm";
import { userRestriction } from "../server/db/schema/operations.ts";
import type { EmailContent } from "../server/cloudflare-mail.ts";
import type { TaskDatabase } from "../server/db/queries.ts";

export function authSettings(
  db: TaskDatabase,
  mail:
    | { saveLocalCode: (email: string, otp: string) => void }
    | { send: (message: EmailContent) => Promise<void> },
  signupPolicy: string | undefined,
) {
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
  if (
    localMail &&
    (!("saveLocalCode" in mail) ||
      !local ||
      process.env.NODE_ENV === "production")
  ) {
    throw new Error("Local mail is only for localhost development.");
  }
  // Missing or malformed Worker bindings must never open registration.
  function canRegister(email: string) {
    return (
      signupPolicy === "open" ||
      createHash("sha256").update(email.toLowerCase()).digest("hex") ===
        signupPolicy
    );
  }
  function restricted() {
    return new APIError("FORBIDDEN", {
      code: "SIGNUP_RESTRICTED",
      message: "Registration is restricted",
    });
  }
  return {
    appName: "taka",
    baseURL: url.origin,
    secret,
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (
          ctx.path !== "/email-otp/send-verification-otp" ||
          ctx.body?.type !== "sign-in" ||
          typeof ctx.body.email !== "string"
        )
          return;
        const email = ctx.body.email.toLowerCase();
        if (
          !canRegister(email) &&
          !(await ctx.context.internalAdapter.findUserByEmail(email))
        )
          throw restricted();
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // Also covers OTPs issued before this deployment and other signup paths.
          before: async (user) => {
            if (!canRegister(user.email)) throw restricted();
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const [blocked] = await db
              .select({ id: userRestriction.userId })
              .from(userRestriction)
              .where(eq(userRestriction.userId, session.userId));
            if (blocked)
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
          if ("saveLocalCode" in mail) {
            if (!localMail) throw Error("Local email is disabled");
            mail.saveLocalCode(email, otp);
            return;
          }
          await mail.send({
            to: email,
            subject: "taka の確認コード",
            text: `確認コードは ${otp} です。5分以内に入力してください。\nこのコードは他の人に教えないでください。心当たりがない場合は、このメールを破棄してください。`,
          });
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
