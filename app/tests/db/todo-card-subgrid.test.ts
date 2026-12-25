import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

type Flags = { artifact: boolean; downstream: boolean; context: boolean };
type Specificity = [number, number, number];
type Rule = {
  selector: string;
  gridRow: string;
  specificity: Specificity;
  order: number;
};

const CHILD_CLASSES = [
  "cardtitle",
  "author",
  "question",
  "artifact-open",
  "todo-downstream",
  "card-response",
  "mine",
  "todo-context-slot",
] as const;

type ChildClass = (typeof CHILD_CLASSES)[number];

function extractMediaBlocks(css: string, query: string): string[] {
  const blocks: string[] = [];
  const marker = `@media (${query})`;
  let index = 0;
  while (true) {
    const start = css.indexOf(marker, index);
    if (start === -1) break;
    const braceStart = css.indexOf("{", start);
    if (braceStart === -1) break;
    let depth = 0;
    let end = braceStart;
    for (; end < css.length; end++) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    blocks.push(css.slice(braceStart + 1, end));
    index = end + 1;
  }
  return blocks;
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === delimiter && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

function selectorSpecificity(selector: string): Specificity {
  let ids = 0;
  let classes = 0;
  let types = 0;
  let i = 0;
  while (i < selector.length) {
    if (selector.startsWith(":has(", i) || selector.startsWith(":is(", i)) {
      const open = selector.indexOf("(", i);
      let depth = 0;
      let close = open;
      for (; close < selector.length; close++) {
        if (selector[close] === "(") depth++;
        else if (selector[close] === ")") {
          depth--;
          if (depth === 0) break;
        }
      }
      const args = splitTopLevel(selector.slice(open + 1, close), ",");
      let best: Specificity = [0, 0, 0];
      for (const arg of args) {
        const spec = selectorSpecificity(arg);
        if (compareSpecificity(spec, best) > 0) best = spec;
      }
      ids += best[0];
      classes += best[1];
      types += best[2];
      i = close + 1;
      continue;
    }
    const idMatch = selector.slice(i).match(/^#[a-zA-Z0-9_-]+/);
    if (idMatch) {
      ids++;
      i += idMatch[0].length;
      continue;
    }
    const clsMatch = selector.slice(i).match(/^\.[a-zA-Z0-9_-]+/);
    if (clsMatch) {
      classes++;
      i += clsMatch[0].length;
      continue;
    }
    const typeMatch = selector.slice(i).match(/^[a-zA-Z][a-zA-Z0-9_-]*/);
    if (typeMatch) {
      types++;
      i += typeMatch[0].length;
      continue;
    }
    i++;
  }
  return [ids, classes, types];
}

function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function parseBoardGridRules(css: string): Rule[] {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [
    // Base rule from docs/mockups/app.css (@media (min-width: 801px))
    {
      selector: "#cards > .card",
      gridRow: "span 4",
      specificity: selectorSpecificity("#cards > .card"),
      order: 0,
    },
  ];
  let order = 1;
  for (const block of extractMediaBlocks(cleaned, "min-width: 801px")) {
    const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
    for (const match of block.matchAll(ruleRe)) {
      const decls = match[2];
      const gridRowMatch = decls.match(/\bgrid-row\s*:\s*([^;]+);?/);
      if (!gridRowMatch) continue;
      const gridRow = gridRowMatch[1].trim();
      for (const rawSelector of splitTopLevel(match[1], ",")) {
        const selector = rawSelector.replace(/\s+/g, " ").trim();
        if (!selector.startsWith("#cards")) continue;
        rules.push({
          selector,
          gridRow,
          specificity: selectorSpecificity(selector),
          order: order++,
        });
      }
    }
  }
  return rules;
}

function matchesHasArg(arg: string, flags: Flags): boolean {
  const hasFlag = (cls: string): boolean => {
    if (cls === "artifact-open") return flags.artifact;
    if (cls === "todo-downstream") return flags.downstream;
    if (cls === "todo-context-slot") return flags.context;
    return false;
  };
  const trimmed = arg.trim();
  const isMatch = trimmed.match(/^(?:>\s*\.card\s*>\s*)?:is\((.+)\)$/);
  if (isMatch) {
    return splitTopLevel(isMatch[1], ",").some((item) => {
      const m = item.trim().match(/^\.([a-z0-9-]+)$/);
      return m ? hasFlag(m[1]) : false;
    });
  }
  const singleMatch = trimmed.match(/^(?:>\s*\.card\s*>\s*)?\.([a-z0-9-]+)$/);
  if (singleMatch) return hasFlag(singleMatch[1]);
  throw new Error(`Unsupported :has() selector in test evaluator: ${arg}`);
}

function matchesSelector(
  selector: string,
  flags: Flags,
  target: "card" | ChildClass,
): boolean {
  if (!selector.startsWith("#cards")) return false;
  let rest = selector.slice("#cards".length).trim();
  while (rest.startsWith(":has(")) {
    let depth = 0;
    let close = 4;
    for (; close < rest.length; close++) {
      if (rest[close] === "(") depth++;
      else if (rest[close] === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    const arg = rest.slice(5, close);
    if (!matchesHasArg(arg, flags)) return false;
    rest = rest.slice(close + 1).trim();
  }
  if (target === "card") {
    return /^>\s*\.card$/.test(rest);
  }
  const childMatch = rest.match(/^>\s*\.card\s*>\s*(.+)$/);
  if (!childMatch) return false;
  const childTarget = childMatch[1].trim();
  const isMatch = childTarget.match(/^:is\((.+)\)$/);
  if (isMatch) {
    return splitTopLevel(isMatch[1], ",").some((item) => item.trim() === `.${target}`);
  }
  return childTarget === `.${target}`;
}

function resolveGridRow(
  rules: Rule[],
  flags: Flags,
  target: "card" | ChildClass,
): string | null {
  let winner: Rule | null = null;
  for (const rule of rules) {
    if (!matchesSelector(rule.selector, flags, target)) continue;
    if (
      !winner ||
      compareSpecificity(rule.specificity, winner.specificity) > 0 ||
      (compareSpecificity(rule.specificity, winner.specificity) === 0 && rule.order > winner.order)
    ) {
      winner = rule;
    }
  }
  return winner ? winner.gridRow : null;
}

function simulateCardRows(
  rules: Rule[],
  boardFlags: Flags,
  children: ChildClass[],
): { span: number; placements: Map<ChildClass, number> } {
  const spanValue = resolveGridRow(rules, boardFlags, "card");
  assert.ok(spanValue, "カードに grid-row: span N が指定されていること");
  const spanMatch = spanValue.match(/^span\s+(\d+)$/);
  assert.ok(spanMatch, `カードの grid-row は span N 形式であること: ${spanValue}`);
  const span = Number(spanMatch[1]);

  const occupied = new Set<number>();
  const placements = new Map<ChildClass, number>();

  for (const child of children) {
    const explicit = resolveGridRow(rules, boardFlags, child);
    if (explicit !== null) {
      const row = Number(explicit);
      assert.ok(Number.isInteger(row) && row >= 1, `${child} の grid-row が不正: ${explicit}`);
      // CSS Grid subgrid clamps out-of-range explicit placements into the last track.
      const clamped = Math.min(row, span);
      placements.set(child, clamped);
      occupied.add(clamped);
    }
  }

  let cursor = 1;
  for (const child of children) {
    if (placements.has(child)) continue;
    while (occupied.has(cursor) && cursor < span) cursor++;
    // CSS Grid subgrid clamps overflowing auto-placed items onto the last row.
    const placed = Math.min(cursor, span);
    placements.set(child, placed);
    occupied.add(placed);
    if (cursor < span) cursor++;
  }

  return { span, placements };
}

test("PC の Todo サブグリッドは成果物・後続タスク・作業内容の全8組み合わせで行が重ならず揃う", () => {
  const css = readFileSync("public/live/board.css", "utf8");
  const rules = parseBoardGridRules(css);

  for (const artifact of [false, true]) {
    for (const downstream of [false, true]) {
      for (const context of [false, true]) {
        const flags: Flags = { artifact, downstream, context };
        const label = `A=${Number(artifact)},D=${Number(downstream)},C=${Number(context)}`;
        const children: ChildClass[] = ["cardtitle", "author", "question"];
        if (artifact) children.push("artifact-open");
        if (downstream) children.push("todo-downstream");
        children.push("card-response");
        if (context) children.push("todo-context-slot");

        const { span, placements } = simulateCardRows(rules, flags, children);
        assert.equal(span, children.length, `${label}: カードの span が子要素数と一致すること`);

        let previous = 0;
        const used = new Set<number>();
        for (const child of children) {
          const row = placements.get(child)!;
          assert.ok(!used.has(row), `${label}: ${child} が他要素と行 ${row} で重ならないこと`);
          assert.ok(row > previous, `${label}: ${child} の行 ${row} が DOM 順で単調増加すること`);
          assert.ok(row <= span, `${label}: ${child} の行 ${row} が span ${span} 以内であること`);
          used.add(row);
          previous = row;
        }

        // 兄弟カード（任意行なし）でも返信欄 .card-response が同じ行トラックに揃うこと
        const sibling = simulateCardRows(rules, flags, [
          "cardtitle",
          "author",
          "question",
          "card-response",
        ]);
        assert.equal(sibling.span, span, `${label}: 兄弟カードの span が揃うこと`);
        assert.equal(
          sibling.placements.get("card-response"),
          placements.get("card-response"),
          `${label}: 兄弟カードの返信欄が同じ行に揃うこと`,
        );
      }
    }
  }

  // 返信済みタブ（任意行なし・.mine 表示）は 4 行のサブグリッドに収まること
  const answered = simulateCardRows(
    rules,
    { artifact: false, downstream: false, context: false },
    ["cardtitle", "author", "question", "mine"],
  );
  assert.equal(answered.span, 4);
  assert.equal(answered.placements.get("mine"), 4);
});
