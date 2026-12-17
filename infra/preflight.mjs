import { deployment, stateBucket } from "./config.ts";

// stdout is the validated bucket name. Diagnostics must never include values.
const env = process.env;
function problem(message) {
  console.error("::error title=Deployment settings::" + message);
  process.exitCode = 1;
}
for (const [key, setting] of [
  ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_TOKEN"],
  ["AWS_ACCESS_KEY_ID", "R2_ACCESS_KEY_ID"],
  ["AWS_SECRET_ACCESS_KEY", "R2_SECRET_ACCESS_KEY"],
  ["PULUMI_CONFIG_PASSPHRASE", "PULUMI_CONFIG_PASSPHRASE"],
]) {
  if (!env[key]) problem("Missing " + setting);
}
try {
  deployment(env, process.argv[2]);
} catch (error) {
  problem(error.message);
}
try {
  console.log(stateBucket(env.R2_STATE_BUCKET, env.CLOUDFLARE_ACCOUNT_ID));
} catch (error) {
  problem(error.message);
}
