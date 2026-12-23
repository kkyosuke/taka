# taka の素材集

横顔のアイコン、正面のロボット鷹「ハヤテ」、2 つの A に黄色を入れた斜体の TAKA ロゴを個別に使えます。採用イメージをもとに SVG で描き起こしました。

| アイコン | マスコット | ロゴ |
| --- | --- | --- |
| <img src="icon.png" width="140" alt="横顔のアイコン"> | <img src="mascot.png" width="160" alt="ロボット鷹"> | <img src="wordmark.png" width="160" alt="taka"> |
| [SVG](icon.svg) · [PNG](icon.png) | [SVG](mascot.svg) · [PNG](mascot.png) | [SVG](wordmark.svg) · [PNG](wordmark.png) |

Web では拡大縮小できる SVG、スライドやチャットでは幅 1024 px の透過 PNG が使えます。アイコンは角の外側が透明です。
青は `#0645BA`、白は `#FFFFFF`、黄色は `#FFCA07` です。

ハヤテは、AI と人のあいだで返信を素早く運ぶロボット鷹です。

## 動きの選び方

[GIF 一覧と HTML デモ](../../docs/motion/README.md) に 5 種類の動きがあります。GIF は淡い青の背景付きでループします。

| ファイル | 動き | 1 周 |
| --- | --- | --- |
| [zoom.gif](../../docs/motion/zoom.gif) | 横顔で高速飛行 | 3.2 秒 |
| [flight.gif](../../docs/motion/flight.gif) | 正面で羽ばたく | 4 秒 |
| [idle.gif](../../docs/motion/idle.gif) | 待機 | 4 秒 |
| [question.gif](../../docs/motion/question.gif) | 確認待ち | 4 秒 |
| [done.gif](../../docs/motion/done.gif) | 完了 | 4 秒 |

## Web での使用例

次の例では、サイトのルートにある HTML から素材を読み込みます。動きを減らす設定の端末では静止画を表示します。

```html
<link rel="icon" type="image/svg+xml" href="assets/brand/icon.svg">
<img src="assets/brand/wordmark.svg" width="120" alt="taka">
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/brand/mascot.svg">
  <img src="docs/motion/flight.gif" width="240" alt="飛行中のロボット鷹">
</picture>
```

SVG を変更した場合は、リポジトリのルートから Inkscape で PNG を更新できます。

```sh
for name in icon mascot wordmark; do
  inkscape "assets/brand/$name.svg" -w 1024 -o "assets/brand/$name.png"
done
```

ブラウザのタブには SVG と [ICO](favicon.ico)、iPhone のホーム画面には [Apple Touch Icon](apple-touch-icon.png)、SNS シェア時の OGP カードには 1200×630 px の [OGP 画像](ogp.png) を使います。横顔を更新したときは、PNG の更新後に ImageMagick で各サイズを書き出してください。

```sh
convert assets/brand/icon.png -define icon:auto-resize=48,32,16 assets/brand/favicon.ico
convert assets/brand/icon.png -resize 180x180 assets/brand/apple-touch-icon.png
convert assets/brand/icon.png -resize 192x192 -strip assets/brand/icon-192.png
convert assets/brand/icon.png -resize 512x512 -strip assets/brand/icon-512.png
```
