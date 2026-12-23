import assert from "node:assert/strict";
import { test } from "node:test";
import { clearForecastCache, getForecast } from "../../src/server/forecast.ts";
import offices from "../../src/server/forecast-areas.json" with { type: "json" };

const midnightJst = new Date("2026-12-18T15:00:00Z");
const forecast = (weather: unknown) => Response.json([{
  timeSeries: [{
    timeDefines: ["2026-12-18T17:00:00+09:00", "2026-12-19T00:00:00+09:00"],
    areas: [{ area: {name:"東京地方"}, weatherCodes: ["101", weather] }],
  }],
}]);

test("気象庁の地域と日本時間の当日だけを参照する", async () => {
  assert.equal(new Set(offices.map(([id]) => id)).size,47);
  for (const [code, sky] of [["100","clear"],["201","cloud"],["301","rain"],["400","snow"]]) {
    let target;
    const result = await getForecast("130000",midnightJst,async url => {
      target = url;
      return forecast(code);
    });
    assert.equal(target,"https://www.jma.go.jp/bosai/forecast/data/forecast/130000.json");
    assert.deepEqual(result,{sky,day:"2026-12-19",district:"東京地方"});
  }
});

test("未知の地域では外部通信をせず、欠測・不正値・通信障害では時刻表示に戻せる", async () => {
  let calls = 0;
  assert.equal(await getForecast("999999",midnightJst,async () => { calls++; return forecast("400"); }),null);
  assert.equal(calls,0);
  for (const body of [forecast("500"),forecast("4"),forecast(400),Response.json([]),Response.error()]) {
    assert.equal(await getForecast("130000",midnightJst,async () => body),null);
  }
  assert.equal(await getForecast("130000",new Date("2026-12-20"),async () => forecast("400")),null);
  assert.equal(await getForecast("130000",midnightJst,async () => {throw new Error("timeout");}),null);
});

test("天気予報キャッシュは 15 分以内だけ再利用し、期限切れ・日付切替・取得失敗時は再取得する", async () => {
  clearForecastCache();
  let calls = 0;
  const loader = (code: string) => async () => {
    calls++;
    return forecast(code);
  };
  // 1. Failure is never cached.
  assert.equal(await getForecast("130000", midnightJst, async () => { calls++; return Response.error(); }, true), null);
  assert.equal(calls, 1);

  // 2. Successful fetch is cached for < 15 minutes.
  const first = await getForecast("130000", midnightJst, loader("100"), true);
  assert.deepEqual(first, { sky: "clear", day: "2026-12-19", district: "東京地方" });
  assert.equal(calls, 2);

  const withinTtl = await getForecast("130000", new Date(midnightJst.getTime() + 15 * 60_000 - 1), loader("301"), true);
  assert.deepEqual(withinTtl, first);
  assert.equal(calls, 2);

  // 3. At exact 15m00s boundary, cache expires and re-fetches.
  const expired = await getForecast("130000", new Date(midnightJst.getTime() + 15 * 60_000), loader("301"), true);
  assert.deepEqual(expired, { sky: "rain", day: "2026-12-19", district: "東京地方" });
  assert.equal(calls, 3);

  // 4. Different JST day uses a distinct cache entry.
  const nextDay = new Date("2026-12-19T15:00:00Z");
  const nextRes = await getForecast("130000", nextDay, async () => {
    calls++;
    return Response.json([{
      timeSeries: [{
        timeDefines: ["2026-12-20T00:00:00+09:00"],
        areas: [{ area: { name: "東京地方" }, weatherCodes: ["201"] }],
      }],
    }]);
  }, true);
  assert.deepEqual(nextRes, { sky: "cloud", day: "2026-12-20", district: "東京地方" });
  assert.equal(calls, 4);
  clearForecastCache();
});
