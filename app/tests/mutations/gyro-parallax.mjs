export default {
  files: {
    "gyroParallax": "public/live/gyro-parallax.js",
  },
  cases: [
    ["gyroParallax", "const MAX_TILT_DEG = 30;", "const MAX_TILT_DEG = 90;"],
    ["gyroParallax", "const DEADZONE_DEG = 1.5;", "const DEADZONE_DEG = 10;"],
    ["gyroParallax", "const x = Math.abs(dGamma) <= DEADZONE_DEG ? 0 : clamp(dGamma / MAX_TILT_DEG, -1, 1);", "const x = Math.abs(dGamma) < DEADZONE_DEG ? 0 : clamp(dGamma / MAX_TILT_DEG, -1, 1);"],
    ["gyroParallax", "x: prev.x + (target.x - prev.x) * a,", "x: prev.x,"],
    ["gyroParallax", "opts.enabled && opts.mobile && !opts.reducedMotion && !opts.hidden && !opts.hasOpenDialog,", "opts.enabled && opts.mobile && !opts.hidden && !opts.hasOpenDialog,"],
    ["gyroParallax", "!opts.hidden && !opts.hasOpenDialog,", "!opts.hidden,"],
  ],
};
