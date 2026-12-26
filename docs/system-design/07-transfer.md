# 7. 音源の保存と管理の移管

[Dance Music Library システム設計書](../system-design.md)

## 7.1 PCからPortableに保存

1. Portableが曲IDを指定してメタデータを取得する。PCは[配信用の音源情報](../../electron/main/services/portable-audio.ts)を準備する。
2. Portableは受け取ったハッシュを指定して音源を要求する。データ量とSHA-256を照合し、検証した音源を `media`、曲の参照を `tracks` に保存する。
3. 接続中の変更や再接続時に[保存情報の同期処理](../../portable/src/providers/saved-library.ts)がPC側の曲情報を反映する。途中で接続先や対象が変わった場合は古い処理を中断する。

PCへ管理を移したアルバムも、PCで追加した未保存の曲をまとめてダウンロードできる。保存・削除操作の表示はアルバムの管理元と保存状態で判定する。Portable版のZIP書き出しでは、取り込み元を問わず表示中のアルバムの曲順に従い、保存済みの各曲を1回ずつ含める。曲情報のCSV出力はPC版のみで、Portable版は既存CSVの読み込みに対応する。

| PCでの変更                             | Portableの保存済みデータへの反映                                         |
| -------------------------------------- | ------------------------------------------------------------------------ |
| 曲名、アルバム名、タグ、メモ、曲番など | 接続時または一覧更新時に情報を更新。端末の保存日時や独自のリストを維持   |
| ジャケット画像・位置調整               | 文字情報と分けて取得。画像の取得に失敗した場合は以前の画像を残す         |
| 音源ファイルの差し替え                 | 音源を自動転送しない。新しい内容の保存には再ダウンロードが必要           |
| 曲・アルバムの削除                     | 端末の保存音源を自動削除しない。[復旧](08-recovery.md)が可能な場合がある |

## 7.2 Portableで取り込んだアルバムをPCへ移管

端末で管理を引き継ぐ旨を確認してから「PCへ送る」を実行し、PCで受け取りを承認する。通常の転送はアプリ内で完結する。内部では[送信用ZIP](../../portable/src/album-transfer.ts)を作成し、[PCの受信処理](../../electron/main/services/portable-album-inbox.ts)が分割して受け取る。

```mermaid
sequenceDiagram
  participant D as Portable
  participant R as PC受信処理
  participant L as PCライブラリ
  D->>R: 送信申請（タイトル、曲数、容量）
  R->>R: 競合確認と利用者の承認
  R-->>D: 受付ID
  loop ファイル末尾まで
    D->>R: 受付ID、書き込み位置、分割データ
  end
  D->>R: 送信完了
  R->>L: 内容検証、重複照合、取り込み
  L-->>R: 取り込み結果
  R-->>D: 取り込み件数とスキップ件数
  D->>D: 全曲分の結果を確認し、PCを管理元として保存
  D->>R: 送信元とPC登録の照合
  R-->>D: PCのアルバムIDと曲IDの対応
  D->>D: 保存済みの参照を更新し、同じアルバムを1枚に統合
```

- **受付**　`/api/portable/album-transfer` 以下の `/{id}/chunk/{offset}`、`/{id}/complete`、`/{id}/cancel` をPOSTで呼ぶ。PC全体で同時に受け付ける転送は1件。承認待ちは90秒、承認後の転送待ちは10分。1回の分割データは最大4 MiB。
- **検証**　[転送仕様](../../shared/portable-album-transfer.ts)で1〜1,000曲、転送全体1 GiB、音源1曲128 MiB、ジャケット10 MiB、マニフェスト2 MiBを上限とする。[PC側](../../electron/main/services/portable-album-transfer.ts)で申請内容とマニフェスト、ファイル名、サイズ、ハッシュを照合する。
- **移管の確定**　Portableは `imported + skipped = 送信曲数` を確認してから[管理元を記録](../../portable/src/storage/album-edits.ts)する。PCの登録と端末の保存はそれぞれ別の処理であり、PCへの登録後に端末の記録が失敗することもある。その場合は再送を案内する。
- **再照合**　`portable-album:<transferId>` の取り込み記録、ファイル名、ハッシュを使って照合する。すでにそのPCが管理元の場合は、正規化したタイトル、曲数、全曲の内容が一致する候補が一意かも確認できる。
- **端末内の参照**　[linkSavedDeviceAlbum](../../portable/src/storage/library.ts)がトランザクション内でPC側のIDと移管元情報を保存する。端末の曲キーと音源を保持するため、端末プレイリストの参照やオフライン再生を維持できる。

---

← [6. 端末接続と通信](06-network.md) · [設計書の目次](../system-design.md) · [8. 削除と復旧](08-recovery.md) →
