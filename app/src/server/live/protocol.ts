// Pure Gemini Live API (BidiGenerateContent WebSocket) message builders and parsers.
// Keep free of SDK, ORM, or runtime globals so it can be shared and tested cleanly.
import { isTokenCount } from "../ai-usage.ts";

export const LIVE_INPUT_SAMPLE_RATE = 16_000;
export const LIVE_OUTPUT_SAMPLE_RATE = 24_000;
export const LIVE_MAX_MESSAGE_BYTES = 524_288;

const modelPattern = /^gemini-[a-z0-9.-]{1,70}$/;
const voiceNamePattern = /^[A-Za-z][A-Za-z0-9_-]{1,63}$/;
const base64Pattern = /^[A-Za-z0-9+/=]+$/;

export type LiveModality = "AUDIO" | "TEXT";

export type LiveToolDeclaration = Readonly<{
  name: string;
  description?: string;
  behavior?: "BLOCKING" | "NON_BLOCKING";
  parametersJsonSchema?: Record<string, unknown>;
  parameters?: Record<string, unknown>;
}>;

export type LiveSetupOptions = Readonly<{
  model: string;
  modalities: readonly LiveModality[];
  voiceName?: string;
  systemInstruction?: string;
  tools?: readonly LiveToolDeclaration[];
  transcribeInput?: boolean;
  transcribeOutput?: boolean;
}>;

export function isValidLiveVoiceName(value: unknown): value is string {
  return typeof value === "string" && voiceNamePattern.test(value);
}

export function buildLiveSetupMessage(options: LiveSetupOptions) {
  if (!modelPattern.test(options.model)) {
    throw new Error("Invalid Gemini Live model name");
  }
  if (!options.modalities.length || options.modalities.some((m) => m !== "AUDIO" && m !== "TEXT")) {
    throw new Error("Invalid Gemini Live response modalities");
  }
  if (options.voiceName !== undefined && !isValidLiveVoiceName(options.voiceName)) {
    throw new Error("Invalid Gemini Live voice name");
  }
  const generationConfig: Record<string, unknown> = {
    responseModalities: [...options.modalities],
  };
  if (options.voiceName && options.modalities.includes("AUDIO")) {
    generationConfig.speechConfig = {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: options.voiceName,
        },
      },
    };
  }
  const setup: Record<string, unknown> = {
    model: `models/${options.model}`,
    generationConfig,
  };
  if (options.systemInstruction) {
    setup.systemInstruction = {
      parts: [{ text: options.systemInstruction }],
    };
  }
  if (options.tools?.length) {
    setup.tools = [{ functionDeclarations: options.tools }];
  }
  if (options.transcribeInput) {
    setup.inputAudioTranscription = {};
  }
  if (options.transcribeOutput) {
    setup.outputAudioTranscription = {};
  }
  return { setup };
}

export function buildLiveAudioChunk(pcmBase64: string, sampleRate = LIVE_INPUT_SAMPLE_RATE) {
  if (sampleRate !== LIVE_INPUT_SAMPLE_RATE) {
    throw new Error("Gemini Live audio input must use 16kHz PCM");
  }
  if (!pcmBase64 || pcmBase64.length > 200_000 || !base64Pattern.test(pcmBase64)) {
    throw new Error("Invalid PCM base64 audio payload");
  }
  return {
    realtimeInput: {
      audio: {
        mimeType: `audio/pcm;rate=${sampleRate}`,
        data: pcmBase64,
      },
    },
  };
}

export function buildLiveRealtimeText(text: string) {
  const clean = text.trim();
  if (!clean || clean.length > 4000 || clean.includes("\0")) {
    throw new Error("Invalid live text message");
  }
  return {
    realtimeInput: {
      text: clean,
    },
  };
}

export function buildLiveClientText(text: string, turnComplete = true) {
  const clean = text.trim();
  if (!clean || clean.length > 4000 || clean.includes("\0")) {
    throw new Error("Invalid live text message");
  }
  return {
    clientContent: {
      turns: [{ role: "user", parts: [{ text: clean }] }],
      turnComplete,
    },
  };
}

