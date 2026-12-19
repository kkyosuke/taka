import areas from "./forecast-areas.json" with { type: "json" };

// The first short-range district is the representative district of the
// selected office. Use the forecast for the current JST day, never tomorrow.
export async function getForecast(code: string, now = new Date(), load = fetch) {
  if (!areas.some(([id]) => id === code)) return null;
  try {
    const response = await load(
      `https://www.jma.go.jp/bosai/forecast/data/forecast/${code}.json`,
      { signal: AbortSignal.timeout(5000), redirect: "error" },
    );
    if (!response.ok) return null;
    const data = await response.json() as Array<{
      timeSeries: Array<{
        timeDefines: string[];
        areas: Array<{ area: {name: string}; weatherCodes: string[] }>;
      }>;
    }>;
    const { timeDefines, areas: [district] } = data[0].timeSeries[0];
    if (!Array.isArray(timeDefines) || !Array.isArray(district.weatherCodes) ||
        typeof district.area.name !== "string") return null;
    const day = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0,10);
    const index = timeDefines.findIndex(time => time.startsWith(day+"T"));
    const weatherCode = district.weatherCodes[index];
    if (typeof weatherCode !== "string" || !/^[1-4]\d{2}$/.test(weatherCode)) return null;
    return { sky: ["clear","cloud","rain","snow"][Number(weatherCode[0])-1], district: district.area.name, day };
  } catch {
    return null;
  }
}
