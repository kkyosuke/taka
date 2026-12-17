import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  isJSONRPCRequest,
  isJSONRPCResultResponse,
} from "@modelcontextprotocol/sdk/types.js";

const url = URL.parse(process.env.TAKA_MCP_URL ?? "");
const token = process.env.TAKA_API_KEY;
if (
  !url ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  (url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )) ||
  !token ||
  !/^taka_[A-Za-z0-9_-]{43}$/.test(token)
) {
  console.error(
    "TAKA_MCP_URL (HTTPS or local HTTP) and TAKA_API_KEY are required.",
  );
  process.exit(1);
}

const local = new StdioServerTransport();
const remote = new StreamableHTTPClientTransport(url, {
  requestInit: { headers: { Authorization: "Bearer " + token } },
  fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
});
remote.onmessage = (message) => {
  if (
    isJSONRPCResultResponse(message) &&
    typeof message.result.protocolVersion === "string"
  ) {
    remote.setProtocolVersion(message.result.protocolVersion);
  }
  void local.send(message);
};
local.onmessage = async (message) => {
  try {
    await remote.send(message);
  } catch {
    // Never print upstream payloads, headers or credentials to the client or stderr.
    if (isJSONRPCRequest(message))
      await local.send({
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: -32000,
          message:
            "taka に接続できません。接続先と API キーを確認してください。",
        },
      });
  }
};
process.stdin.once("end", () => void remote.close());
await remote.start();
await local.start();
