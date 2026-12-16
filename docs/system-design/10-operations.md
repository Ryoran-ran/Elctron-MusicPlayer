# 10. バックアップ・更新・診断

[Dance Music Library システム設計書](../system-design.md)

| 領域                                                             | 現行の設計                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [PCのバックアップと復元](../../electron/main/services/backup.ts) | ライブラリのDBと管理ファイルをフォルダへ保存し、`dance-music-backup.json` で内容を管理する。復元前にハッシュなどを検証し、作業領域で準備する。入れ替え前のデータを `DanceMusicLibrary-BeforeRestore-…` に退避し、`.dance-music-restore.json` で中断に備える |
| バックアップの範囲外                                             | ライブラリ外のPC設定、使用履歴、端末登録、`hostId`、各Portableの保存領域。PC交換時はこれらの引き継ぎを別に考慮する                                                                                                                                          |
| [PCの更新](../../electron/main/services/updates.ts)              | GitHubの最新安定リリースと利用中のバージョンを比較し、該当CPU用の配布物を確認してリリースページを案内する。インストールは手動                                                                                                                               |
| [Portableの更新](../../portable/src/app-update.ts)               | [ビルド時](../../portable/vite.config.ts)に生成したService Workerがアプリ資材をキャッシュする。更新時に公開版を確認し、待機中のWorkerに `APPLY_UPDATE` を送り、制御の切り替わり後に再読み込みする。音源・設定は別のIndexedDBに保持する                      |
| [Portableの再生診断](../../portable/src/diagnostics/journal.ts)  | 診断用DB `dance-portable-diagnostics` に最大2,000件・合計4 MiB、1件12 KiBの上限で記録。JSONに出力できる。調査手順は[再生診断](../portable-playback-diagnostics.md)を参照                                                                                    |

iPhoneではブラウザとホーム画面アプリで登録や保存領域を共有できない場合がある。利用する起動方法を決めてから、その画面でPC登録と音源保存を行う。端末のサイトデータを消去する前に、端末独自の音源がPCなどにも保存されていることを確認する。

---

← [9. 分散処理と端末間の整合性](09-distributed.md) · [設計書の目次](../system-design.md) · [11. 変更時の確認項目](11-verification.md) →
