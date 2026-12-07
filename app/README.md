# 直通 デスクトップ版 (App)

Electron 製のデスクトップアプリです。ペアリングは Cloudflare Workers(`https://direct.zixiang0623.workers.dev`)経由の8文字コード。画面共有とリモート操作(デスクトップ版のみ)に対応します。

- Windows: リモート操作を求められても確認ダイアログは出さず、そのまま許可します。操作中は画面上部に停止ボタンが出て、`Ctrl+Shift+Alt+X` でいつでも止められます。
- macOS: 従来どおり、操作を許可するかを毎回確認します(アクセシビリティの許可も必要)。

## 開発

```sh
cd app
npm install
npm start
```

## ビルド

GitHub Actions の「Build App」(`.github/workflows/build-app.yml`)で、Windows の `Chokutsu-<version>-portable.exe` と macOS の `Chokutsu-<version>-x64.dmg` / `-arm64.dmg` を作ります。手動実行するか、`app-v*` のタグを push すると、GitHub Releases に添付されます。

## macOS で「壊れているため開けません」と出たとき

署名・公証をしていないため、ダウンロードしたアプリに付く隔離属性が原因で出ることがあります。ターミナルで次を実行してから開き直してください。

```sh
xattr -cr /Applications/Chokutsu.app
```
