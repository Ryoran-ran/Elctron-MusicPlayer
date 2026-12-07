# iPhone PWA無音・添付ログの調査（2026-12-07）

原因は未確定。今回の変更は診断の強化であり、無音を解消したという判定ではない。既存のフェード後の連続再生とは別件として調査する。

## 対象と確定事項

添付JSON `Dance-Music-diagnostics-2026-12-07T12-01-26-150Z.json` を解析した。1,083レコード、5セッション。先の4セッションは0.0.8、最後の1セッションは0.0.9。書き込み失敗・省略は記録されていない。元ファイルのSHA-256は `4ff2876d29de5487558380c2fb1ba479109e7739aff4a54586492c38a0f112c4`。音源・生のログはリポジトリに追加していない。

以下は日本時間。`no-sound` はイベント名ではなく、`user-report` の `detail.symptom` に記録されている。

| 時刻                | 確認できた動作                                                                |
| ------------------- | ----------------------------------------------------------------------------- |
| 21:01:02.975        | 0.0.9のセッション開始。standalone=true                                        |
| 21:01:07.181        | このセッションで最初の選曲。autoplay=true                                     |
| 21:01:07.187–07.264 | 出力作成、runningへの遷移、準備Promiseの完了                                  |
| 21:01:07.265        | 9,203,291バイトのaudio/mpeg Blobを読み込み、sourceRevision=1                  |
| 21:01:07.464        | playingイベントとplay-resolved。stale=false、readyState=4                     |
| 21:01:07.716        | メディア時刻0.1261秒、AudioContext時刻0.4507秒                                |
| 21:01:19.496        | toggle要求直前。メディア時刻11.6053秒、AudioContext時刻12.232秒、paused=false |
| 21:01:19.506        | 一時停止。メディア時刻11.6118秒                                               |
| 21:01:23.222        | user-report / no-sound。paused=true、AudioContextはrunning・15.9573秒         |

- 再生中の約12秒間にメディア時刻とAudioContext時刻の両方が進んでいる。記録時そのものは一時停止済みであり、「異常記録時も再生中」とは解釈しない。これは直前の無音の申告を否定するものではない。
- readyState=4、全曲分のbuffered/seekable範囲、再生開始Promiseの成功、音源読み込みを確認。これらはデコード後のPCM信号や物理的な発音を証明しない。
- 音量1、muted=false、fadeGain=1、Gain値1、フェード無効、待ち時間なし、pendingSeekなし。最後のセッションではシーク、前曲終了、バックグラウンド遷移、interrupted、古い再生要求の完了は記録されていない。
- 最後のセッションではoutputLatencyは約0.01558秒。AudioSession.typeはplaybackだが、stateはnullで、APIが値を返したかは確認できない。
- ログ全体でmedia.errorの値はすべてnull。play-rejected・load-failed・output-prepare-failedも0件。

したがって「前曲の終了処理」だけでは最新の事象を説明できない。新規AudioContextの作成・最初の曲でも発生したという申告と整合する。

## 旧版の遅延値・位置変更・割り込み

- 0.0.8の3セッションでoutputLatencyが約95,148秒、10,435,788秒、14,584,993秒という非現実的な値を一時的に返している。21レコードに現れ、各出力の起動直後・AudioContext時刻0付近の短い期間に集中する。0.0.9の異常記録前には同じ外れ値がない。
- ソースはoutputLatencyを診断に読むだけで、再生時刻や音量の計算には使用していない。ブラウザーの起動時の計測・出力状態を疑う材料だが、直接原因とは断定できない。
- `seek-settled success=false` は6件。すべて先頭へ戻す位置変更の途中に次の曲の読み込みが続き、`stop(false)` が既存の位置変更を中止するコードと整合する。ログに中止理由がなかったため、タイムアウトやデコード障害と同一視しない。今回から理由を区別する。
- 0.0.8には非表示中のinterruptedと表示復帰時のrunningが2組ある。0.0.9の当該セッションでは観測されていない。
- `media:suspend` はHTMLMediaElementの読み込みに関するイベントで、AudioContextのsuspendedとは区別する。最新セッションではその後playingへ進んでいる。

## ソースとの照合・原因候補

`LocalPlayback` は同一Audio要素を使い、初回だけ `MediaElementAudioSource → Gain → destination` を接続する。曲変更はBlob URLと選択情報を替える。終了・停止は古い待機・シーク・要求をrevisionで無効化し、音量を復元する。closeは破棄時だけで、無音時に再生成を繰り返す処理はない。最新のログにはゲイン残留・ミュート・古い要求の上書きの明確な証拠は見つからなかった。

未確定の候補は、デコードからMediaElementAudioSourceへの橋渡し、Web Audioの出力経路、iOSの音声出力／PWA状態。既存ログは音声信号を観測しておらず、区別できない。

