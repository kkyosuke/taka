import { catalog, type Companion } from "./companions.ts";
export { homeCookie, homeLaunch, homeScreen } from "../shared/home-screen.ts";

// Browser callers expect the full UI Companion (with takeoff/celebrate motion).
export const homeChoice = (id?: string): Companion | undefined =>
  catalog.options.find(entry => entry.id === id);
