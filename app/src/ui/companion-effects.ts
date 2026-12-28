import { resolvePlanId, type PlanId } from "../shared/plans.ts";

// Coordinates are sampled from the board's flight path, in viewport pixels.
// Effects never move the actual landing target or delay an action.
type Path = (timeMs: number) => number[];
export interface Takeoff {
  readonly duration: number;
  bend(width: number): number;
  trail(layer: HTMLElement, path: Path): void;
}
export type Celebrate = (bird: SVGSVGElement, burst: HTMLElement, plan?: PlanId) => Animation[];

function particle(layer: HTMLElement, kind: string, [x, y]: number[], delay: number, duration: number, end: string) {
  const effect = document.createElement("i");
  effect.className = kind;
  effect.style.left = x + "px";
  effect.style.top = y + "px";
  layer.append(effect);
  effect.animate([
    { opacity: 0, transform: "scale(.45)" },
    { opacity: 1, transform: "scale(1)", offset: .3 },
    { opacity: 0, transform: end },
  ], { delay, duration, fill: "both" });
}

function wake(layer: HTMLElement, path: Path, duration: number, bubbles: boolean) {
  for (let i = 0; i < 12; i++) {
    const time = duration * (.08 + i * .046);
    const [x, y] = path(time);
    const side = i % 2 ? 1 : -1;
    const kind = bubbles ? "bubble" : i % 3 ? "spark" : "wind";
    particle(layer, kind, [x + side * (11 + i * 7 % 25), y], time, duration * .39,
      `translate(${side * 13}px,${bubbles ? -27 : 22}px) scale(.5)`);
  }
}

export const breeze: Takeoff = {
  duration: 540,
  bend: () => -24,
  trail(layer, path) { wake(layer, path, this.duration, false); },
};

export const glide: Takeoff = {
  duration: 760,
  bend: width => -Math.min(90, width * .24),
  trail(layer, path) {
    for (const delay of [45, 135]) particle(layer, "ripple", path(0), delay, 470, "scale(2.8)");
    wake(layer, path, this.duration, true);
  },
};

export const starlight: Takeoff = {
  duration: 640,
  bend: width => -Math.min(62, width * .18),
  trail(layer, path) {
    for (let i = 0; i < 9; i++) {
      const time = this.duration * (.1 + i * .061);
      const [x, y] = path(time);
      const side = i % 2 ? 1 : -1;
      particle(layer, "starlight", [x + side * (10 + i % 3 * 8), y], time, 280,
        `translate(${side * 12}px,16px) scale(.35)`);
    }
  },
};

function spawnRing(layer: HTMLElement, className: string, delay: number, duration: number, endScale: number): Animation {
  const ring = document.createElement("i");
  ring.className = className;
  layer.append(ring);
  return ring.animate([
    { transform: "translate(-50%,-50%) scale(.3)", opacity: .92 },
    { transform: `translate(-50%,-50%) scale(${endScale})`, opacity: 0 },
  ], { delay, duration, fill: "both", easing: "ease-out" });
}

