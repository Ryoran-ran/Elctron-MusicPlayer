# 1. 全体構成

[Dance Music Library システム設計書](../system-design.md)

社交ダンスの練習やパーティーで、CD単位の音源を整理し、種目やテンポから曲を選んで再生する。PCとPortableはそれぞれ手元の音源を単独で再生できる。両者の連携時はPCがローカルネットワーク内で接続を受け付ける。常設のクラウドサーバーは不要。

両版の画面はReactとTypeScriptで実装し、Viteでビルドする。PC版はElectronのメインプロセスがファイルとSQLite（better-sqlite3）を扱い、Portable版はブラウザのIndexedDBを使う。端末間でやり取りするデータはZodのスキーマで検証する。

```mermaid
flowchart LR
  subgraph PC["PC版 · Electron"]
    UI["画面・PC再生"] <-->|"preload / IPC"| Main["メインプロセス"]
    Main <--> Lib["ライブラリ処理"]
    Lib <--> DB[("SQLite")]
    Lib <--> Files[("音源・画像")]
    Files --> Media["dance-media"]
    Media --> UI
    Main <--> LAN["端末接続サーバー"]
  end
  subgraph Mobile["Portable版 · PWA"]
    View["画面"] <--> Client["表示統合・再生先の選択"]
    Client <--> Remote["PC接続"]
    Client <--> Local["端末再生・保存"]
    Local <--> IDB[("IndexedDB")]
  end
  Remote <-->|"HTTP(S) / SSE"| LAN
```

## 主な構成要素

| 領域                 | 担当する処理                                                                                     | 実装の入口                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| PC画面               | CD棚、アルバム詳細、グループ、プレイリスト、曲の情報、設定、再生バー                             | [App.tsx](../../src/App.tsx)、[Player.tsx](../../src/components/Player.tsx)                                                                       |
| PCメインプロセス     | ウィンドウ、保存先、ライブラリ、端末接続、メディア配信の初期化                                   | [main/index.ts](../../electron/main/index.ts)                                                                                                     |
| PC内部の通信         | `window.libraryApi` を公開し、呼び出し元と引数を検証してサービスを呼ぶ                           | [preload](../../electron/preload/index.ts)、[IPC](../../electron/main/ipc/index.ts)、[型定義](../../shared/types.ts)                              |
| ライブラリ           | 操作の排他制御、ファイル処理、DB更新、画面用データの組み立て                                     | [LibraryService](../../electron/main/services/library.ts)、[リポジトリ](../../electron/main/repositories/library.ts)                              |
| Portable画面         | 接続、保存、取り込み、転送、更新を集約。スマホのミニバーと詳細画面、広い画面のサイドパネルに対応 | [main.tsx](../../portable/src/main.tsx)、[PortablePage.tsx](../../portable/src/PortablePage.tsx)、[RemoteApp.tsx](../../src/remote/RemoteApp.tsx) |
| Portableのデータ統合 | 接続中のPCと端末のライブラリをまとめ、画面上のIDを各保存先のIDへ変換して操作を振り分ける         | [portable-client.ts](../../portable/src/providers/portable-client.ts)                                                                             |
| 共通処理             | テンポ換算、タグ、再生規則、通信データの型と検証                                                 | [shared](../../shared/)                                                                                                                           |

## PC起動時の流れ

1. [管理フォルダ](../../electron/main/services/managed-library.ts)を決定し、ライブラリの実パスとDBを確認する。
2. DBのバージョンを確認して必要な移行を行い、中断されたPortable復旧処理と完全削除の後処理を確認する。
3. [スキャナー](../../electron/main/services/scanner.ts)で管理フォルダを読み、曲の追加やファイルの欠落をDBに反映する。
4. ライブラリを開くときに `libraryToken` を発行する。画面にはアルバム、曲、削除済みの曲、プレイリスト、グループ、警告などを `LibrarySnapshot` として返す。
5. PCでの再生時は[メディア配信処理](../../electron/main/services/media.ts)が `dance-media://<libraryToken>/track/<id>` を管理下のファイルに解決する。範囲読み込みに対応し、シーク時に必要な部分を返す。

---

[設計書の目次](../system-design.md) · [2. 管理元と操作権](02-ownership.md) →
