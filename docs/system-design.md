# Dance Music Library システム設計書

| 項目       | 対象                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------- |
| 基準日     | 2026年12月16日                                                                               |
| 実装基準   | Git `f0d78e0`（再生速度の直接入力を含む）                                                    |
| PC版       | [Dance Music Library](../package.json) 0.8.0 · macOS向けElectronアプリ                       |
| Portable版 | [Dance Music Portable](../portable/package.json) 0.5.0 · ブラウザ／ホーム画面から起動するPWA |

表のバージョンは今回の配布対象を示し、実装基準は機能を確認したコミットを示す。各版の変更点は[更新履歴](../CHANGELOG.md)を参照。本書は現行コードの動作と設計上の制約を記録する。初期の要件や検討経緯は[PC版仕様書](specification.md)と[Portable版仕様書](portable-specification.md)に残している。

## 目次

| 章                          | 項目                                                        | 主な内容                                                     |
| --------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| <a id="architecture"></a>1  | [全体構成](system-design/01-architecture.md)                | PCとPortableの構成図、主要モジュール、PC起動時の流れ         |
| <a id="ownership"></a>2     | [管理元と操作権](system-design/02-ownership.md)             | アルバムを編集する端末、再生先、PCを遠隔操作できる端末の違い |
| <a id="storage"></a>3       | [保存先とデータモデル](system-design/03-storage.md)         | SQLiteのテーブルと関連図、IndexedDB、曲とアルバムの識別子    |
| <a id="import"></a>4        | [取り込みと選曲](system-design/04-import.md)                | 音源・ZIP・CSVの取り込み、タグ、テンポ検索とBPM・MPM換算     |
| <a id="playback"></a>5      | [再生制御](system-design/05-playback.md)                    | 再生順、予約、タイマー、速度変更、音程維持                   |
| <a id="network"></a>6       | [端末接続と通信](system-design/06-network.md)               | 端末登録、操作権の引き継ぎ、API、イベント通知、通信の保護    |
| <a id="transfer"></a>7      | [音源の保存と管理の移管](system-design/07-transfer.md)      | PCから端末への保存、端末からPCへの転送と管理元の変更         |
| <a id="recovery"></a>8      | [削除と復旧](system-design/08-recovery.md)                  | 削除の種類、元のIDでの復旧、再取り込み時の重複防止           |
| <a id="distributed"></a>9   | [分散処理と端末間の整合性](system-design/09-distributed.md) | 複数端末の役割分担、同時操作の制御、通信断からの復帰         |
| <a id="operations"></a>10   | [バックアップ・更新・診断](system-design/10-operations.md)  | 復元できるデータの範囲、各版の更新方法、再生診断ログ         |
| <a id="verification"></a>11 | [変更時の確認項目](system-design/11-verification.md)        | 関連テスト、実行コマンド、複数端末での確認手順               |
