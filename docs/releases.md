# Mac版の配布と更新

現在のテスト配布用バージョンは **0.1.1**（初回テスト配布は **0.1.0**）。Windows版と、アプリ内での自動入れ替えは今回の対象外です。

## 利用者の更新操作

1. 左下の `Dance Music Library · v…` を押し、「更新を確認」を押します。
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

- `Dance-Music-Library-0.1.1-mac-arm64.dmg`
- `Dance-Music-Library-0.1.1-mac-arm64.zip`
- `mac-arm64/Dance Music Library.app`

`dist:mac`はバージョンと更新履歴を確認してからビルドし、公開はしません。`test:packaged`は作成済みアプリを使い、起動・バージョン・SQLite・音源の取り込み・画像処理・再起動後の保存状態を一時プロファイルで検証します。普段のデータには触れません。

ネイティブ依存があるため、別CPU向けに`--x64`を付けるだけのクロスビルドは配布に使わず、それぞれのCPUのMacまたはCIで作成します。

## 次のバージョンを作る

1. `npm version patch --no-git-tag-version`でバグ修正の版を上げます（例: 0.1.0 → 0.1.1）。機能追加なら`minor`を使います（例: 0.1.0 → 0.2.0）。`package.json`とロックファイルを同時に更新します。
2. `CHANGELOG.md`へ `## 0.1.1` のような見出しと、その版の変更内容を追加します。
3. `npm run release:check`、`npm run lint`、`npm test`、`npm run test:e2e`を実行します。
4. 変更をコミット・pushしたあと、同じバージョンのタグ（例: `v0.1.1`）を作ってpushします。タグとアプリのバージョンが違う場合はCIが停止します。
5. GitHub Actionsの「Build Mac release」がApple Silicon・Intel向けのDMGとZIPをそれぞれ作り、配布アプリの動作確認後、GitHub Releaseの**下書き**へ添付します。タグのない手動実行ではArtifactsへの保存だけです。
6. 作成物をダウンロードし、実機で確認してからReleaseの更新内容を整えて公開します。公開後、旧版アプリの「更新を確認」で案内されます。

一度公開したバージョンのファイルは差し替えず、修正時は新しい版を作ります。ワークフローの再実行は下書きだけを更新し、公開済みReleaseへの上書きは拒否します。GitHub Actionsの実行権限・タグpush・Release公開は、利用しているアカウントで行ってください。配布に認証トークンを埋め込む必要はありません。リポジトリを非公開化すると現在の更新確認は利用できなくなります。

## 署名・公証と一般配布

現在の`dist:mac`とCIはDeveloper ID証明書を使わない**テスト配布用のアドホック署名**です。Appleの公証は行いません。ダウンロード先のMacではGatekeeperにより確認やブロックが発生するため、広く配布する正式版の準備が完了したという意味ではありません。

一般配布に進むときはDeveloper ID Application証明書と公証設定を用意し、`-c.mac.identity=-`を外して署名・公証を必須にするCIへ切り替えます。秘密情報はCI Secretsで管理し、リポジトリやアプリへ含めません。将来アプリ内自動更新を採用する場合は、署名済み版を基準に更新経路を整えます。

- [electron-builder: macOSの署名](https://www.electron.build/v26/docs/features/code-signing/code-signing-mac/)
- [Electron: コード署名](https://www.electronjs.org/docs/latest/tutorial/code-signing)
- [electron-builder: 自動更新](https://www.electron.build/v26/docs/auto-update/)

正式な証明書を使う際は、テスト用の`disable-library-validation`権限の必要性も見直します。Intelと各macOSバージョンでの実機確認、インターネット経由で取得したDMGの初回起動、既存版からの入れ替えは別途必要です。
