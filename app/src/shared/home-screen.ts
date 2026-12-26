import { catalog, type CompanionProfile } from "./companions.ts";

// Only a known character ID can select an install asset. The cookie lets
// WebKit see the same links in the HTML before any browser scripts run.
export const homeCookie = "taka-home";
export const homeChoice = (id?: string) => catalog.options.find(entry => entry.id === id);

// Only known launch actions survive login or consent. Never accept a redirect URL.
export function homeLaunch(action: unknown) {
  if (action !== "home" && action !== "ask" && action !== "create" &&
      action !== "reply" && action !== "today") return;
  const query = "?launch=" + action;
  return { query, entry: action === "home" ? query + "#todo" : query };
}

export function homeScreen(choice?: Pick<CompanionProfile, "id" | "launchColor">) {
  const companion = choice ?? catalog.fallback;
  const custom = companion.id !== catalog.fallback.id;
  return {
    manifest: custom ? `/brand/taka-${companion.id}.webmanifest` : "/taka.webmanifest",
    appleIcon: choice ? `/brand/${choice.id}-180.png` : "/apple-touch-icon.png",
    launchPrefix: custom ? `/brand/${companion.id}-launch-` : "/brand/launch-",
    background: companion.launchColor,
  };
}
