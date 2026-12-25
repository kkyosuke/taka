import { breeze, glide, spin, spreadWings, starlight, type Takeoff, type Celebrate } from "./companion-effects.ts";

type Illustration = `/brand/${string}.svg`;
type Scenery = `/live/${string}.svg`;

// Settings can follow the companion or keep a specific landscape across changes.
export const landscapes = [
  { id: "meadow", name: "草原", image: "/live/settings-hills.svg" },
  { id: "shore", name: "海辺", image: "/live/settings-coast.svg" },
  { id: "flowers", name: "花畑", image: "/live/settings-flower-field.svg" },
] as const;

export function landscapeFor(companion: Companion, choice?: string) {
  return landscapes.find(item => item.id === choice) ??
    landscapes.find(item => item.id === companion.landscape)!;
}

// The same catalog supplies the build-time SVG templates and the live picker.
// A new character can mix existing presets or supply its own artwork and motion.
export interface CompanionVoice {
  readonly preset: string;
  readonly label: string;
  readonly style: string;
  readonly previewPitch: number;
  readonly previewRate: number;
}

export interface Companion {
  readonly id: string;
  readonly name: string;
  readonly front: Illustration;
  readonly profile: Illustration;
  // Vertical offset in the 54px courier frame to keep the toes at the paper edge.
  readonly profileGrip?: number;
  readonly courier?: string;
  readonly greeting: string;
  readonly cheer: string;
  readonly landscape: typeof landscapes[number]["id"];
  readonly launchColor: string;
  readonly accent: string;
  readonly ink: string;
  readonly orb: {
    readonly background: string;
    readonly horizon: Scenery;
    readonly highlights: Scenery;
  };
  readonly idle: "wave" | "sway";
  readonly takeoff: Takeoff;
  readonly celebrate: Celebrate;
  readonly voice: CompanionVoice;
}

const voicePresetPattern = /^[A-Za-z][A-Za-z0-9_-]{1,63}$/;

export const hayate: Companion = {
  id: "hayate", name: "ハヤテ", front: "/brand/mascot.svg", profile: "/brand/hayate-profile.svg", profileGrip: 1, courier: "courier",
  greeting: "お疲れさま！", cheer: "やったね！",
  landscape: "meadow", launchColor: "#f5f8fd", accent: "#164dca", ink: "#133c84",
  orb: {
    background: "radial-gradient(ellipse at 50% 108%, #6dbdff, #266cf1 55%, #114ac7 91%)",
    horizon: "/live/todo-orb-clouds.svg", highlights: "/live/todo-orb-stars.svg",
  },
  idle: "wave", takeoff: breeze, celebrate: spin,
  voice: {
    preset: "Puck",
    label: "爽やかでハキハキ",
    style: "爽やかでテンポよく、親しみやすく結論から答えます。",
    previewPitch: 1.06,
    previewRate: 1.06,
  },
};

export const nagi: Companion = {
  id: "nagi", name: "ナギ", front: "/brand/nagi.svg", profile: "/brand/nagi-profile.svg", profileGrip: -4,
  greeting: "ひと休みしよう。", cheer: "よく頑張ったね。",
  landscape: "shore", launchColor: "#e7faf4", accent: "#007686", ink: "#094d64",
  orb: {
    background: "linear-gradient(#00648b, #05abb1 58%, #65dfd8)",
    horizon: "/live/todo-orb-waves.svg", highlights: "/live/todo-orb-bubbles.svg",
  },
  idle: "sway", takeoff: glide, celebrate: spreadWings,
  voice: {
    preset: "Charon",
    label: "穏やかで落ち着いた声",
    style: "穏やかで落ち着いたテンポで、安心感のある口調で簡潔に答えます。",
    previewPitch: 0.9,
    previewRate: 0.94,
  },
};

export const akane: Companion = {
  id: "akane", name: "アカネ", front: "/brand/akane.svg", profile: "/brand/akane-profile.svg", profileGrip: -3.25,
  greeting: "ひと息つこう！", cheer: "きらっと完了！",
  landscape: "flowers", launchColor: "#fff0f5", accent: "#aa275f", ink: "#772145",
  orb: {
    background: "radial-gradient(ellipse at 50% 108%, #ffb2ba, #d74985 56%, #87326a 92%)",
    horizon: "/live/todo-orb-clouds.svg", highlights: "/live/todo-orb-stars.svg",
  },
  idle: "wave", takeoff: starlight, celebrate: spin,
  voice: {
    preset: "Aoede",
    label: "明るく軽やかな声",
    style: "明るく軽やかで、前向きに寄り添う口調で簡潔に答えます。",
    previewPitch: 1.18,
    previewRate: 1.04,
  },
};

function validVoice(voice: CompanionVoice | undefined): boolean {
  if (!voice) return false;
  return (
    voicePresetPattern.test(voice.preset) &&
    voice.label.trim().length > 0 &&
    voice.style.trim().length > 0 &&
    Number.isFinite(voice.previewPitch) &&
    voice.previewPitch >= 0.5 &&
    voice.previewPitch <= 2.0 &&
    Number.isFinite(voice.previewRate) &&
    voice.previewRate >= 0.5 &&
    voice.previewRate <= 2.0
  );
}

export function createCatalog(characters: readonly Companion[], defaultId: string) {
  const options = Object.freeze([...characters]);
  const entries = new Map(options.map(item => [item.id, item]));
  const fallback = entries.get(defaultId);
  if (
    !fallback ||
    entries.size !== options.length ||
    options.some(item => !/^[a-z][a-z0-9-]*$/.test(item.id) || !validVoice(item.voice))
  ) {
    throw new Error("Companion IDs and voices must be safe, unique and include the default");
  }
  const resolve = (id?: string) => entries.get(id ?? "") ?? fallback;
  function step(id: string, direction: number) {
    const index = options.indexOf(resolve(id));
    return options[(index + options.length + direction) % options.length];
  }
  return { options, fallback, resolve, step };
}

export const catalog = createCatalog([hayate, nagi, akane], hayate.id);
