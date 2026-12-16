# 3. 保存先とデータモデル

[Dance Music Library システム設計書](../system-design.md)

## 3.1 PCの保存先

基点はElectronの `app.getPath('userData')`。標準の保存先は `~/Library/Application Support/Dance Music Library/`。ライブラリのバックアップ範囲と、端末固有の設定を区別する。

| 基点からの相対パス                                         | 内容                                                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `Library/library.sqlite`                                   | アルバム、曲、タグ、並び順、取り込み記録、復旧用の管理情報                                                                    |
| `Library/albums/`                                          | 取り込んだ音源などの管理コピー                                                                                                |
| `Library/.dance-covers/`、`Library/.dance-imports/`        | ジャケット画像、取り込み用の作業領域                                                                                          |
| `preferences.json`                                         | 再生速度、音量、音程維持、タイマー、表示設定など。[一時ファイルから置換](../../electron/main/services/preferences.ts)して保存 |
| `history.sqlite`                                           | [使用履歴](../../electron/main/services/history.ts)。記録の停止とCSV出力に対応し、上限は10万件                                |
| `remote-devices.json`、`remote-devices.json.portable.json` | 接続設定、登録端末とトークンのハッシュ、Portable接続の設定                                                                    |
| `portable-host.json`                                       | PCを識別する永続的な `hostId`。ライブラリの外に保持                                                                           |

## 3.2 SQLite

[DB定義と移行処理](../../electron/main/database/index.ts)では外部キーを有効にし、WALと5秒のロック待ちを使用する。標準スキーマは `user_version = 10`。試作版のバージョン11も読み込み対象。空でない未識別のバージョン0や対応上限を超えたDBは開かない。

```mermaid
erDiagram
  import_sources ||--o{ imported_files : records
  albums ||--o{ tracks : contains
  albums ||--o{ album_tags : has
  tags ||--o{ album_tags : labels
  tracks ||--o{ track_tags : has
  tags ||--o{ track_tags : labels
  playlists ||--o{ playlist_entries : orders
  tracks ||--o{ playlist_entries : appears_in
  album_groups ||--o{ album_group_members : groups
  albums ||--o{ album_group_members : belongs_to
```

| テーブル                              | 主なデータと制約                                                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `albums`                              | 数値ID、重複しない `folder_path`、タイトル、アーティスト、メモ、表裏の画像、画像の位置・倍率・回転                                                 |
| `tracks`                              | 数値ID、所属アルバム、重複しない `file_path`、曲名、アーティスト、曲番、長さ、BPM、メモ、`missing`、`deleted_at`。アルバムの削除に連動して行を削除 |
| `tags`、`album_tags`、`track_tags`    | 正規化した `name_key` でタグを一意にし、アルバム・曲に多対多で関連付ける                                                                           |
| `playlists`、`playlist_entries`       | リスト内の項目IDと曲IDを区別する。同じ曲を複数回登録でき、各項目に位置を持たせる                                                                   |
| `album_groups`、`album_group_members` | グループとアルバムの多対多の所属関係                                                                                                               |
| `import_sources`、`imported_files`    | 取り込み元と保存フォルダの対応、取り込み元キー・元のファイル名・内容ハッシュによる再取り込み判定                                                   |
| `settings`                            | キーと値。削除済みIDの上限、削除記録、曲IDの対応表、中断した削除・復旧処理の記録など                                                               |
| `playback_queue`                      | 旧キュー用に残るテーブル。現行の「次に再生」「最後の曲」の予約規則は[再生制御](05-playback.md)を参照                                               |

## 3.3 Portableの保存先

[IndexedDB](../../portable/src/storage/library.ts) の `dance-portable` バージョン1に次の4ストアを持つ。保存領域はブラウザのプロファイルと配信元に依存する。サイトデータを消去すると端末だけに保存していた音源も失われる。

| ストア     | キーと内容                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `tracks`   | `SavedTrack.key` ごとの曲情報。音源ハッシュ、元のPC・アルバム・曲の情報、端末編集、移管元や以前のPC参照、削除状態など |
| `media`    | SHA-256をキーにした音源のBlob。同じ内容を複数の曲から参照できる                                                       |
| `settings` | 端末再生の設定、アルバム編集情報、端末側のコレクションなど                                                            |
| `pairs`    | 接続先URLごとのPC識別子、名前、再接続用トークン                                                                       |

## 3.4 識別子の使い分け

| 識別子                                    | 有効範囲と役割                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `hostId` ＋ PCの `album.id` ／ `track.id` | どのPCのどのアルバム・曲かを表す。別PCの同じ数値IDを区別する                                                           |
| `SavedTrack.key`                          | Portable内部の参照。PC保存時は `<hostId>:<trackId>:<hash>`、端末取り込みは `file:…` 形式。移管後も既存のキーを保持する |
| SHA-256                                   | 音源の内容が一致するかを確認する。同じ音源を別のCDに収録する場合があるため、曲の所属は別に判定する                     |
| `transferId` ／ マニフェストの `albumId`  | 端末アルバムの送信元を識別するUUID。再送や移管後の照合に使う。1回の送信に割り当てる受付IDとは異なる                    |
| `libraryToken`                            | PCで開いているライブラリのメディア参照を検証するための一時的な値                                                       |
| `deviceToken` ／ `controllerId`           | 登録端末の認証と、現在のPC再生の操作権をそれぞれ表す                                                                   |

---

← [2. 管理元と操作権](02-ownership.md) · [設計書の目次](../system-design.md) · [4. 取り込みと選曲](04-import.md) →
