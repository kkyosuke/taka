// OpenNext inlines all .env files (including development) in next-env.mjs.
import { readdirSync } from "node:fs";
for (const dir of [".", ".."]) {
  if (
    readdirSync(dir).some(
      (name) =>
        /^\.(env|dev\.vars)(\.|$)/.test(name) && name !== ".env.example",
    )
  ) {
    throw Error(
      "Build the Worker in a clean checkout without .env or .dev.vars files",
    );
  }
}
