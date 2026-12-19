// Small, local-only Pulumi program. No Cloudflare resources or credentials.
import { createPrivateKey, createPublicKey } from "node:crypto";
import { pushKey } from "../vapid.ts";

export const fingerprint = pushKey(process.env.TEST_KEY).apply((value) => {
  const key = createPrivateKey({ key: JSON.parse(value), format: "jwk" });
  const jwk = createPublicKey(key).export({ format: "jwk" });
  if (jwk.crv !== "P-256") throw Error("Unexpected key type");
  return jwk.x;
});
