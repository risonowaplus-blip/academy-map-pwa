# Mirel Map 継続ログイン（公開前）
このブランチは、既存のGitHub Pages URLとGoogle Apps Script APIを維持する認証移行案です。
**Google OAuthクライアントの秘密情報とD1を設定し、実機で動作確認するまで main にマージしないこと。**

## Cloudflare
- Worker: mirel-map-auth / 公開先: https://mirel-map-auth.risonowa-system.workers.dev
- D1: mirel-map-auth を作成し schema.sql を実行。DBバインディング名は DB。
- wrangler.toml の database_id を実際のIDに置き換える。
- GOOGLE_CLIENT_ID: 現行 config.js の Google OAuth クライアントID。
- GOOGLE_CLIENT_SECRET: 同じGoogle Cloud OAuth Webクライアントの秘密。WorkerのSecretに直接設定。GitHub、チャット、変数の平文設定には入れない。
- SESSION_ENCRYPTION_KEY: 32バイトのランダムな値を64桁16進数として生成し、Worker Secretに設定。変更すると既存セッションは復号できない。
- cron: 失効したセッションを毎日削除。

## Google Cloud
既存 Web OAuth クライアントを使用し、承認済みJavaScript生成元が https://risonowaplus-blip.github.io であることを確認する。
Google Identity Services code model の popup モードで交換するため redirect_uri は生成元。OAuth同意画面の公開・審査状態およびスプレッドシートスコープの利用を確認。
初回は再認証が必要。refresh_token が発行されない場合は同意の見直しが必要。

## 公開前チェック
1. Workerの単体テスト: node --test auth-worker/*.test.mjs
2. 既存APIを利用するテスト用Googleアカウントで初回ログイン・データ読込・保存・ワークスペース切替。
3. アクセストークン失効後にアプリを再起動し、ログイン画面を表示せずデータ読込・保存ができること。通信エラー時には再試行できること。
4. 別アカウントへの切替、明示ログアウト、Google側の許可取消後の再認証、旧PWAキャッシュの更新。
5. 無効なSession、別Origin、不正なOAuthコードを拒否すること。
6. 上記完了後に main にマージしGitHub Pagesの本番反映を確認する。

セッションの有効期限は最終トークン更新から365日。Google側のトークン取消等によりそれより早く再認証が必要になる場合がある。
ブラウザには不透明なセッションIDのみ保存し、Google refresh_token はD1でAES-GCM暗号化し、Googleアクセストークンはメモリにのみ保持する。
