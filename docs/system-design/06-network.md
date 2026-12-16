# 6. 端末接続と通信

[Dance Music Library システム設計書](../system-design.md)

PC側の[接続サーバー](../../electron/main/services/remote.ts)とPortable側の[接続クライアント](../../portable/src/providers/remote.ts)がHTTP(S)で通信する。PCへの要求にはHTTP、PCからの状態通知にはサーバー送信イベント（SSE）を使う。[通信の型と検証](../../shared/remote.ts)を両版で共有する。

## 登録・操作・通知

```mermaid
sequenceDiagram
  participant D as Portable
  participant S as PC接続サーバー
  participant P as PC再生画面
  D->>S: QRの招待情報と端末名で登録
  S-->>D: 端末トークンとhostId
  D->>S: セッション・ライブラリ取得、SSE開始
  D->>S: PC再生の操作権を要求
  S-->>D: 現在の操作権を通知
  D->>S: 再生コマンド
  S->>P: 認証・操作権・引数を検証してIPCで転送
  P-->>S: 要求IDに対応する結果
  S-->>D: コマンド応答
  P-->>S: 再生状態の変化と定期通知
  S-->>D: SSEで再生状態を配信
```

初回登録ではPC側で端末接続とPortable利用を許可し、端末でQRコードまたは招待URLを読み取って登録を実行する。読取だけでは再生を開始しない。登録後の要求はBearerトークンで認証する。[PC側の登録情報](../../electron/main/services/remote-devices.ts)にはトークンのハッシュを保管する。再接続と操作権の取得は個別の操作となる。

PC側でPortable利用の許可をオフにすると、受信中の転送を中止し、操作権を解除して通知用の接続を閉じる。端末に保存済みの音源は残る。

## 主要API

| メソッド・パス                                                                   | 役割                                                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `POST /api/portable/connect`                                                     | 招待情報を使った端末登録                                                                          |
| `GET /api/session`、`GET /api/state`、`GET /api/library`                         | 接続・操作権、再生状態、PCライブラリの取得                                                        |
| `GET /api/events`                                                                | SSEで再生状態、セッション、ライブラリ変更、登録解除などを通知。ライブラリ変更時に一覧を再取得する |
| `POST /api/claim`、`POST /api/release`                                           | 操作権の取得・引き継ぎ・解放                                                                      |
| `POST /api/command`                                                              | PCでの再生、一時停止、シーク、速度変更など                                                        |
| `GET /api/cover/{id}?v={hash}`                                                   | ジャケット画像の取得                                                                              |
| `GET /api/portable/audio/{id}/metadata`、`GET /api/portable/audio/{id}?v={hash}` | 保存前の情報取得、指定した内容の音源取得                                                          |
| `GET /api/portable/cd-catalog`                                                   | PC経由のCD情報取得                                                                                |
| `POST /api/portable/album-transfer`                                              | 端末からの送信・復旧の受付。続きの処理は[第7章](07-transfer.md)を参照                             |
| `POST /api/portable/album-link`                                                  | 端末から送信済みのアルバムとPC登録の照合                                                          |

## 排他・互換性・安全性

- コマンド本文を読み取った後も操作権を再確認する。[PC画面との橋渡し](../../src/features/player/useRemoteHost.ts)では要求ごとに結果を返す。処理中のコマンドと競合すると409、8秒以内に結果が返らなければ504となる。タイムアウト時は現在の状態を確認してから再操作する。
- `nextPlayback`、`preservePitch`、`maxSpeed` の対応を通信時に伝える。旧クライアント向けには未対応の項目を省き、速度上限を150%に制限する。
- PC画面はサンドボックスとコンテキスト分離を使い、Node.jsへの直接アクセスを無効にする。IPCでは送信元のウィンドウ、フレーム、URLを検証する。メディア取得ではトークンと管理フォルダ内のパスを検証する。
- 接続サーバーでは接続先ホストやブラウザの送信元、端末登録、機能ごとの許可を確認する。平文HTTPには通信の暗号化がない。HTTPSの構成と証明書の扱いは[接続手順](../remote-https.md)を参照。

---

← [5. 再生制御](05-playback.md) · [設計書の目次](../system-design.md) · [7. 音源の保存と管理の移管](07-transfer.md) →
