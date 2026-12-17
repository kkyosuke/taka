import { expect, type Page } from "@playwright/test";

export async function registerAgent(page: Page, name: string) {
  const origin = new URL(page.url()).origin;
  const headers = { origin };
  const created = await page.request.post("/api/tasks/agents", {
    headers,
    data: { name },
  });
  expect(created.status()).toBe(200);
  const { id } = await created.json();
  const issued = await page.request.post("/api/tasks/agents/" + id + "/key", {
    headers,
    data: {},
  });
  expect(issued.status()).toBe(200);
  return { id, token: (await issued.json()).token };
}

export function agentClient(page: Page, token: string) {
  return async (
    path: string,
    data?: object,
    status = 200,
    method = data ? "POST" : "GET",
  ) => {
    const response = await page.request.fetch("/api/tasks" + path, {
      method,
      headers: { authorization: "Bearer " + token },
      data,
    });
    const json = await response.json();
    expect(response.status(), json.error ?? path).toBe(status);
    return json;
  };
}