function burstPieces(layer: HTMLElement, bubbles: boolean, plan: PlanId = "free"): Animation[] {
  const tier = resolvePlanId(plan);
  if (tier === "free") {
    return Array.from({ length: 24 }, (_, i) => {
      const piece = document.createElement("i");
      if (bubbles) piece.className = "bubble";
      layer.append(piece);
      const x = (i % 2 ? 1 : -1) * (72 + (i * 53) % 88);
      const y = -45 - (i * 37 % 95);
      return piece.animate(bubbles ? [
        { transform: "scale(0)", opacity: 0 },
        { transform: `translate(${x * .65}px,-8px)`, opacity: 1, offset: .32 },
        { transform: `translate(${x}px,${y}px) scale(1.3)`, opacity: 0 },
      ] : [
        { transform: "translate(0,0) scale(0)" },
        { transform: `translate(${x * .73}px,${y}px) rotate(150deg)`, opacity: 1, offset: .36 },
        { transform: `translate(${x}px,90px) rotate(430deg)`, opacity: 0 },
      ], { duration: bubbles ? 1160 : 900, delay: i * (bubbles ? 20 : 7), fill: "both", easing: "ease-in-out" });
    });
  }

  const animations: Animation[] = [];
  if (tier === "standard") {
    for (const delay of [0, 140]) {
      animations.push(spawnRing(layer, "celebrate-ring", delay, 760, 3.2));
    }
    for (let i = 0; i < 32; i++) {
      const piece = document.createElement("i");
      const isStar = bubbles ? i >= 24 : i % 3 === 0;
      if (isStar) piece.className = "star";
      else if (bubbles) piece.className = "bubble";
      layer.append(piece);
      const angle = (i / 32) * Math.PI * 2;
      const radius = 78 + (i % 4) * 26;
      const dx = Math.round(Math.cos(angle) * radius);
      const dy = Math.round(Math.sin(angle) * radius);
      animations.push(piece.animate(bubbles && !isStar ? [
        { transform: "scale(0)", opacity: 0 },
        { transform: `translate(${Math.round(dx * .68)}px,${Math.round(dy * .68 - 18)}px)`, opacity: 1, offset: .34 },
        { transform: `translate(${dx}px,${dy - 48}px) scale(1.35)`, opacity: 0 },
      ] : [
        { transform: "translate(0,0) scale(0)", opacity: 0 },
        { transform: `translate(${Math.round(dx * .75)}px,${Math.round(dy * .75 - 24)}px) rotate(165deg) scale(1.12)`, opacity: 1, offset: .38 },
        { transform: `translate(${dx}px,${dy + 72}px) rotate(430deg) scale(.32)`, opacity: 0 },
      ], { duration: bubbles ? 1220 : 1040, delay: i * 11, fill: "both", easing: "ease-in-out" }));
    }
    return animations;
  }

  if (tier === "apex") {
    // Apex: 4 prism-gold rings + 54 apex stars, aurora stars, prism feathers/bubbles, and confetti.
    for (const delay of [0, 120, 250, 390]) {
      animations.push(spawnRing(layer, "celebrate-apex-ring", delay, 980, 4.2));
    }
    for (let i = 0; i < 54; i++) {
      const piece = document.createElement("i");
      const kind =
        i % 4 === 0
          ? "apex-star"
          : i % 4 === 1
            ? "aurora-star"
            : i % 4 === 2
              ? bubbles
                ? "bubble"
                : "apex-feather"
              : "";
      if (kind) piece.className = kind;
      layer.append(piece);
      const angle = (i / 54) * Math.PI * 2;
      const radius = 92 + (i % 5) * 26;
      const dx = Math.round(Math.cos(angle) * radius);
      const dy = Math.round(Math.sin(angle) * radius);
      animations.push(piece.animate(kind === "bubble" ? [
        { transform: "scale(0)", opacity: 0 },
        { transform: `translate(${Math.round(dx * .74)}px,${Math.round(dy * .74 - 26)}px)`, opacity: 1, offset: .34 },
        { transform: `translate(${dx}px,${dy - 64}px) scale(1.45)`, opacity: 0 },
      ] : [
        { transform: "translate(0,0) scale(0) rotate(0deg)", opacity: 0 },
        { transform: `translate(${Math.round(dx * .82)}px,${Math.round(dy * .82 - 36)}px) rotate(210deg) scale(1.26)`, opacity: 1, offset: .35 },
        { transform: `translate(${Math.round(dx * 1.15)}px,${dy + 98}px) rotate(580deg) scale(.22)`, opacity: 0 },
      ], { duration: 1360, delay: i * 9, fill: "both", easing: "ease-in-out" }));
    }
    return animations;
  }

  // Pro: triple aurora rings + aurora stars, feathers, and confetti/bubbles.
  for (const delay of [0, 150, 310]) {
    animations.push(spawnRing(layer, "celebrate-aurora-ring", delay, 900, 3.8));
  }
  for (let i = 0; i < 42; i++) {
    const piece = document.createElement("i");
    const kind = i % 3 === 0 ? "aurora-star" : i % 3 === 1 ? (bubbles ? "bubble" : "feather") : "";
    if (kind) piece.className = kind;
    layer.append(piece);
    const angle = (i / 42) * Math.PI * 2;
    const radius = 84 + (i % 5) * 24;
    const dx = Math.round(Math.cos(angle) * radius);
    const dy = Math.round(Math.sin(angle) * radius);
    animations.push(piece.animate(kind === "bubble" ? [
      { transform: "scale(0)", opacity: 0 },
      { transform: `translate(${Math.round(dx * .72)}px,${Math.round(dy * .72 - 22)}px)`, opacity: 1, offset: .35 },
      { transform: `translate(${dx}px,${dy - 58}px) scale(1.4)`, opacity: 0 },
    ] : [
      { transform: "translate(0,0) scale(0) rotate(0deg)", opacity: 0 },
      { transform: `translate(${Math.round(dx * .8)}px,${Math.round(dy * .8 - 32)}px) rotate(180deg) scale(1.2)`, opacity: 1, offset: .36 },
      { transform: `translate(${Math.round(dx * 1.1)}px,${dy + 92}px) rotate(520deg) scale(.25)`, opacity: 0 },
    ], { duration: 1240, delay: i * 10, fill: "both", easing: "ease-in-out" }));
  }
  return animations;
}

