import { breeze, glide, spin, spreadWings, starlight, type Takeoff, type Celebrate } from "./companion-effects.ts";
import {
  akaneProfile,
  createCatalog,
  hayateProfile,
  landscapeFor,
  landscapes,
  nagiProfile,
  type CompanionProfile,
  type CompanionVoice,
} from "../shared/companions.ts";

export { createCatalog, landscapeFor, landscapes, type CompanionProfile, type CompanionVoice };

// Browser companions extend shared metadata with DOM takeoff and celebration effects.
export interface Companion extends CompanionProfile {
  readonly takeoff: Takeoff;
  readonly celebrate: Celebrate;
}

export const hayate: Companion = { ...hayateProfile, takeoff: breeze, celebrate: spin };
export const nagi: Companion = { ...nagiProfile, takeoff: glide, celebrate: spreadWings };
export const akane: Companion = { ...akaneProfile, takeoff: starlight, celebrate: spin };

export const catalog = createCatalog([hayate, nagi, akane], hayate.id);
