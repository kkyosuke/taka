// A companion provides the same artwork roles regardless of the selected name.
// The optional courier template preserves the original character's parcel pose.
export const defaultCompanion = "hayate";
export const companions = [
  { id: "hayate", name: "ハヤテ", front: "mascot.svg", profile: "hayate-profile.svg", courier: "courier" },
  { id: "nagi", name: "ナギ", front: "nagi.svg", profile: "nagi-profile.svg" },
];

const ids = new Set(companions.map(({ id }) => id));
if (ids.size !== companions.length || !ids.has(defaultCompanion)) {
  throw new Error("Companion IDs must be unique and include the default");
}
