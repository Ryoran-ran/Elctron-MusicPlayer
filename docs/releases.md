# Mac版の配布と更新

現在のソースのバージョンはPC版 **0.6.0**／Portable版 **0.3.0** です。変更内容は[更新履歴](../CHANGELOG.md)を参照してください。

## 利用者の更新操作

1. 左下の `Dance Music Library · v…` を押し、「更新を確認」を押します。サイドバーを折りたたんでいるときは、左下の情報アイコンから開けます。
2. 新しい版があれば「ダウンロードページを開く」でGitHub Releasesを開きます。
3. 画面に表示されたCPUに合うDMGを選びます。`arm64`はApple Silicon、`x64`はIntel Macです。
4. バックアップを作成し、再生・取り込み・復元などの作業を終えてアプリを終了します。
5. DMGを開き、アプリを「アプリケーション」へドラッグして以前の版と入れ替えます。
6. 起動してバージョン・アルバム・設定を確認します。接続中のリモコンはページを再読み込みします。

音源・ライブラリDB・設定・使用履歴・登録端末はアプリ本体の外に保存します。アプリ名 `Dance Music Library` とデータ保存先を変更せず、既存データを引き継ぎます。通常は `~/Library/Application Support/Dance Music Library/` です。アプリの入れ替え時にこのフォルダを削除しないでください。

更新確認ボタンを押したときだけMain Processから公開リポジトリ `Ryoran-ran/Elctron-MusicPlayer` のGitHub Releases APIへ問い合わせます。音源・ライブラリ情報・端末登録情報は送信しません。タイムアウトは10秒、同時の確認はまとめます。下書き・プレリリース・不正なバージョンを更新対象にしません。このMac用DMGが添付済みの安定版だけを案内します。公開版がない場合やオフライン時も音楽の再生は継続します。

## 手元でテスト配布ファイルを作る

```sh
npm ci
npm run dist:mac
npm run test:packaged
```

`release/`へ次のファイルを作ります（Apple Siliconの場合）。Intel Macで実行すると`x64`になります。

- `Dance-Music-Library-0.6.0-mac-arm64.dmg`
- `Dance-Music-Library-0.6.0-mac-arm64.zip`
- `mac-arm64/Dance Music Library.app`

`dist:mac`はバージョンと更新履歴を確認してからビルドし、公開はしません。`test:packaged`は作成済みアプリを使い、起動・バージョン・SQLite・音源の取り込み・画像処理・再起動後の保存状態を一時プロファイルで検証します。普段のデータには触れません。

ネイティブ依存があるため、別CPU向けに`--x64`を付けるだけのクロスビルドは配布に使わず、それぞれのCPUのMacまたはCIで作成します。

## バージョンアップのルール

PC版とPortable版は、変更がある製品のバージョンだけを上げます。

- **PC版だけに変更がある場合**は、ルートの `package.json` と `package-lock.json` のバージョンを更新します。
- **Portable版だけに変更がある場合**は、`portable/package.json` のバージョンを更新し、PC版のバージョンは据え置きます。PC版に同梱するPortable版の変更にも、このルールを適用します。
- **両方に変更がある場合**は、それぞれのバージョンを更新します。

## 次のバージョンを作る

1. 修正は `patch`、機能追加は `minor` を使います。PC版は `npm version patch --no-git-tag-version`、Portable版は `npm --prefix portable version patch --no-git-tag-version` を実行します。機能追加の場合はコマンドの `patch` を `minor` に変更します。
2. `CHANGELOG.md` に、その版の見出しと変更内容を追記します。Portable版だけの更新は `## Portable 0.1.1` のように記載します。
3. `npm run release:check`、`npm run lint`、`npm test`、`npm run test:e2e`を実行します。
4. バージョン変更を含むPRを`main`へマージします。`main`への直接pushでも同じ処理が動きます。手元でのタグ作成・pushは不要です。
5. GitHub Actionsの「Build Mac release」が、`package.json`に対応するタグがまだない場合だけ、Apple Silicon・Intel向けのDMGとZIPを作成・検証します。両方の成功後、その実行のコミットへタグ（例: `v0.1.1`）を自動作成し、GitHub Releaseの**下書き**へファイルを添付します。テスト・ビルドの失敗時には新しいタグや下書きを作りません。
6. 作成物をダウンロードし、実機で確認してからReleaseの更新内容を整えて公開します。公開後、旧版アプリの「更新を確認」で案内されます。

同じバージョンのタグがある通常のマージでは、配布ビルドをスキップします。バージョン番号そのものは自動では上げません。既存のタグを別のコミットへ付け替えず、一度公開したバージョンのファイルも差し替えません。修正時は新しい版を作ります。

手動の「Run workflow」も、`main`を選ぶと未作成のバージョンの下書きまで作成します。作成済みの版はスキップします。`main`以外のブランチではArtifactsへの保存だけです。従来どおり手動でバージョンタグをpushした場合や、そのタグを指定して手動実行した場合も配布ビルドできますが、タグとアプリのバージョンが異なれば停止します。

下書き作成・添付で失敗した場合は、その実行の失敗したジョブを再実行してください。タグが作成済みでも同じコミットであれば再開し、下書きだけを更新します。公開済みReleaseへの上書きは拒否します。同じバージョンの下書き作成ジョブは同時実行しません。

自動化にはGitHub標準の`GITHUB_TOKEN`を使用し、個人アクセストークンの追加設定は不要です。このトークンによるタグpushは別のActions実行を起動しないため、タグ作成と配布処理を同じワークフロー内で完結させています（[GitHub公式仕様](https://docs.github.com/en/actions/concepts/security/github_token)）。GitHub Actionsの実行権限とRelease公開は、利用しているアカウントで行ってください。配布アプリに認証トークンを埋め込む必要はありません。リポジトリを非公開化すると現在の更新確認は利用できなくなります。

## 署名・公証と一般配布

現在の`dist:mac`とCIはDeveloper ID証明書を使わない**テスト配布用のアドホック署名**です。Appleの公証は行いません。ダウンロード先のMacではGatekeeperにより確認やブロックが発生するため、広く配布する正式版の準備が完了したという意味ではありません。

一般配布に進むときはDeveloper ID Application証明書と公証設定を用意し、`-c.mac.identity=-`を外して署名・公証を必須にするCIへ切り替えます。秘密情報はCI Secretsで管理し、リポジトリやアプリへ含めません。

- [electron-builder: macOSの署名](https://www.electron.build/v26/docs/features/code-signing/code-signing-mac/)
- [Electron: コード署名](https://www.electronjs.org/docs/latest/tutorial/code-signing)
- [electron-builder: 自動更新](https://www.electron.build/v26/docs/auto-update/)

正式な証明書を使う際は、テスト用の`disable-library-validation`権限の必要性も見直します。Intelと各macOSバージョンでの実機確認、インターネット経由で取得したDMGの初回起動、既存版からの入れ替えは別途必要です。

## Mac版のアプリ内更新（今後の実装メモ）

- 既存の「アプリの更新」画面で、「更新を確認」→「ダウンロード」→「再起動して更新」と進められるようにする。ダウンロードと適用は利用者がボタンで開始し、再生・取り込み・バックアップ・復元が終わってから適用する。
- `electron-updater` を使い、GitHub Releasesに署名・公証済みの更新用ZIPと更新情報（`latest-mac.yml`）を配信する。最初の更新対応版はDMGから手動でインストールし、その次の版からアプリ内で更新する。
- Apple SiliconとIntelの両方で、更新前後の起動と、音源・ライブラリ・設定・登録端末が引き継がれることを確認する。
