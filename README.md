# 直通 (direct)

ブラウザ同士で直接つながるチャットとファイル転送。WebRTC P2P で通信し、サーバーには何も残りません。

- 公開ページ: https://direct.zixiang0623.workers.dev/
- 本体は単一の HTML ファイル (`src/chokutsu_p2p.html`) で、Cloudflare Workers から配信しています。

## 開発

```sh
npm run dev     # ローカル開発
npm run deploy  # Cloudflare Workers へデプロイ
```