export const spin: Celebrate = (bird, burst, plan = "free") => {
  const tier = resolvePlanId(plan);
  const frames = tier === "apex" ? [
    { transform: "translateY(0) rotate(0deg) scale(1)", easing: "ease-in" },
    { transform: "translateY(7px) rotate(-12deg) scale(1.1,.88)", offset: .09, easing: "ease-out" },
    { transform: "translate(28px,-38px) rotate(360deg) scale(1.08)", offset: .32 },
    { transform: "translate(-26px,-46px) rotate(720deg) scale(1.12)", offset: .58 },
    { transform: "translate(0,-28px) rotate(960deg) scale(1.12)", offset: .78, easing: "ease-out" },
    { transform: "translateY(3px) rotate(1080deg) scale(1.07,.92)", offset: .91, easing: "ease-out" },
    { transform: "translateY(0) rotate(1080deg) scale(1)" },
  ] : tier === "pro" ? [
    { transform: "translateY(0) rotate(0deg) scale(1)", easing: "ease-in" },
    { transform: "translateY(6px) rotate(-10deg) scale(1.08,.9)", offset: .1, easing: "ease-out" },
    { transform: "translate(24px,-34px) rotate(180deg) scale(1.06)", offset: .32 },
    { transform: "translate(-22px,-40px) rotate(360deg) scale(1.08)", offset: .56 },
    { transform: "translate(0,-24px) rotate(540deg) scale(1.1)", offset: .76, easing: "ease-out" },
    { transform: "translateY(3px) rotate(720deg) scale(1.06,.93)", offset: .9, easing: "ease-out" },
    { transform: "translateY(0) rotate(720deg) scale(1)" },
  ] : tier === "standard" ? [
    { transform: "translateY(0) rotate(0deg) scale(1)", easing: "ease-in" },
    { transform: "translateY(5px) rotate(-10deg) scale(1.06,.92)", offset: .13, easing: "ease-out" },
    { transform: "translateY(-28px) rotate(110deg) scale(1.05)", offset: .35 },
    { transform: "translateY(-36px) rotate(180deg) scale(1.07)", offset: .5 },
    { transform: "translateY(-24px) rotate(290deg) scale(1.03)", offset: .7, easing: "ease-out" },
    { transform: "translateY(2px) rotate(360deg) scale(1.05,.94)", offset: .88, easing: "ease-out" },
    { transform: "translateY(0) rotate(360deg) scale(1)" },
  ] : [
    { transform: "translateY(0) rotate(0deg) scale(1)", easing: "ease-in" },
    { transform: "translateY(4px) rotate(-8deg) scale(1.04,.94)", offset: .13, easing: "ease-out" },
    { transform: "translateY(-19px) rotate(80deg) scale(1)", offset: .33 },
    { transform: "translateY(-26px) rotate(180deg) scale(1)", offset: .5 },
    { transform: "translateY(-20px) rotate(285deg) scale(1)", offset: .68, easing: "ease-out" },
    { transform: "translateY(2px) rotate(360deg) scale(1.05,.94)", offset: .87, easing: "ease-out" },
    { transform: "translateY(0) rotate(360deg) scale(1)" },
  ];
  const duration = tier === "apex" ? 1340 : tier === "pro" ? 1120 : tier === "standard" ? 840 : 740;
  return [
    bird.animate(frames, { id: "todo-celebrate", duration, endDelay: 800 }),
    ...burstPieces(burst, false, tier),
  ];
};

