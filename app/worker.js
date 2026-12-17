// Run the policy before OpenNext and, on dev, before static asset routing.
import next from "./.open-next/worker.js";
import { handleWebRequest } from "./src/server/edge.ts";
export * from "./.open-next/worker.js";

export default {
  fetch(request, env, ctx) {
    return handleWebRequest(request, env, () => next.fetch(request, env, ctx));
  },
};