export function buildLiveToolResponse(
  responses: readonly { id?: string; name: string; response: unknown }[],
) {
  if (!responses.length) throw new Error("Empty tool response list");
  return {
    toolResponse: {
      functionResponses: responses.map(({ id, name, response }) => ({
        ...(id ? { id } : {}),
        name,
        response,
      })),
    },
  };
}

export type LiveAudioPart = Readonly<{ data: string; mimeType: string }>;
export type LiveFunctionCall = Readonly<{ id?: string; name: string; args: unknown }>;

export type LiveMessageData = string | ArrayBuffer | Uint8Array | Blob;

export type LiveUsage = Readonly<{ input: number; output: number; total?: number }>;

export type ParsedLiveServerMessage =
  | { kind: "setupComplete"; usage?: LiveUsage }
  | {
      kind: "serverContent";
      audioChunks: LiveAudioPart[];
      text: string;
      inputTranscript?: string;
      outputTranscript?: string;
      turnComplete: boolean;
      interrupted: boolean;
      usage?: LiveUsage;
    }
  | { kind: "toolCall"; calls: LiveFunctionCall[]; usage?: LiveUsage }
  | { kind: "toolCallCancellation"; ids: string[]; usage?: LiveUsage }
  | { kind: "goAway"; timeLeft?: string; usage?: LiveUsage }
  | { kind: "usage"; input: number; output: number; total?: number }
  | { kind: "error"; code?: string }
  | { kind: "unknown" };

const safeErrorCodePattern = /^[A-Za-z0-9_-]{1,32}$/;

function extractSafeErrorCode(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 999_999) {
    return String(value);
  }
  if (typeof value === "string" && safeErrorCodePattern.test(value)) {
    return value;
  }
  return undefined;
}

export function isLiveBlob(raw: unknown): raw is Blob {
  return typeof Blob !== "undefined" && raw instanceof Blob;
}