export const spreadWings: Celebrate = (bird, burst, plan = "free") => {
  const tier = resolvePlanId(plan);
  const duration = tier === "apex" ? 1840 : tier === "pro" ? 1680 : tier === "standard" ? 1500 : 1440;
  const bodyFrames = tier === "apex" ? [
    { transform: "none" },
    { transform: "translateY(-24px) rotate(-12deg) scale(1.09)" },
    { transform: "translateY(-34px) rotate(12deg) scale(1.13)" },
    { transform: "translateY(-22px) rotate(-8deg) scale(1.07)" },
    { transform: "none" },
  ] : tier === "pro" ? [
    { transform: "none" },
    { transform: "translateY(-20px) rotate(-10deg) scale(1.06)" },
    { transform: "translateY(-28px) rotate(10deg) scale(1.1)" },
    { transform: "translateY(-18px) rotate(-7deg) scale(1.05)" },
    { transform: "none" },
  ] : tier === "standard" ? [
    { transform: "none" },
    { transform: "translateY(-16px) rotate(-8deg) scale(1.04)" },
    { transform: "translateY(-21px) rotate(8deg) scale(1.06)" },
    { transform: "translateY(-12px) rotate(-5deg) scale(1.02)" },
    { transform: "none" },
  ] : [
    { transform: "none" },
    { transform: "translateY(-13px) rotate(-7deg)" },
    { transform: "translateY(-16px) rotate(7deg)" },
    { transform: "translateY(-9px) rotate(-4deg)" },
    { transform: "none" },
  ];
  const wingPeak = tier === "apex" ? 34 : tier === "pro" ? 30 : tier === "standard" ? 27 : 24;
  const wingScale = tier === "apex" ? 1.5 : tier === "pro" ? 1.44 : tier === "standard" ? 1.4 : 1.36;
  return [
    bird.animate(bodyFrames, { id: "todo-celebrate", duration, endDelay: 300, easing: "ease-in-out" }),
    ...Array.from(bird.querySelectorAll(".hayate-flap, .hayate-wave"), wing => wing.animate([
      { transform: "rotate(0deg) scaleX(1)" }, { transform: `rotate(${wingPeak}deg) scaleX(${wingScale})` },
      { transform: `rotate(${Math.round(wingPeak * .7)}deg) scaleX(${(wingScale - .08).toFixed(2)})` }, { transform: "rotate(0deg) scaleX(1)" },
    ], { duration, composite: "add", easing: "ease-in-out" })),
    ...burstPieces(burst, true, tier),
  ];
};

