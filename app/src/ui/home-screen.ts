import { catalog, type Companion } from "./companions.ts";

// Only a known character ID can select an install asset. The cookie lets
// WebKit see the same links in the HTML before any browser scripts run.
export const homeCookie = "taka-home";
export const homeChoice = (id?: string) => catalog.options.find(entry => entry.id === id);

export function homeScreen(choice?: Companion) {
  const companion = choice ?? catalog.fallback;
  const custom = companion.id !== catalog.fallback.id;
  return {
    manifest: custom ? `/brand/taka-${companion.id}.webmanifest` : "/taka.webmanifest",
    appleIcon: choice ? `/brand/${choice.id}-180.png` : "/apple-touch-icon.png",
    launchPrefix: custom ? `/brand/${companion.id}-launch-` : "/brand/launch-",
    background: companion.launchColor,
  };
}
