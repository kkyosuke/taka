import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { emailAddress, loginAddress, loginId } from "../../shared/login-id.ts";
import type { TaskDatabase } from "../db/queries.ts";
import { account, user } from "../db/schema/auth.ts";
import { bad, fields, value, type Input } from "../tasks/validation.ts";

// Local Better Auth migrations use camelCase names and ISO dates.
// D1 uses the existing snake_case Drizzle tables and millisecond dates.
const localDates = () => ({ createdAt: text(), updatedAt: text() });
const localUser = sqliteTable("user", {
  id: text(),
  name: text(),
  email: text(),
  emailVerified: integer({ mode: "boolean" }),
  ...localDates(),
});
const localAccount = sqliteTable("account", {
  id: text(),
  userId: text(),
  accountId: text(),
  providerId: text(),
  password: text(),
  ...localDates(),
});

export async function credentials(
  db: TaskDatabase,
  schema: "local" | "d1",
  id: string,
  now: Date,
  input: Input,
) {
  const passwordMode = input.action === "createPasswordUser";
  fields(input, "action", "name", ...(passwordMode ? ["loginId", "password"] : ["email"]));
  const email = passwordMode
    ? loginAddress(value(input.loginId, 254))
    : emailAddress(value(input.email, 254));
  if (!email)
    bad(passwordMode ? "有効なメールアドレス、または英数字で始まる3〜64文字のIDを指定してください。" : "有効なメールアドレスを指定してください。");
  const name = value(input.name ?? "", 64, true) ||
    (loginId(email) ?? email).split("@")[0];
  const profile = { id, name, email, emailVerified: false };
  const local = schema === "local";
  const createUser = local
    ? db.insert(localUser).values({ ...profile, createdAt: now.toISOString(), updatedAt: now.toISOString() })
    : db.insert(user).values({ ...profile, createdAt: now, updatedAt: now });
  if (!passwordMode) return [createUser] as const;

  const password = input.password;
  if (
    typeof password !== "string" ||
    password.length < 15 ||
    password.length > 128 ||
    !password.trim() ||
    /[\r\n\0]/.test(password)
  )
    bad("パスワードは15〜128文字で入力してください。");

  const credential = {
    id: randomUUID(),
    userId: id,
    accountId: id,
    providerId: "credential",
    password: await hashPassword(password),
  };
  if (schema === "local") {
    const dates = {
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    return [
      createUser,
      db.insert(localAccount).values({ ...credential, ...dates }),
    ] as const;
  }
  const dates = { createdAt: now, updatedAt: now };
  return [
    createUser,
    db.insert(account).values({ ...credential, ...dates }),
  ] as const;
}
