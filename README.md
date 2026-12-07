# 直通 (direct)

8文字のペアリングコードだけで、ブラウザ同士が直接つながるチャットとファイル転送 (WebRTC P2P)。

- 公開ページ: https://direct.zixiang0623.workers.dev/
- 本体は単一の HTML ファイル (`src/chokutsu_p2p.html`)。Cloudflare Workers から配信します。

## ペアリングのしくみ

1. 招待側が「コードを作る」を押すと、Worker が 8 文字のコード(例: `ABCD-EF23`)を発行します。
2. 参加側がそのコードを入力すると、Worker(Durable Object)が WebRTC の接続情報 (offer / answer) を中継します。応答コードの受け渡しは不要です。
3. 接続が確立したあとのチャットとファイルは、サーバーを通らず端末同士で直接やり取りされます。

コードは 10 分間・1 回限りで、紛らわしい文字 (`0 O 1 I`) は使いません。

## 開発

```sh
npm install
npm run dev     # ローカル開発
npm run deploy  # Cloudflare Workers へデプロイ
```

`main` への push で GitHub Actions が自動デプロイします(リポジトリの Secrets に `CLOUDFLARE_API_TOKEN` が必要)。
