// Run the policy before OpenNext and, on dev, before static asset routing.
import next from "./.open-next/worker.js";
import { handleWebRequest } from "./src/server/edge.ts";
import { probeGateway, probePath } from "./src/server/intake-runner/probe.ts";
export * from "./.open-next/worker.js";

export default {
  fetch(request, env, ctx) {
    if (env.TAKA_STAGE === "dev" && new URL(request.url).pathname === probePath)
      return probeGateway(request, env);
    return handleWebRequest(request, env, () => next.fetch(request, env, ctx));
  },
};
