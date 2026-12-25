// Run the policy before OpenNext.
import next from "./.open-next/worker.js";
import { handleWebRequest } from "./src/server/edge.ts";
import { probeGateway, probePath } from "./src/server/intake-runner/probe.ts";
import { liveProbePath, probeLiveGateway } from "./src/server/live/probe.ts";
export * from "./.open-next/worker.js";

export default {
  fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;
    if (pathname === probePath)
      return probeGateway(request, env);
    if (pathname === liveProbePath)
      return probeLiveGateway(request, env);
    return handleWebRequest(request, env, () => next.fetch(request, env, ctx));
  },
};
