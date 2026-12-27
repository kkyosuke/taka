// Run the policy before OpenNext.
import next from "./.open-next/worker.js";
import { applySecurityHeaders, handleWebRequest } from "./src/server/edge.ts";
import { probeGateway, probePath } from "./src/server/intake-runner/probe.ts";
import { liveProbePath, probeLiveGateway } from "./src/server/live/probe.ts";
import { handleLiveWebSocket, liveWsPath } from "./src/server/live/relay.ts";
export * from "./.open-next/worker.js";

export default {
  async fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;
    const isDev = env.TAKA_STAGE === "dev";
    if (pathname === probePath)
      return applySecurityHeaders(await probeGateway(request, env), pathname, isDev);
    if (pathname === liveProbePath)
      return applySecurityHeaders(await probeLiveGateway(request, env), pathname, isDev);
    if (pathname === liveWsPath)
      return applySecurityHeaders(await handleLiveWebSocket(request, env, { ctx }), pathname, isDev);
    return handleWebRequest(request, env, () => next.fetch(request, env, ctx));
  },
};
