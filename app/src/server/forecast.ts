import areas from "./forecast-areas.json" with { type: "json" };

type Forecast = { sky: string; district: string; day: string };
const FORECAST_CACHE_TTL_MS = 15 * 60_000;
const FORECAST_CACHE_MAX = 64;
const forecastCache = new Map<string, { value: Forecast; expiresAt: number }>();

export function clearForecastCache() {
  forecastCache.clear();
}

// The first short-range district is the representative district of the
// selected office. Use the forecast for the current JST day, never tomorrow.
export async function getForecast(code: string, now = new Date(), load = fetch, useCache = load === fetch) {
  if (!areas.some(([id]) => id === code)) return null;
  const day = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const cacheKey = `${code}:${day}`;
  if (useCache) {
    const cached = forecastCache.get(cacheKey);
    if (cached && cached.expiresAt > now.getTime()) return cached.value;
    if (cached) forecastCache.delete(cacheKey);
  }
  try {
    const response = await load(
      `https://www.jma.go.jp/bosai/forecast/data/forecast/${code}.json`,
      { signal: AbortSignal.timeout(5000), redirect: "manual" },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const data = await response.json() as Array<{
      timeSeries: Array<{
        timeDefines: string[];
        areas: Array<{ area: {name: string}; weatherCodes: string[] }>;
      }>;
    }>;
    const { timeDefines, areas: [district] } = data[0].timeSeries[0];
    if (!Array.isArray(timeDefines) || !Array.isArray(district.weatherCodes) ||
        typeof district.area.name !== "string") return null;
    const index = timeDefines.findIndex(time => time.startsWith(day+"T"));
    const weatherCode = district.weatherCodes[index];
    if (typeof weatherCode !== "string" || !/^[1-4]\d{2}$/.test(weatherCode)) return null;
    const result: Forecast = {
      sky: ["clear","cloud","rain","snow"][Number(weatherCode[0])-1],
      district: district.area.name,
      day,
    };
    if (useCache) {
      if (forecastCache.size >= FORECAST_CACHE_MAX) {
        const oldest = forecastCache.keys().next().value;
        if (oldest !== undefined) forecastCache.delete(oldest);
      }
      forecastCache.set(cacheKey, { value: result, expiresAt: now.getTime() + FORECAST_CACHE_TTL_MS });
    }
    return result;
  } catch {
    return null;
  }
}