WebKitにも[APIが成功し続けるのにWeb Audioと直接のaudio要素の両方が無音になる報告](https://bugs.webkit.org/show_bug.cgi?id=323104)と、[PWA復帰後にrunningでも無音になる報告](https://bugs.webkit.org/show_bug.cgi?id=291892)がある。同じ原因と確定したわけではなく、修正版OSや特定の回避策が本アプリに有効とは判断しない。[runningのまま時計が止まる報告](https://bugs.webkit.org/show_bug.cgi?id=263627)もあるが、今回はAudioContext時刻が進む点で異なる。

## 追加した診断

- 本来の出力経路を維持し、Sourceから前段Analyser、Gainから後段Analyserを分岐接続する。Analyserからdestinationへは接続しないため音を二重に流さない。無音検出による自動再生・シーク・再生成・再接続は行わない。
- 表示中・running・再生中に約2秒ごとに2,048サンプルのRMS・ピークを記録する。音声サンプル自体や周波数配列を保存しない。正常／異常の手動記録時は条件を満たせばその場でも測定する。
- 一時停止、読み込み／シーク待ち、開始待ち、非表示、割り込み、破棄では定期測定を止める。計測できない間は古い測定を最新の値として扱わず、lastPlaying・ageMs・sameSourceで区別する。一時停止後も直前の測定を残す。
- 再生Audio・AudioContext・Source・Gain・destinationをセッション内のIDで識別。`output-graph-connected`、`output-probes-created`、`output-state`、`audio-session-state`、`output-graph-disconnected`を記録する。接続情報はアプリが発行した接続であり、ブラウザー内部・OSの配線状態を検査したものではない。
- `output-signal` に入力・出力レベルと時刻差を記録する。低レベルの観測時間は同じ曲の連続した測定で両方の時計が進む場合だけ延長する。中断・曲変更・長い測定間隔・時計停止・ミュートやゲイン0では延長しない。断続的な短い測定窓なので、期間全体の無音を証明する値ではない。
- 低レベルでも自動的に不具合と判定しない。無音区間、意図的なミュート・フェード、測定窓の差、モノラルへのダウンミックスでの位相相殺も考慮する。
- 正常に聞こえる状態もユーザーが記録でき、`sound-present` と `no-sound` を比較できる。測定上の信号とユーザーが聞いた結果を区別する。
- 取得APIに失敗したら測定を停止し、音声経路はそのまま維持する。2,000件／4MiB、非同期保存、手動エクスポートは維持。既存DBの変更はない。追加項目はschema=1の任意項目で、診断の改訂をdiagnosticsRevision=2として識別する。古いレコードには信号情報がない。

| 同じ測定時点の情報            | 次に確認する対象                                              |
| ----------------------------- | ------------------------------------------------------------- |
| 前後とも低レベル              | 無音区間や測定条件を除外し、デコード・Sourceへの橋渡しを調査  |
| 前段は信号あり・後段のみ低い  | 音量・ミュート・フェード値とGainを照合                        |
| 前後とも信号あり・実際は無音  | destination以降、OSの出力先・音声セッション・ブラウザーを調査 |
| runningだがContextの時刻差が0 | 時計停止・出力処理停止の候補として他の状態と照合              |

## 変更ファイルと検証

- `portable/src/diagnostics/signal.ts`：副経路のプローブと観測値。
- `portable/src/providers/local.ts`：ID・経路履歴、測定の開始／停止、AudioSession観測、シーク理由。
- `portable/src/diagnostics/journal.ts`、`portable/src/main.tsx`：診断改訂番号と正常状態の手動記録。
- `portable/src/PortableDiagnostics.tsx`：記録操作と案内。
- `tests/portable-signal.test.ts`、`tests/portable-playback.test.ts`、`tests/portable-diagnostics.test.ts`、`tests/browser/portable-end-output.spec.ts`、`tests/e2e/portable.spec.ts`、`scripts/test.mjs`：回帰テスト。
- README、CHANGELOG、診断手順・タスク記録：調査結果と操作手順。実行結果はタスク記録に記載する。

ロジック221件、WebKit8件、Electronの関連操作3件が成功。フェード終了後の単曲停止・連続・1曲ループ・アルバムループはWebKitの実際の前後信号も検証した。ビルド・型チェック・Lintも成功。検証中には、再生要素が一時停止解除された直後は最初のサンプルがまだ届かない時間があることと、AudioParamの0.4が約0.400000006として返る精度差も確認した。テストは信号の到達と許容誤差を考慮して確認し、これらを今回の持続的な無音の原因と判断してはいない。

## iPhone実機で確認すること・残る限界

1. 同じホーム画面PWAで正常に聞こえるときに正常状態を記録する。
2. 初回の曲、自然終了後の別曲、停止・シーク後、ロック・バックグラウンド・着信・出力先変更後を確認する。フェード無効と、フェード有効＋連続再生の両方を試す。
3. 無音になったら、可能なら一時停止や曲変更の前に異常を記録して出力する。一時停止済みでも直前の測定は残るが、最初の測定前や非表示中の発生は測定できない。
4. OSの音量・消音状態・Bluetooth/AirPlayなどの出力先と、別アプリでは聞こえるかを記録する。

WebKitテストはMac上のテストブラウザーであり、iPhone PWAのスピーカー・OS・ロック・着信を再現したものではない。物理出力の復旧や、長時間利用時のバッテリー影響は実機確認が残る。出力後段に信号があるのに無音が再現する場合は、同じ端末・音源をWeb Audio経由と新しいHTMLAudioElementの直接再生で手動比較する価値がある。現段階では直接再生への自動切り替えは追加していない。既存Audio要素はSourceへ結び付け済みで、単に切断しても直接再生へ安全に戻せず、iOSの音量・フェード機能にも影響するため。
