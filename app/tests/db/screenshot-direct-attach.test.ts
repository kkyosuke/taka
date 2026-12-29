import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function runAttachDrawingHarness() {
  const source = readFileSync("public/live/annotate.js", "utf8");
  const created: Array<{
    tag: string;
    className: string;
    attrs: Record<string, string>;
    innerHTML: string;
    hidden: boolean;
    textContent: string;
    scrolled: number;
  }> = [];

  const stubEl = (tag: string) => {
    const attrs: Record<string, string> = {};
    let html = "";
    const el: Record<string, unknown> = {
      tag,
      className: "",
      attrs,
      hidden: false,
      textContent: "",
      title: "",
      value: "",
      open: false,
      isConnected: true,
      scrolled: 0,
      clicked: 0,
      focused: 0,
      setAttribute(name: string, value: string) {
        attrs[name] = value;
      },
      get innerHTML() {
        return html;
      },
      set innerHTML(v: string) {
        html = v;
      },
      after() {},
      before() {},
      append() {},
      prepend() {},
      contains() {
        return false;
      },
      closest() {
        return null;
      },
      click() {
        (el.clicked as number)++;
      },
      focus() {
        (el.focused as number)++;
      },
      scrollIntoView() {
        (el.scrolled as number)++;
      },
    };
    return el;
  };

  const inputEl = stubEl("input");
  const cameraBtnEl = stubEl("button");
  const cameraInputEl = stubEl("input");
  const canvasEl = stubEl("canvas");
  const previewEl = stubEl("div");
  const headEl = stubEl("div");
  const editBoldEl = stubEl("b");
  const editEl: Record<string, unknown> = { ...stubEl("button"), querySelector: (sel: string) => (sel === "b" ? editBoldEl : null) };
  const chooseEl: Record<string, unknown> = stubEl("button");
  const removeEl = stubEl("button");
  const statusEl = stubEl("p");
  const outputEl = stubEl("output");
  const detailsSpanEl = stubEl("span");
  const detailsEl: Record<string, unknown> = { ...stubEl("details"), querySelector: (sel: string) => (sel === "span" ? detailsSpanEl : null) };

  const document = {
    body: { hasAttribute: () => true },
    createElement(tag: string) {
      const node = stubEl(tag);
      created.push(node as never);
      if (tag === "div") {
        node.querySelector = (sel: string) => {
          if (sel === ".camera-annotate-trigger") return cameraBtnEl;
          if (sel === "[data-camera-capture]") return cameraInputEl;
          return null;
        };
      } else if (tag === "section" || tag === "details") {
        node.querySelector = (sel: string) => {
          if (sel === "input") return inputEl;
          if (sel === "canvas") return canvasEl;
          if (sel === ".drawing-preview") return previewEl;
          if (sel === "[data-choose]") return chooseEl;
          if (sel === ".drawing-edit") return editEl;
          if (sel === "[data-clear]") return removeEl;
          if (sel === "div") return headEl;
          if (sel === "[role=status]") return statusEl;
          if (sel === ".mark-details") return detailsEl;
          if (sel === "output") return outputEl;
          return null;
        };
      }
      return node;
    },
  };

  const fieldsHost = stubEl("div");
  const description = stubEl("textarea");
  const form = {
    elements: { description },
    querySelector: (sel: string) => (sel === "[data-detailed-fields]" ? fieldsHost : null),
  };

  const toastErrors: string[] = [];
  const ctx: Record<string, unknown> = {
    window: {
      takaToast: {
        error(message: string) {
          toastErrors.push(message);
        },
      },
    },
    document,
    icon: (d: string) => `<svg data-icon="${d}"></svg>`,
    arrow: `<svg data-arrow></svg>`,
    actionIcons: { edit: "<svg data-edit></svg>", add: "<svg data-add></svg>" },
    attachmentLimits: { bytes: 4_000_000 },
    imageEditor: {
      notes: () => ({ update() {}, read() {} }),
      render() {},
      summary: () => "",
      open() {},
    },
    createImageBitmap: async () => {
      throw new Error("bad image");
    },
  };
  runInNewContext(source + "\nthis.__attachDrawing = attachDrawing;", ctx);
  const attachDrawing = ctx.__attachDrawing as (f: unknown) => unknown;
  attachDrawing(form);

  return {
    source,
    created,
    inputEl,
    previewEl,
    headEl,
    chooseEl,
    removeEl,
    toastErrors,
  };
}

