import { breeze, glide, spin, spreadWings, starlight, type Takeoff, type Celebrate } from "./companion-effects.ts";

type Illustration = `/brand/${string}.svg`;
type Scenery = `/live/${string}.svg`;

// The same catalog supplies the build-time SVG templates and the live picker.
// A new character can mix existing presets or supply its own artwork and motion.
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
  readonly scene: {
    readonly landscape: Scenery;
    readonly accent: string;
    readonly ink: string;
    readonly daylight?: string;
    readonly nightLight?: string;
  };
  readonly orb: {
    readonly background: string;
    readonly horizon: Scenery;
    readonly highlights: Scenery;
  };
  readonly idle: "wave" | "sway";
  readonly takeoff: Takeoff;
  readonly celebrate: Celebrate;
}

export const hayate: Companion = {
  id: "hayate", name: "ハヤテ", front: "/brand/mascot.svg", profile: "/brand/hayate-profile.svg", profileGrip: 1, courier: "courier",
  greeting: "お疲れさま！", cheer: "やったね！",
  scene: { landscape: "/live/settings-hills.svg", accent: "#164dca", ink: "#133c84" },
  orb: {
    background: "radial-gradient(ellipse at 50% 108%, #6dbdff, #266cf1 55%, #114ac7 91%)",
    horizon: "/live/todo-orb-clouds.svg", highlights: "/live/todo-orb-stars.svg",
  },
  idle: "wave", takeoff: breeze, celebrate: spin,
};

export const nagi: Companion = {
  id: "nagi", name: "ナギ", front: "/brand/nagi.svg", profile: "/brand/nagi-profile.svg", profileGrip: -4,
  greeting: "ひと休みしよう。", cheer: "よく頑張ったね。",
  scene: {
    landscape: "/live/settings-coast.svg", accent: "#007686", ink: "#094d64",
    daylight: "linear-gradient(#96dfea, #cbf6f2 52%, #fff5d1)",
    // Centre of the lighthouse lantern in the landscape's viewBox.
    nightLight: "radial-gradient(circle at 81.4% 15.7%, #fffce1 3px, #ffda72aa 6px, transparent 31px)",
  },
  orb: {
    background: "linear-gradient(#00648b, #05abb1 58%, #65dfd8)",
    horizon: "/live/todo-orb-waves.svg", highlights: "/live/todo-orb-bubbles.svg",
  },
  idle: "sway", takeoff: glide, celebrate: spreadWings,
};

export const akane: Companion = {
  id: "akane", name: "アカネ", front: "/brand/akane.svg", profile: "/brand/akane-profile.svg", profileGrip: -3.25,
  greeting: "ひと息つこう！", cheer: "きらっと完了！",
  scene: {
    landscape: "/live/settings-flower-field.svg", accent: "#aa275f", ink: "#772145",
    daylight: "linear-gradient(#ffa9ca, #ffd7d9 55%, #fff1d6)",
  },
  orb: {
    background: "radial-gradient(ellipse at 50% 108%, #ffb2ba, #d74985 56%, #87326a 92%)",
    horizon: "/live/todo-orb-clouds.svg", highlights: "/live/todo-orb-stars.svg",
  },
  idle: "wave", takeoff: starlight, celebrate: spin,
};

export function createCatalog(characters: readonly Companion[], defaultId: string) {
  const options = Object.freeze([...characters]);
  const entries = new Map(options.map(item => [item.id, item]));
  const fallback = entries.get(defaultId);
  if (!fallback || entries.size !== options.length || options.some(item => !/^[a-z][a-z0-9-]*$/.test(item.id))) {
    throw new Error("Companion IDs must be safe, unique and include the default");
  }
  const resolve = (id?: string) => entries.get(id ?? "") ?? fallback;
  function step(id: string, direction: number) {
    const index = options.indexOf(resolve(id));
    return options[(index + options.length + direction) % options.length];
  }
  return { options, fallback, resolve, step };
}

export const catalog = createCatalog([hayate, nagi, akane], hayate.id);
