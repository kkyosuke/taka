export const gatewayModel = "gemini-4-hydrogen";
export const liveGatewayModel = "gemini-live-1";
// Use the lowest supported level for the short chat and routing deadlines.
export const thinkingConfig = { thinkingLevel: "LOW" } as const;
export function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000;
}
// Extract only two bounded numeric fields and an allowlisted finish code.
export function usageOf(raw:unknown) {
  const data = (raw as {usageMetadata?:Record<string,unknown>})?.usageMetadata;
  const input=data?.promptTokenCount, output=data?.candidatesTokenCount;
  return isTokenCount(input) && isTokenCount(output) ? {input,output} : undefined;
}
export function finishOf(raw:unknown) {
  return raw==="STOP" || raw==="MAX_TOKENS" || raw==="SAFETY" ? raw : "OTHER";
}
export type AdviceObserver = (sample: {
  result:string;
  elapsed:number;
  usage?:ReturnType<typeof usageOf>;
})=>Promise<void>;