test("ファイル添付欄は折りたたみ<details>ではなく「ファイルを添付」＋右端プラスボタンの1行<section>で描画される", async () => {
  const {
    source,
    created,
    inputEl,
    previewEl,
    headEl,
    chooseEl,
    removeEl,
    toastErrors,
  } = runAttachDrawingHarness();

  const panel = created.find((node) => node.className === "drawing");
  assert.ok(panel, "panel.drawing should be created");
  assert.equal(panel.tag, "section", "drawing panel must be a non-collapsible <section>, not <details>");
  assert.equal(panel.attrs["aria-label"], "ファイルを添付");
  assert.match(
    panel.innerHTML,
    /<div class="drawing-head">[\s\S]*<span>ファイルを添付<\/span><button type="button" class="drawing-add" data-choose aria-label="ファイルを添付" title="ファイルを添付"><svg data-add><\/svg><\/button><\/div>/,
    "drawing-head must place ファイルを添付 and the right-aligned + button on a single row",
  );
  assert.doesNotMatch(panel.innerHTML, /<summary>[\s\S]*ファイルを添付/, "outer drawing panel must not wrap heading in <summary>");
  assert.doesNotMatch(panel.innerHTML, /data-arrow/, "non-collapsible drawing header must not render accordion arrow");
  assert.match(panel.innerHTML, /<div class="drawing-preview" hidden>/);

  // Clicking the right-aligned "+" button opens file input immediately without expanding.
  (chooseEl.onclick as () => void)();
  assert.equal(inputEl.clicked, 1);

  // Invalid file triggers reset -> showPreview(false) must target .drawing-preview (NOT .drawing-head)
  // and report the error via unified takaToast without layout shift.
  inputEl.files = [{ type: "application/pdf", size: 100 }];
  (inputEl.onchange as () => void)();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(previewEl.hidden, true, ".drawing-preview should be hidden when no image is selected");
  assert.equal(headEl.hidden, false, ".drawing-head must never be hidden by showPreview");
  assert.equal(removeEl.hidden, true);
  assert.equal((chooseEl.attrs as Record<string, string>)["aria-label"], "ファイルを添付");
  assert.deepEqual(toastErrors, ["12MB以下のPNG、JPEG、WebPを選んでください。"]);
  assert.doesNotMatch(source, /panel\.open\s*=\s*true/, "obsolete details.open toggle should be removed");
});

test("board.css と ambience.css が1行の .drawing-head・右端プラスボタン・プレビュー展開をライト・ダーク両配色で整える", () => {
  const boardCss = readFileSync("public/live/board.css", "utf8");
  const ambienceCss = readFileSync("public/live/ambience.css", "utf8");

  assert.match(
    boardCss,
    /\.request-composer \.drawing > \.drawing-head > span\s*\{\s*flex:1;\s*min-width:0;\s*\}/,
    "board.css should let label fill the single row so + sits on the right edge",
  );
  assert.match(
    boardCss,
    /\.request-composer \.drawing \.drawing-add\s*\{\s*flex:none;\s*width:44px;\s*height:44px;/,
    "board.css should size the right-aligned + button to 44x44px",
  );
  assert.match(
    boardCss,
    /\.request-composer :is\(summary,\.drawing-head\) > svg:first-child\s*\{/,
    "board.css should restrict icon badge styling to direct child svg so it does not affect .drawing-add svg",
  );
  assert.match(
    boardCss,
    /\.request-composer \.drawing:has\(\.drawing-preview:not\(\[hidden\]\), \[role=status\]:not\(:empty\)\) > \.drawing-head\s*\{/,
    "board.css should add header divider only when preview or status is shown",
  );
  assert.match(
    ambienceCss,
    /& :is\(\.work-body > a,\.drawing summary,\.drawing-head\)\s*\{\s*color:var\(--accent\);\s*\}/,
    "ambience.css should color .drawing-head with dark accent inside dialog",
  );
  assert.match(
    ambienceCss,
    /& :is\(\.drawing-add, \.drawing-actions button, footer button\[type=button\]\)\s*\{/,
    "ambience.css should style .drawing-add in dark mode inside .request-composer",
  );
});