export async function readLiveMessageData(
  raw: LiveMessageData,
  maxBytes = LIVE_MAX_MESSAGE_BYTES,
): Promise<string | ArrayBuffer | Uint8Array | undefined> {
  if (typeof raw === "string") return raw;
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    return raw instanceof ArrayBuffer
      ? raw
      : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (isLiveBlob(raw)) {
    if (raw.size > maxBytes) return undefined;
    try {
      return await raw.arrayBuffer();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function decodeLiveTextFrame(
  raw: string | ArrayBuffer | Uint8Array,
  maxBytes = LIVE_MAX_MESSAGE_BYTES,
): string | undefined {
  if (typeof raw === "string") {
    return Buffer.byteLength(raw, "utf8") <= maxBytes ? raw : undefined;
  }
  let bytes: Uint8Array;
  if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  } else if (ArrayBuffer.isView(raw)) {
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  } else {
    return undefined;
  }
  if (bytes.byteLength > maxBytes) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function extractLiveUsage(record: Record<string, unknown>): LiveUsage | undefined {
  if (!record.usageMetadata || typeof record.usageMetadata !== "object" || Array.isArray(record.usageMetadata)) {
    return undefined;
  }
  const meta = record.usageMetadata as Record<string, unknown>;
  const rawInput = meta.promptTokenCount;
  const rawOutput = meta.responseTokenCount ?? meta.candidatesTokenCount;
  const rawTotal = meta.totalTokenCount;
  const hasInput = isTokenCount(rawInput);
  const hasOutput = isTokenCount(rawOutput);
  const hasTotal = isTokenCount(rawTotal);
  if (!hasInput && !hasTotal) return undefined;
  const output = hasOutput ? rawOutput : 0;
  const input = hasInput ? rawInput : Math.max(0, (rawTotal as number) - output);
  return {
    input,
    output,
    ...(hasTotal ? { total: rawTotal } : {}),
  };
}

export function parseLiveServerMessage(
  raw: string | ArrayBuffer | Uint8Array,
): ParsedLiveServerMessage | undefined {
  const decoded = decodeLiveTextFrame(raw, LIVE_MAX_MESSAGE_BYTES);
  if (!decoded) return undefined;
  let msg: unknown;
  try {
    msg = JSON.parse(decoded);
  } catch {
    return undefined;
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return undefined;
  const record = msg as Record<string, unknown>;
  const usage = extractLiveUsage(record);

  if (record.setupComplete !== undefined) {
    return { kind: "setupComplete", ...(usage ? { usage } : {}) };
  }

  if (record.error && typeof record.error === "object" && !Array.isArray(record.error)) {
    const err = record.error as { code?: unknown; status?: unknown };
    const code = extractSafeErrorCode(err.code) ?? extractSafeErrorCode(err.status);
    return { kind: "error", ...(code ? { code } : {}) };
  }

  if (record.success === false && Array.isArray(record.errors) && record.errors.length > 0) {
    const first = record.errors[0];
    const code =
      first && typeof first === "object"
        ? extractSafeErrorCode((first as { code?: unknown }).code)
        : undefined;
    return { kind: "error", ...(code ? { code } : {}) };
  }

  if (record.goAway && typeof record.goAway === "object") {
    const timeLeft = (record.goAway as { timeLeft?: unknown }).timeLeft;
    return { kind: "goAway", ...(typeof timeLeft === "string" ? { timeLeft } : {}), ...(usage ? { usage } : {}) };
  }

  if (record.toolCallCancellation && typeof record.toolCallCancellation === "object") {
    const ids = (record.toolCallCancellation as { ids?: unknown }).ids;
    return {
      kind: "toolCallCancellation",
      ids: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [],
      ...(usage ? { usage } : {}),
    };
  }

  if (record.toolCall && typeof record.toolCall === "object") {
    const rawCalls = (record.toolCall as { functionCalls?: unknown }).functionCalls;
    if (!Array.isArray(rawCalls)) return usage ? { kind: "usage", ...usage } : { kind: "unknown" };
    const calls: LiveFunctionCall[] = [];
    for (const item of rawCalls) {
      if (!item || typeof item !== "object") continue;
      const entry = item as { id?: unknown; name?: unknown; args?: unknown };
      if (typeof entry.name !== "string" || !entry.name) continue;
      calls.push({
        ...(typeof entry.id === "string" ? { id: entry.id } : {}),
        name: entry.name,
        args: entry.args ?? {},
      });
    }
    return calls.length
      ? { kind: "toolCall", calls, ...(usage ? { usage } : {}) }
      : usage
        ? { kind: "usage", ...usage }
        : { kind: "unknown" };
  }

  if (record.serverContent && typeof record.serverContent === "object") {
    const sc = record.serverContent as {
      modelTurn?: { parts?: unknown[] };
      inputTranscription?: { text?: unknown };
      outputTranscription?: { text?: unknown };
      turnComplete?: unknown;
      interrupted?: unknown;
    };
    const audioChunks: LiveAudioPart[] = [];
    const texts: string[] = [];
    if (Array.isArray(sc.modelTurn?.parts)) {
      for (const part of sc.modelTurn.parts) {
        if (!part || typeof part !== "object") continue;
        const p = part as {
          thought?: unknown;
          text?: unknown;
          inlineData?: { mimeType?: unknown; data?: unknown };
        };
        if (p.thought) continue;
        if (typeof p.text === "string" && p.text && !p.text.includes("\0")) {
          texts.push(p.text);
        }
        if (
          p.inlineData &&
          typeof p.inlineData.mimeType === "string" &&
          p.inlineData.mimeType.startsWith("audio/pcm") &&
          typeof p.inlineData.data === "string" &&
          p.inlineData.data.length > 0
        ) {
          audioChunks.push({ mimeType: p.inlineData.mimeType, data: p.inlineData.data });
        }
      }
    }
    const inputTranscript =
      typeof sc.inputTranscription?.text === "string" && !sc.inputTranscription.text.includes("\0")
        ? sc.inputTranscription.text
        : undefined;
    const outputTranscript =
      typeof sc.outputTranscription?.text === "string" && !sc.outputTranscription.text.includes("\0")
        ? sc.outputTranscription.text
        : undefined;
    return {
      kind: "serverContent",
      audioChunks,
      text: texts.join(""),
      ...(inputTranscript !== undefined ? { inputTranscript } : {}),
      ...(outputTranscript !== undefined ? { outputTranscript } : {}),
      turnComplete: sc.turnComplete === true,
      interrupted: sc.interrupted === true,
      ...(usage ? { usage } : {}),
    };
  }

  if (usage) {
    return { kind: "usage", ...usage };
  }

  return { kind: "unknown" };
}
