import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

// Restrict the check to card surfaces. Timeline connectors, quotes, inputs and
// focus rings are not card decorations.
test("カードには左端だけを強調する線・影・縦帯を設けない", () => {
  const surfaces = /\b(?:card|row|hayate-result|hayate-task-row|df-item|plan-upgrade-callout|plan-billing-alert|instruction-case|service-alerts|refund-policy-box|morning-report|todo-notices)\b/;
  const violations = [];
  for (const dir of ["public/live", "src/app", "../docs/mockups", "../docs/admin", "../docs/site"]) {
    for (const file of readdirSync(dir).filter(name => name.endsWith(".css"))) {
      const css = readFileSync(dir + "/" + file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, selectors, styles] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!surfaces.test(selectors)) continue;
        const stripe = /::(?:before|after)/.test(selectors)
          && /(?:left|inset-inline-start):/.test(styles) && /top:/.test(styles) && /bottom:/.test(styles)
          && /(?:width|inline-size):\s*[1-9](?:\.\d+)?px/.test(styles);
        if (stripe || /border-(?:left|inline-start)(?:-color)?:\s*(?!\s|0|none)|inset\s+[1-9][\d.]*px\s+0\b/.test(styles)) {
          violations.push(file + ": " + selectors.trim());
        }
      }
    }
  }
  assert.deepEqual(violations, []);
});
