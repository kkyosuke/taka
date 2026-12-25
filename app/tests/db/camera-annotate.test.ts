import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadCameraAnnotate() {
  const window: Record<string, unknown> = {};
  const document = {
    body: { hasAttribute: () => false },
  };
  runInNewContext(readFileSync("public/live/annotate.js", "utf8"), {
    window,
    document,
  });
  return window.takaCameraAnnotate as {
    MAX_IMAGE_BYTES: number;
    SUPPORTED_MIME_TYPES: string[];
    isSupportedImageFile: (file: { type?: string; size?: number } | null) => boolean;
    shouldAutoOpenAnnotation: (sourceKind: string) => boolean;
  };
}

test("カメラ直結丸つけのファイル検証と自動エディタ起動判定が境界値を正しく扱う", () => {
  const { MAX_IMAGE_BYTES, SUPPORTED_MIME_TYPES, isSupportedImageFile, shouldAutoOpenAnnotation } =
    loadCameraAnnotate();

  assert.equal(MAX_IMAGE_BYTES, 12_000_000);
  assert.deepEqual([...SUPPORTED_MIME_TYPES], ["image/jpeg", "image/png", "image/webp"]);

  assert.equal(isSupportedImageFile(null), false);
  assert.equal(isSupportedImageFile({ type: "image/jpeg", size: 1024 }), true);
  assert.equal(isSupportedImageFile({ type: "image/png", size: 12_000_000 }), true);
  assert.equal(isSupportedImageFile({ type: "image/webp", size: 500 }), true);
  assert.equal(isSupportedImageFile({ type: "image/jpeg", size: 12_000_001 }), false);
  assert.equal(isSupportedImageFile({ type: "image/svg+xml", size: 100 }), false);
  assert.equal(isSupportedImageFile({ type: "application/pdf", size: 100 }), false);
  assert.equal(isSupportedImageFile({ type: "image/png", size: 0 }), false);
  assert.equal(isSupportedImageFile({ type: "image/png", size: NaN }), false);

  assert.equal(shouldAutoOpenAnnotation("camera"), true);
  assert.equal(shouldAutoOpenAnnotation("picker"), false);
  assert.equal(shouldAutoOpenAnnotation(""), false);
});
