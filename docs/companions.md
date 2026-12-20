# 鷹の相棒を追加する

[Companion インターフェースと登録一覧](../app/src/ui/companions.ts) は、ビルド時の素材の配布と、ブラウザの表示で共用する。画面側でキャラクターのIDや名前による条件分岐を増やさず、相棒の定義を追加・交換する。

## 既存の演出で3体目を追加する例

1. `assets/brand/` に正面と右向きの透過SVGを置く。スクリプトや外部参照を含めない。
2. `app/src/ui/companions.ts` で `Companion` を定義し、末尾の `catalog` に登録する。以下は海辺で待機し、飛び出しとお祝いにはハヤテの演出を使う例。

```ts
const sora: Companion = {
  id: "sora", name: "ソラ",
  front: "/brand/sora.svg", profile: "/brand/sora-profile.svg",
  greeting: "ひと息つこう！", cheer: "ありがとう！",
  scene: nagi.scene, orb: nagi.orb, idle: "sway",
  takeoff: hayate.takeoff, celebrate: hayate.celebrate,
};

export const catalog = createCatalog([hayate, nagi, sora], hayate.id);
```

3. `bun run dev` を再起動する。設定の選択肢とドット、Todoの飛行、オーブ、カード、質問の画像と名前が同じ定義から決まる。

`id` は保存済みの選択を引き継ぐキー。英小文字で始め、英小文字・数字・ハイフンを使う。衣装変更など同じ相棒の差し替えではIDを保つ。廃止したIDは別の相棒に使い回さない。未設定・廃止済みなら `createCatalog` の第2引数の相棒に戻る。重複や既定値の欠落はビルド時にエラーになる。

## 素材と演出

| 項目 | 用途 |
| --- | --- |
| `front` / `profile` | 正面は着地・設定・オーブ・質問で共用する。横向きは右向きを基準に、左へ飛ぶときに反転する。 |
| `profileGrip` | カードの上端に足を合わせる横向き画像の上下補正量。54pxの枠で測り、下向きを正とする。省略時は0px。 |
| `courier` | オーブとカード運搬専用の既存SVGテンプレートID。省略時は正面を使う。 |
| `greeting` / `cheer` | 返信待ち0件の挨拶と、最後の返信成功時の短いお祝い。 |
| `scene` | `app/public/live/` に置く風景SVGと文字・アクセントの色。設定の背景は同じSVGに `#settings` を付けて読み込む。必要なら `:target` でタイトルや相棒を避ける。任意の `daylight` は晴れ・時刻のみの昼の空、`nightLight` は夜の灯り。 |
| `orb` | 背景色、下側を流れる層、きらめく層。相棒が戻ってきたら背景の位置を保ったまま止める。 |
| `idle` | `wave` は羽ばたき、`sway` はゆったりした揺れ。 |
| `takeoff` / `celebrate` | [飛び出しとお祝い](../app/src/ui/companion-effects.ts) はそれぞれ独立して指定できる。独自の演出は `Takeoff` と `Celebrate` で実装する。 |

翼・頭・脚の共通フックは `.hayate-flap`、`.hayate-wave`、`.hayate-nod`、`.hayate-feet`。支点が異なる場合は素材側で指定する。高さが832単位と異なる素材は、ルートSVGの `--pose-unit` を「viewBoxの高さ ÷ 832」pxにする。蹴る片足は線も含めて `.kick-foot` にまとめる。インラインSVGは `takaCompanion.clone(role)` がID参照を複製ごとに分離する。

動く背景には `prefers-reduced-motion: no-preference` を指定する。埋め込みSVGまで端末の設定が伝わらない場合に備え、`#still` と `#settings-still` の指定でも静止させる。飛び出しの装飾は渡されたレイヤーに置き、お祝いは着地した本人のSVGを動かして再生したアニメーションをすべて返す。表示条件、着地先、途中離脱時の後始末はTodo側が受け持つ。

## 選択と検証

- 相棒の変更は設定の「表示と振動」に集約する。相棒と景色をプレビューし、「この端末に保存」で反映する。Todoでは保存済みの相棒を表示し、タップで動きを再生する。保存先は同じブラウザの `taka.display.v1`。ロゴ、認証、AIの割り振りには影響しない。
- `cd app && node --test tests/db/companions.test.ts` で素材、登録、選択、廃止されたIDの扱いを確認する。
- `bun run --cwd app test:e2e companion-picker.spec.ts companion-worlds.spec.ts` で保存・キャンセル、昼夜の表示、飛行、最後の返信、動きを減らす設定を確認する。候補数・順序や新キャラ固有の期待値をテストにも追加する。
