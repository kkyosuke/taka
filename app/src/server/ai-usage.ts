export const gatewayModel = "gemini-flash-lite-latest";
// Extract only two bounded numeric fields and an allowlisted finish code.
export function usageOf(raw:unknown) {
  const data = (raw as {usageMetadata?:Record<string,unknown>})?.usageMetadata;
  const tokens = (v:unknown):v is number=>typeof v==="number" && Number.isSafeInteger(v) && v>=0 && v<=10000000;
  const input=data?.promptTokenCount, output=data?.candidatesTokenCount;
  return tokens(input) && tokens(output) ? {input,output} : undefined;
}
export function finishOf(raw:unknown) {
  return raw==="STOP" || raw==="MAX_TOKENS" || raw==="SAFETY" ? raw : "OTHER";
}
export type AdviceObserver = (sample: {
  result:string;
  elapsed:number;
  usage?:ReturnType<typeof usageOf>;
})=>Promise<void>;
