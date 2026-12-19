// Keep published versions here; changing the scope requires adding a new edition.
const edition1 = {
  version: 1,
  title: "ハヤテのGemini利用に関する追加規約",
  scope: "回答のため、今回の質問（500文字まで）、ハヤテを開いてからの直近3往復（質問各500文字・回答各800文字まで）、更新順に最大20件のタスクの基本情報・説明・各タスクの直近3件の会話を、Cloudflare AI Gatewayを通じてGoogleのGeminiに送信します。添付ファイルは送信しません。",
  choice: "利用は任意です。許可すると、以降もボード内で答えられない質問を送るたびに、この範囲で共有します。毎回確認はしません。「ハヤテに聞く」からいつでも取り消せます。許可しなくてもボード内検索・集計や通常のタスク作成は使えます。",
  withdrawal: "許可は「ハヤテに聞く」からいつでも取り消せます。取り消しは今後の質問に適用され、すでに共有された情報には適用されません。共有範囲が変わった場合は、新しい版への許可が必要です。",
};

export const hayateChatTerms = edition1;
export function hayateChatTermsEdition(version?: string) {
  return version === undefined || version === "1" ? edition1 : undefined;
}
