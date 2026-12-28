// Single source of truth for the curated Mobile Safari (WebKit) E2E suite.
// Keep these specs free of Chromium-only CDP dependencies so they execute natively on WebKit.
export const IOS_SAFARI_E2E_SPECS = [
  "tests/ios-safari.spec.ts",
  "tests/viewport-zoom-lock.spec.ts",
  "tests/install.spec.ts",
  "tests/workflow-voice.spec.ts",
  "tests/push-to-talk-voice.spec.ts",
  "tests/todo-keyboard.spec.ts",
  "tests/todo-binary-swipe.spec.ts",
  "tests/todo-cards.spec.ts",
  "tests/mobile-board-navigation.spec.ts",
  "tests/mobile-system-bars.spec.ts",
  "tests/schedule-calendar.spec.ts",
  "tests/gyro-parallax.spec.ts",
  "tests/shake-gesture.spec.ts",
  "tests/bottom-sheet-handedness.spec.ts",
  "tests/choice-icons.spec.ts",
  "tests/legal.spec.ts",
  "tests/detail-layout.spec.ts",
] as const;
