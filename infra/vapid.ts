import * as pulumi from "@pulumi/pulumi";
import { createPrivateKey } from "node:crypto";

// A resource (one per stack), not a random value evaluated on each deploy.
// Keep the managed key even when an operator temporarily supplies an override.
class PushKey extends pulumi.dynamic.Resource {
  declare readonly jwk: pulumi.Output<string>;

  constructor() {
    super(
      {
        async create() {
          const { generateKeyPairSync, randomUUID } = await import("node:crypto");
          const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
          return {
            id: randomUUID(),
            outs: { jwk: JSON.stringify(privateKey.export({ format: "jwk" })) },
          };
        },
        async diff() {
          return { changes: false };
        },
      },
      "web-push-key",
      { jwk: undefined },
      { protect: true, additionalSecretOutputs: ["jwk"] },
    );
  }
}

export function pushKey(override?: string) {
  const managed = new PushKey();
  if (!override) return managed.jwk;
  try {
    const key = createPrivateKey({ key: JSON.parse(override), format: "jwk" });
    const jwk = key.export({ format: "jwk" });
    if (jwk.crv !== "P-256") throw Error();
    return pulumi.secret(JSON.stringify(jwk));
  } catch {
    throw Error("Invalid TAKA_VAPID_JWK. Use a private P-256 JWK.");
  }
}
