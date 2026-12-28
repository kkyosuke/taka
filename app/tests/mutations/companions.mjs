export default {
  files: {
    "companions": "src/shared/companions.ts",
  },
  cases: [
    ["companions", 'preset: "Achernar"', 'preset: "Charon"'],
    ["companions", 'preset: "Zephyr"', 'preset: "Aoede"'],
    ["companions", "voicePresetPattern.test(voice.preset) &&", "true &&"],
  ],
};