// Tap reaction uses individual transform properties so perched birds keep transform: translateX(-50%).
export function reactTap(
  image: Element,
  burst: HTMLElement | null,
  idle: "wave" | "sway",
  plan: PlanId = "free",
): { animations: Animation[]; duration: number } {
  const tier = resolvePlanId(plan);
  if (tier === "free") {
    const move = image.animate([
      { translate: "0", scale: "1", easing: "ease-in" },
      { translate: "0 2px", scale: "1.04 .94", offset: .17, easing: "ease-out" },
      { translate: "0 -17px", scale: "1", offset: .45, easing: "ease-in" },
      { translate: "0", scale: "1.04 .95", offset: .83, easing: "ease-out" },
      { translate: "0", scale: "1" },
    ], { id: "todo-companion-hop", duration: 420 });
    return { animations: [move], duration: 620 };
  }

  const animations: Animation[] = [];
  if (tier === "standard") {
    animations.push(image.animate([
      { translate: "0", rotate: "0deg", scale: "1", easing: "ease-in" },
      { translate: "0 4px", rotate: "0deg", scale: "1.06 .92", offset: .16, easing: "ease-out" },
      { translate: "0 -24px", rotate: "-10deg", scale: "1.04", offset: .48, easing: "ease-in-out" },
      { translate: "0 -10px", rotate: "6deg", scale: "1.01", offset: .74, easing: "ease-in" },
      { translate: "0", rotate: "0deg", scale: "1.04 .95", offset: .88, easing: "ease-out" },
      { translate: "0", rotate: "0deg", scale: "1" },
    ], { id: "todo-companion-hop", duration: 560 }));
    if (burst) {
      const kind = idle === "sway" ? "bubble" : "star";
      for (let i = 0; i < 8; i++) {
        const piece = document.createElement("i");
        piece.className = kind;
        burst.append(piece);
        const angle = (i / 8) * Math.PI * 2;
        const dx = Math.round(Math.cos(angle) * 56);
        const dy = Math.round(Math.sin(angle) * 46);
        animations.push(piece.animate([
          { transform: "translate(-50%,-50%) scale(0)", opacity: 0 },
          { transform: `translate(calc(-50% + ${Math.round(dx * .6)}px),calc(-50% + ${Math.round(dy * .6)}px)) scale(1)`, opacity: 1, offset: .35 },
          { transform: `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(.3)`, opacity: 0 },
        ], { duration: 620, delay: i * 20, fill: "both", easing: "ease-out" }));
      }
    }
    return { animations, duration: 780 };
  }

  if (tier === "apex") {
    // Apex: smooth continuous 720° double spin-hop + dual prism-gold shockwave rings + 18 sparkles.
    // Keep rotate on a single 0deg -> 720deg span (0.12 -> 0.80) and omit translate at 0.80
    // so neither rotation nor vertical arc stalls mid-air.
    animations.push(image.animate([
      { translate: "0", rotate: "0deg", scale: "1", easing: "ease-in" },
      { translate: "0 6px", rotate: "0deg", scale: "1.1 .88", offset: .12, easing: "ease-out" },
      { translate: "0 -36px", scale: "1.1", offset: .46, easing: "ease-in" },
      { rotate: "720deg", scale: "1.03", offset: .8, easing: "ease-in" },
      { translate: "0", rotate: "720deg", scale: "1.06 .93", offset: .91, easing: "ease-out" },
      { translate: "0", rotate: "720deg", scale: "1" },
    ], { id: "todo-companion-hop", duration: 840 }));
    if (burst) {
      animations.push(spawnRing(burst, "react-apex-ring", 0, 700, 2.7));
      animations.push(spawnRing(burst, "react-apex-ring", 130, 740, 3.2));
      for (let i = 0; i < 18; i++) {
        const piece = document.createElement("i");
        piece.className =
          i % 3 === 0 ? "apex-star" : i % 3 === 1 ? "aurora-star" : (idle === "sway" ? "bubble" : "star");
        burst.append(piece);
        const angle = (i / 18) * Math.PI * 2;
        const radius = 64 + (i % 3) * 18;
        const dx = Math.round(Math.cos(angle) * radius);
        const dy = Math.round(Math.sin(angle) * radius);
        animations.push(piece.animate([
          { transform: "translate(-50%,-50%) scale(0) rotate(0deg)", opacity: 0 },
          { transform: `translate(calc(-50% + ${Math.round(dx * .62)}px),calc(-50% + ${Math.round(dy * .62)}px)) scale(1.18) rotate(110deg)`, opacity: 1, offset: .35 },
          { transform: `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(.2) rotate(260deg)`, opacity: 0 },
        ], { duration: 820, delay: i * 14, fill: "both", easing: "ease-out" }));
      }
    }
    return { animations, duration: 1080 };
  }

  // Pro: 360° spin-hop + aurora shockwave ring + aurora/gold star sparkles.
  // Keep rotate on a single 0deg -> 360deg span (0.14 -> 0.78) and omit translate at 0.78
  // so neither the rotation nor the vertical arc stalls at the apex (180deg).
  animations.push(image.animate([
    { translate: "0", rotate: "0deg", scale: "1", easing: "ease-in" },
    { translate: "0 5px", rotate: "0deg", scale: "1.08 .9", offset: .14, easing: "ease-out" },
    { translate: "0 -30px", scale: "1.07", offset: .48, easing: "ease-in" },
    { rotate: "360deg", scale: "1.02", offset: .78, easing: "ease-in" },
    { translate: "0", rotate: "360deg", scale: "1.05 .94", offset: .9, easing: "ease-out" },
    { translate: "0", rotate: "360deg", scale: "1" },
  ], { id: "todo-companion-hop", duration: 720 }));
  if (burst) {
    animations.push(spawnRing(burst, "react-aurora-ring", 0, 640, 2.4));
    for (let i = 0; i < 14; i++) {
      const piece = document.createElement("i");
      piece.className = i % 2 ? "aurora-star" : (idle === "sway" ? "bubble" : "star");
      burst.append(piece);
      const angle = (i / 14) * Math.PI * 2;
      const radius = 58 + (i % 3) * 16;
      const dx = Math.round(Math.cos(angle) * radius);
      const dy = Math.round(Math.sin(angle) * radius);
      animations.push(piece.animate([
        { transform: "translate(-50%,-50%) scale(0) rotate(0deg)", opacity: 0 },
        { transform: `translate(calc(-50% + ${Math.round(dx * .6)}px),calc(-50% + ${Math.round(dy * .6)}px)) scale(1.1) rotate(90deg)`, opacity: 1, offset: .35 },
        { transform: `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(.2) rotate(220deg)`, opacity: 0 },
      ], { duration: 740, delay: i * 16, fill: "both", easing: "ease-out" }));
    }
  }
  return { animations, duration: 960 };
}

