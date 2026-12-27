import { createHash } from "node:crypto";
import { emailAddress, loginAddress, loginId } from "./login-id.ts";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { passkey } from "@better-auth/passkey";
import { emailOTP } from "better-auth/plugins";
import type { BetterAuthOptions } from "better-auth";

import { eq } from "drizzle-orm";
import { userRestriction } from "../server/db/schema/operations.ts";
import { codeMinutes } from "../server/verification-email.ts";
import type { TaskDatabase } from "../server/db/queries.ts";

export function authSettings(
  db: TaskDatabase,
  mail:
    | { saveLocalCode: (email: string, otp: string) => void }
    | { sendCode: (email: string, otp: string) => Promise<void> },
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
    if (signupPolicy === "open") return true;
    if (!signupPolicy) return false;
    const hashes = signupPolicy.split(",");
    if (!hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash))) return false;
    const digest = createHash("sha256").update(email.toLowerCase()).digest("hex");
    return hashes.includes(digest);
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
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 15,
      maxPasswordLength: 128,
    },
    // Credentials are issued by the admin console only.
    disabledPaths: [
      "/sign-up/email",
      "/change-password",
      "/set-password",
      "/reset-password",
      "/request-password-reset",
      "/forget-password/email-otp",
      "/email-otp/request-password-reset",
      "/email-otp/reset-password",
      "/email-otp/verify-email",
      "/email-otp/check-verification-otp",
      "/send-verification-email",
      "/verify-email",
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const address =
          typeof ctx.body?.email === "string" ? ctx.body.email : "";
        if (ctx.path === "/sign-in/email") {
          if (!loginId(address)) throw restricted();
          return;
        }
        if (loginId(address) !== undefined) throw restricted();
        // The real email never belongs to a password-only account. When its
        // login ID is entered, show the password step instead of sending mail.
        const emailId = emailAddress(address);
        const passwordAddress = emailId && loginAddress(emailId);
        if (passwordAddress && await ctx.context.internalAdapter.findUserByEmail(passwordAddress)) {
          if (ctx.path === "/email-otp/send-verification-otp" && ctx.body.type === "sign-in")
            throw new APIError("FORBIDDEN", {
              code: "PASSWORD_REQUIRED",
              message: "Password login only",
            });
          throw restricted();
        }
        if (
          ctx.path === "/passkey/generate-register-options" ||
          ctx.path === "/passkey/verify-registration"
        ) {
          const session = await getSessionFromCtx(ctx);
          if (session && loginId(session.user.email))
            throw new APIError("FORBIDDEN", { message: "Password login only" });
        }
        if (ctx.path === "/update-user") {
          const body = ctx.body;
          if (
            !body ||
            typeof body !== "object" ||
            Array.isArray(body) ||
            Object.keys(body).some((k) => k !== "name") ||
            typeof body.name !== "string" ||
            body.name.includes("\0") ||
            !body.name.trim() ||
            body.name.length > 64
          )
            throw new APIError("BAD_REQUEST", { message: "Invalid user profile" });
          return;
        }
        if (ctx.path === "/sign-in/email-otp") {
          const body = ctx.body;
          if (body && typeof body === "object" && !Array.isArray(body)) {
            if ("image" in body && body.image !== undefined)
              throw new APIError("BAD_REQUEST", { message: "Invalid user profile" });
            if (
              "name" in body &&
              body.name !== undefined &&
              (typeof body.name !== "string" ||
                body.name.includes("\0") ||
                body.name.length > 64)
            )
              throw new APIError("BAD_REQUEST", { message: "Invalid user profile" });
          }
          return;
        }
        if (ctx.path !== "/email-otp/send-verification-otp") return;
        if (ctx.body?.type !== "sign-in")
          throw new APIError("BAD_REQUEST", { message: "Unsupported OTP purpose" });
        if (typeof ctx.body.email !== "string") return;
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
            if (loginId(user.email) !== undefined || !canRegister(user.email))
              throw restricted();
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
        expiresIn: codeMinutes * 60,
        allowedAttempts: 3,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in") throw new Error("Unsupported OTP purpose");
          if ("saveLocalCode" in mail) {
            if (!localMail) throw Error("Local email is disabled");
            mail.saveLocalCode(email, otp);
            return;
          }
          await mail.sendCode(email, otp);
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
