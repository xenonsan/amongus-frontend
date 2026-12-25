# amongus-frontend

Among Us（WebGL版）の**フロントエンド複製パッケージ**です。

ゲームサーバー（Impostor）とModワークショップは元サーバー
`https://among.us.hospitaldelninodif.gob.mx` のまま共有し、
このパッケージは「クライアントの配信」と「通信のリバースプロキシ」だけを行います。
デプロイするたびに、同じ部屋・同じワークショップにつながる入口を増やせます。

## 仕組み

```
プレイヤーのブラウザ
   │  https://あなたのインスタンス/
   ▼
このサーバー (npm start / Node、依存パッケージなし)
   ├─ / , /Build/*, アイコン等  → public/ のビルド済みクライアントを配信
   └─ /ws (WebSocket), /api/*, /health, /workshop/*, /feedback
                                → 元サーバーへリバースプロキシ
                                     ├─ Impostor（ゲームサーバー）
                                     └─ Modワークショップ
```

クライアントは同一オリジンへ接続する作りなので、プレイヤーから見た通信は
すべてあなたのインスタンス経由になります。元サーバーへ直接は接続しません。

## クイックスタート

```bash
npm install   # 依存パッケージはないので一瞬で終わります
npm start     # http://localhost:3000
```

Node.js 18 以上が必要です。

## 環境変数

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `PORT` | `3000` | 待ち受けポート（Render等では自動設定） |
| `ORIGIN_URL` | `https://among.us.hospitaldelninodif.gob.mx` | プロキシ先の元サーバー |
| `HOST` | `0.0.0.0` | 待ち受けホスト |

## Renderにデプロイ

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/xenonsan/amongus-frontend)

リポジトリをフォークして上のボタンからデプロイするか、
Renderのダッシュボードで New → Web Service → このリポジトリを選択してください。
`render.yaml` が入っているので設定は自動で入ります
（Build: `npm install` / Start: `npm start` / Health Check: `/_health`）。

無料プランは15分アクセスがないとスリープし、次回アクセス時に起動待ちが発生します。

## Vercelにデプロイ

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/xenonsan/amongus-frontend)

リポジトリをインポートするだけでOKです（Framework Preset: Other）。
`public/` が静的配信され、`vercel.json` の rewrites で
`/api/*`・`/health`・`/workshop/*`・`/feedback`（バグ報告・要望ページ） が元サーバーへプロキシされます。画面右下の「バグ報告・要望」リンクから、どのインスタンスでも同じ窓口に投稿できます。

注意（未検証）:

- **WebSocket（`/ws`）がVercelのrewritesを通るかは未検証です。**
  通らない場合はゲームへの接続ができません。その場合はRender等、
  常駐Nodeサーバーが動く環境を使ってください。
- 大きな `Build/*.unityweb` はBrotli圧縮版だけを同梱しているため、
  Vercelでは元サーバーからプロキシ配信する設定になっています。

## Docker

```bash
docker build -t amongus-frontend .
docker run -p 3000:3000 amongus-frontend
```

## 同梱物について

- `public/` はビルド済みWebGLクライアント一式（約46MB）。
  大きなファイルはBrotli圧縮版（`.br`）だけを同梱し、
  Brotli非対応クライアントにはサーバー側で展開して配信します。
- クライアントを更新するときは、元サーバーの配信物で `public/` を差し替えて
  再デプロイしてください。
- ライセンスは未設定です（要確認）。

## 注意

- 部屋・ワークショップ・Modは全インスタンス共通です
  （元サーバーを共有しているため）。
- 元サーバーが落ちている間は、プロキシ先が `502` を返しゲームに接続できません。
