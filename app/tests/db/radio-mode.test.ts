import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

function loadRadioMode() {
  const window: Record<string, unknown> = {};
  runInNewContext(readFileSync("public/live/radio-mode.js", "utf8"), {
    window,
  });
  return window.takaRadioMode as {
    RATES: number[];
    sanitizeForSpeech: (raw: unknown) => string;
    nextSpeechRate: (current: number) => number;
    buildBriefingSegments: (
      overview: unknown,
      snoozedIds?: string[],
    ) => Array<{
      kind: string;
      id: string;
      title: string;
      speaker: string;
      text: string;
      questionType?: string | null;
      canReply: boolean;
    }>;
  };
}

test("sanitizeForSpeech は URL・Markdown・コードブロックを読み上げ向けに整形し速度循環を行う", () => {
  const { sanitizeForSpeech, nextSpeechRate } = loadRadioMode();
  assert.equal(sanitizeForSpeech(null), "");
  assert.equal(
    sanitizeForSpeech("詳細は [仕様書](https://example.test/spec) と https://example.test/pr/1 を確認"),
    "詳細は 仕様書（リンクあり） と リンクあり を確認",
  );
  assert.equal(
    sanitizeForSpeech("```js\nconst a = 1;\n```\n**重要**です"),
    "コードブロックあり。 重要 です",
  );
  assert.equal(sanitizeForSpeech("あ".repeat(450)).length, 400);
  assert.equal(nextSpeechRate(1), 1.25);
  assert.equal(nextSpeechRate(1.25), 1.5);
  assert.equal(nextSpeechRate(1.5), 1);
  assert.equal(nextSpeechRate(99), 1);
});

test("buildBriefingSegments はスヌーズ・共有プロジェクトを除外し、サマリーと質問を順に組み立てる", () => {
  const { buildBriefingSegments } = loadRadioMode();
  const segments = buildBriefingSegments(
    {
      agents: [{ id: "a1", name: "Codex" }],
      tasks: [
        {
          id: "t1",
          title: "公開文面の確認",
          status: "waiting_for_input",
          latestKind: "question",
          latestEventId: "ev1",
          latestMessage: "https://example.test/preview を確認してください",
          replyOptions: ["承認します", "文言を修正"],
          questionType: "review",
          assignedAgentId: "a1",
          version: 2,
          paused: false,
        },
        {
          id: "t2",
          title: "スヌーズ中タスク",
          status: "waiting_for_input",
          latestKind: "question",
          latestEventId: "ev2",
          latestMessage: "後で確認",
          assignedAgentId: "a1",
          version: 2,
        },
        {
          id: "t3",
          title: "共有プロジェクトの質問",
          status: "waiting_for_input",
          latestKind: "question",
          latestEventId: "ev3",
          latestMessage: "閲覧専用",
          sharedProject: true,
        },
        {
          id: "t6",
          title: "一時停止中の確認",
          status: "waiting_for_input",
          latestKind: "question",
          latestEventId: "ev6",
          latestMessage: "再開後に確認してください",
          assignedAgentId: "a1",
          version: 2,
          paused: true,
        },
        {
          id: "t4",
          title: "進行中作業",
          status: "in_progress",
        },
        {
          id: "t5",
          title: "完了作業",
          status: "completed",
        },
      ],
    },
    ["ev2"],
  );

  assert.equal(segments.length, 3);
  assert.equal(segments[0].kind, "summary");
  assert.match(segments[0].text, /確認待ちの Todo が 2 件/);
  assert.match(segments[0].text, /進行中のタスクは 1 件/);
  assert.match(segments[0].text, /完了済みタスクは 1 件/);
  assert.equal(segments[0].canReply, false);

  assert.equal(segments[1].kind, "question");
  assert.equal(segments[1].id, "t1");
  assert.equal(segments[1].speaker, "Codex");
  assert.equal(segments[1].questionType, "review");
  assert.equal(segments[1].canReply, true);
  assert.match(segments[1].text, /リンクあり/);
  assert.match(segments[1].text, /返信候補は 承認します、文言を修正/);

  assert.equal(segments[2].id, "t6");
  assert.equal(segments[2].canReply, false);

  const emptySegments = buildBriefingSegments({ agents: [], tasks: [] }, []);
  assert.equal(emptySegments.length, 1);
  assert.match(emptySegments[0].text, /いま返信待ちの Todo はありません/);
});
