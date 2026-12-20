// Coordinates are sampled from the board's flight path, in viewport pixels.
// Effects never move the actual landing target or delay an action.
type Path = (timeMs: number) => number[];
export interface Takeoff {
  readonly duration: number;
  bend(width: number): number;
  trail(layer: HTMLElement, path: Path): void;
}
export type Celebrate = (bird: SVGSVGElement, burst: HTMLElement) => Animation[];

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

function burstPieces(layer: HTMLElement, bubbles: boolean): Animation[] {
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

export const spin: Celebrate = (bird, burst) => [
  bird.animate([
    { transform: "translateY(0) rotate(0deg) scale(1)", easing: "ease-in" },
    { transform: "translateY(4px) rotate(-8deg) scale(1.04,.94)", offset: .13, easing: "ease-out" },
    { transform: "translateY(-19px) rotate(80deg) scale(1)", offset: .33 },
    { transform: "translateY(-26px) rotate(180deg) scale(1)", offset: .5 },
    { transform: "translateY(-20px) rotate(285deg) scale(1)", offset: .68, easing: "ease-out" },
    { transform: "translateY(2px) rotate(360deg) scale(1.05,.94)", offset: .87, easing: "ease-out" },
    { transform: "translateY(0) rotate(360deg) scale(1)" },
  ], { id: "todo-celebrate", duration: 740, endDelay: 800 }),
  ...burstPieces(burst, false),
];

export const spreadWings: Celebrate = (bird, burst) => [
  bird.animate([
    { transform: "none" },
    { transform: "translateY(-13px) rotate(-7deg)" },
    { transform: "translateY(-16px) rotate(7deg)" },
    { transform: "translateY(-9px) rotate(-4deg)" },
    { transform: "none" },
  ], { id: "todo-celebrate", duration: 1440, endDelay: 300, easing: "ease-in-out" }),
  ...Array.from(bird.querySelectorAll(".hayate-flap, .hayate-wave"), wing => wing.animate([
    { transform: "rotate(0deg) scaleX(1)" }, { transform: "rotate(24deg) scaleX(1.36)" },
    { transform: "rotate(16deg) scaleX(1.28)" }, { transform: "rotate(0deg) scaleX(1)" },
  ], { duration: 1440, composite: "add", easing: "ease-in-out" })),
  ...burstPieces(burst, true),
];
