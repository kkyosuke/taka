// Single source of truth for time-based rare sky phenomena (sea of clouds, aurora)
// and passing sky visitors (Taka wing-plane, crested mini-hawks, winged Taka balloon).
// Keep free of DOM/ORM/SDK dependencies.

export const skyLights = ["morning", "day", "evening", "night"] as const;
export type SkyLight = (typeof skyLights)[number];

export const skyWeathers = ["off", "clear", "cloud", "rain", "snow"] as const;
export type SkyWeather = (typeof skyWeathers)[number];

export const rareSkies = ["sea-of-clouds", "aurora"] as const;
export type RareSky = (typeof rareSkies)[number];

export const skyVisitors = ["plane", "birds", "balloon"] as const;
export type SkyVisitor = (typeof skyVisitors)[number];

export const SEA_OF_CLOUDS_CHANCE = 0.15;
export const AURORA_CHANCE = 0.15;
export const VISITOR_SPAWN_CHANCE = 0.55;
export const PLANE_SHARE_DAYTIME = 0.38;
export const BALLOON_SHARE_DAYTIME = 0.22;
export const NIGHT_PLANE_CHANCE = 0.24;
export const NIGHT_BALLOON_CHANCE = 0.11;

export function isSkyLight(value: unknown): value is SkyLight {
  return typeof value === "string" && (skyLights as readonly string[]).includes(value);
}

export function isSkyWeather(value: unknown): value is SkyWeather {
  return typeof value === "string" && (skyWeathers as readonly string[]).includes(value);
}

export function isSkyVisitor(value: unknown): value is SkyVisitor {
  return typeof value === "string" && (skyVisitors as readonly string[]).includes(value);
}

function isUnitRoll(roll: number): boolean {
  return typeof roll === "number" && Number.isFinite(roll) && roll >= 0 && roll < 1;
}

export function rareSkyBucket(light: unknown, weather: unknown): string {
  const safeLight: SkyLight = isSkyLight(light) ? light : "day";
  const safeWeather: SkyWeather = isSkyWeather(weather) ? weather : "off";
  return `${safeLight}:${safeWeather}`;
}

export function selectRareSky(
  light: unknown,
  weather: unknown,
  roll: number,
): RareSky | null {
  if (!isUnitRoll(roll) || !isSkyLight(light)) return null;
  const safeWeather: SkyWeather = isSkyWeather(weather) ? weather : "off";
  if (safeWeather === "rain" || safeWeather === "snow") return null;

  if (light === "night") {
    if (safeWeather === "cloud") return null;
    return roll < AURORA_CHANCE ? "aurora" : null;
  }

  if (light === "morning" || light === "evening") {
    return roll < SEA_OF_CLOUDS_CHANCE ? "sea-of-clouds" : null;
  }

  return null;
}

export function selectSkyVisitor(
  light: unknown,
  weather: unknown,
  roll: number,
): SkyVisitor | null {
  if (!isUnitRoll(roll) || !isSkyLight(light)) return null;
  const safeWeather: SkyWeather = isSkyWeather(weather) ? weather : "off";
  if (safeWeather === "rain" || safeWeather === "snow") return null;

  if (light === "night") {
    if (roll < NIGHT_PLANE_CHANCE) return "plane";
    if (roll < NIGHT_PLANE_CHANCE + NIGHT_BALLOON_CHANCE) return "balloon";
    return null;
  }

  if (roll >= VISITOR_SPAWN_CHANCE) return null;
  const planeCutoff = VISITOR_SPAWN_CHANCE * PLANE_SHARE_DAYTIME;
  if (roll < planeCutoff) return "plane";
  if (roll < planeCutoff + VISITOR_SPAWN_CHANCE * BALLOON_SHARE_DAYTIME) return "balloon";
  return "birds";
}
