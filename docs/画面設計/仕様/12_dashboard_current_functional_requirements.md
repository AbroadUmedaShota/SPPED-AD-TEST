# ダッシュボード機能ベースライン（現行実装）

## 対象範囲
- 本資料は、2026-06-19 時点の `02_dashboard` 配下に実装済みの挙動を整理したものです。
- 対象は `index.html`、`surveyCreation.html`、`speed-review.html` と、静的データセットを利用する関連ダッシュボード機能です。
- ログイン画面、管理画面、その他の入口は、ダッシュボード共通シェルを再利用する場合を除き対象外です。

## データソースとパス解決
- `02_dashboard/src/utils.js` の `resolveDashboardDataPath` / `resolveDemoDataPath` は、相対リクエストを `./data/...` および `./data/demo/demo_...` へ変換します（必要に応じて `../` を積み上げ）。返却値は常に `.` 始まりで、配信元 HTML の階層に依存せず解決可能です。
- 主要データセットは `data/core/surveys.json`（一覧、詳細モーダル、作成画面の初期化の単一ソース）、`data/core/invoices.json`（請求）、`data/core/groups.json`（サイドバー文脈）です。デモデータは `data/demo/demo_*` に配置し、ページによって `data/responses/*` / `data/surveys/enquete/*` フォールバックを併用します。
- 回答・名刺データは `data/demo/demo_answers`、`data/demo/demo_business-cards`、`data/responses` に配置されています。CSV パスは `speedReviewService` でも対応します。
- 書き込み系はメモリ配列または `localStorage` のみを更新し、サーバー永続化は未接続です。

## シェル遷移と共通UI
- `02_dashboard/src/main.js` は `document.body.dataset.pageId` でページ判定し、ページ別初期化、index 復帰時の一覧再読込、`localStorage` のチュートリアル再開バナー表示を行います。
- `02_dashboard/common/` の共通断片は `loadCommonHtml` で取得され、相対アセットパスも同時に補正されます。
- サイドバー、テーマ切替、パンくず、QR モーダル等のグローバルウィジェットは中央初期化されます。`showToast` とクリップボード補助は `utils.js` に共通化されています。
- `sidebarHandler.js` はグループ取得、選択グループ永続化（`dashboard.selectedGroupId`）、モバイルドロワー制御、メニュー遷移（アカウントモーダル、ログアウトプレースホルダー含む）を担当します。

## アンケート一覧（`index.html`, `tableManager.js`）
- `data/core/surveys.json` から取得（`bizcardSettings` の `dataConversionPlan` / `bizcardRequest` などをトップレベル補完）し、`USER_STATUSES.DELETED` 相当を除外してキャッシュします。
- キーワード検索、ステータス絞り込み（`statusService.js` 由来）、日付レンジ（flatpickr）、表示件数、サイドバー連動グループ絞り込みに対応し、言語切替時は再評価されます。
- テーブルヘッダーは昇降順ソートとアイコンフィードバックに対応し、ページネーションは省略記号付きで境界を保持します。
- 行アクションは複製（ユーザーID＋年度採番）、SPEEDレビュー遷移、条件付きダウンロード、編集画面起動、URLコピー、詳細モーダル起動を提供します。
- `surveyDetailsModal.js` はライフサイクルメタデータ、Bizcard/サンクス/SPEEDレビュー導線、`deriveSurveyLifecycleMeta` に基づくダウンロード可否を表示します。
- `downloadOptionsModal.js` は出力種別（回答・名刺）選択と、必要時のカスタム期間設定に対応します。「画像データ」は同じモーダルの中で画面を切り替え、条件を選ぶ → ZIP を作成 → ダウンロード までを行います。ZIP の依頼の状態（依頼なし／作成中／完了／削除後、ファイルごとの未取得／取得済み／取得に失敗）は `src/services/imageZipService.js` が持ち、モーダルを閉じても作成は続きます。画面の描画は `src/ui/imageZipView.js` が担当します。詳細は `00_screen_requirements.md` §5.5.4 を参照してください。
- 取得に失敗・削除後・本数が多い場合（12 本）は、左下のテスト用パネルの「画像データZIPの再現」、または URL の `?imageZipScenario=failed|failedMulti|expired|many` で再現できます。
- `isSample: true` かつ `sampleVisibility: "all_accounts"` の共通サンプルは、サイドバーの表示単位（個人、営業、マーケティング、BPO）を問わず 1 件だけ表示します。
- 共通サンプル `sv_0003_26010` は `SPEED ADアンケートサンプル` として表示し、会期終了・データ化完了済み・回答 10 件・名刺 10 件の標準機能確認用データとして扱います。会期はサービスリリース日に合わせ、2026-06-01〜2026-06-15 とします。
- 共通サンプルは `readOnly: true` のため、一覧では編集ボタンを無効状態にし、詳細・作成画面では編集、削除、保存を無効化します。詳細、QR、SPEEDレビュー、ダウンロード確認、複製は利用できます。複製後はサンプル属性を外し、通常アンケートとして扱います。
- 1023px 以下では、表を 1 件 1 行（アンケート名とステータス）の一覧に切り替え、一覧の上に表示件数・「絞り込み」・「並べ替え」を置きます。開閉は `src/ui/surveyListResponsive.js`、幅ごとの見た目は `service-top-style.css` 末尾の `body[data-page-id="survey-list"]` で始まる指定が担当します。「並べ替え」は `tableManager.js` の `sortSurveysByKey` 経由で、列見出しと同じ `sortByHeader` を呼びます。
- 1023px 以下では、アンケート詳細・アンケート新規作成・アカウント情報・グループ新規作成のモーダルが画面全体を覆い、QR コードと複製はアンケート詳細の中で切り替えて表示します。アンケート詳細の「編集」はサンプル以外で常に表示し、「QRコード」ボタンを追加で表示します。
- タッチ操作の端末（`(hover: none) and (pointer: coarse)`）では、「アンケートを削除」、データダウンロード、モーダル下部の「閉じる」を表示しません。
- QR コードモーダルの URL 欄は、アンケート一覧から開いたときに限り、押すと URL をコピーします。幅ごとの表示の一覧は `00_screen_requirements.md` §4.3 を参照してください。

## アンケート作成（`surveyCreation.html`, `surveyCreation.js`, `surveyCreation-v2.js`）
- `surveyCreation.js` は v2 実装への 1 行エントリで、実装本体は `surveyCreation-v2.js` です。
- URL に `surveyId` が無い新規作成時は、`data/surveys/templates/default-new-survey.json` を読み込み、アンケート名、表示タイトル、説明文、会期（明日から 3 日間）、サンプル設問 4 問を初期値として入れます。これらは通常入力と同じく編集・削除できます。
- URL パラメータの `surveyName` / `displayTitle` / `periodStart` / `periodEnd` はテンプレートより優先されます。`surveyId` 指定の既存アンケート編集ではテンプレートを適用しません。
- 作成UIは日本語表示を基本としつつ、日本語・英語・中国語（繁体/簡体）・ベトナム語を扱う多言語作成に対応します。最大3言語を有効化可能です。
- 設問はフラットなカードとして追加・複製・並べ替え（Sortable）・削除でき、各設問タイプは型変更をサポートします。
- 対応設問は自由記述、単一選択、複数選択、ドロップダウン、数値、マトリクス（単一/複数）、日時、手書き、説明です。メタデータ編集で選択肢、行列、数値範囲、日時制約、手書きサイズ、表示制御を扱います。
- アウトラインサイドバーはジャンプリンク、QRモーダル、プレビュー、保存導線を提供します。
- Bizcard、サンクスメール、サンクス画面設定へのリンクは `surveyId` を引き継ぎ、保存は現状トースト表示のみです。
- 読取専用サンプルを作成画面で開いた場合は、保存・設問追加・削除・設問複製・型変更・入力変更を無効化し、プレビューと QR は確認用に利用できます。通常アンケートとして使う場合は、ダッシュボード詳細から複製します。

## 分析・レビュー機能
### SPEEDレビュー（`speed-review.html`, `speed-review.js`）
- `speedReviewService` は CSV を解析し、回答行と名刺データを結合し、アンケート定義で補完します。
- UI は検索、表示設問選択、設問依存フィルター、日付フィルター、ページネーション（初期 25 件）を提供します。
- 詳細モーダルは閲覧/編集モードを持ち、単一選択・複数選択・自由記述に応じた入力UIを出し分けます。編集はメモリ上のみ反映され、セッション内に限定されます。
- 共通サンプル `sv_0003_26010` は回答 10 件・名刺 10 件を読み込み、標準的な検索、設問表示、詳細確認の動作確認に利用できます。

### グラフ分析（`graph-page.html`, `graph-page.js`）
- アンケート定義と回答を `resolveDemoDataPath` 経由で読み込みます（例: `./data/demo/demo_surveys`, `./data/demo/demo_answers`）。
- 日付範囲フィルターで集計対象を絞り込めます。
- 単一選択/複数選択をグラフ用データへ変換し、回答ゼロの既定選択肢も表示対象に含めます。
- Excel 出力は設問ごとに `Q1`, `Q2`, ...（除外系は `Ex_番号`）のシートを生成し、`html2canvas`（`scale: 2`）でグラフを埋め込みます。進捗は非ブロッキングのフローティング表示で示し、実行中は `beforeunload` ガードを有効化します。

### アンケート詳細とダウンロード
- `surveyDetailsModal.js` は `statusService` のライフサイクル情報（ダウンロード期限、データ化完了、名刺要件）を集約し、関連画面への導線を提供します。
- `statusService.js` は生ステータスを `PRE_PERIOD`, `IN_PERIOD`, `POST_PERIOD`, `DATA_PROCESSING`, `DATA_READY`, `DOWNLOAD_CLOSED` へ正規化し、バッジ表示と一覧向けソート/フィルター補助を提供します。
- 共通サンプルは `bypassDownloadDeadline: true` により、標準機能確認用としてダウンロード期限後でもダウンロード確認モーダルまで進めます。実ダウンロード生成はモック未実装です。

## 名刺データ化設定（`bizcardSettings.html`, `bizcardSettings.js`）
- `data/core/surveys.json` から対象アンケート文脈と保存設定を読み込み、初期値はデータ化ON・100枚要求です。
- プラン/オプション定義は `services/bizcardPlans.js` 由来で、UIは依存項目とメモ表示を連動更新します。
- クーポン検証はモック辞書方式で、適用結果が見積・完了予定日に反映されます。
- `calculateEstimate` は金額、オプション、最低料金、完了日（会期終了＋納期補正/クーポン短縮）を返し、サマリーカードへ反映します。
- 保存はモック `saveBizcardSettings` Promise のみで、API 呼び出しはありません。

## サンクスメッセージ
### メール（`thankYouEmailSettings.html`, `thankYouEmailSettings.js`）
- `getInitialData` は `data/core/surveys.json` からアンケート情報と既存設定を読み込み、モックテンプレートと差し込み変数を補います。
- 新規設定は自動送信ONを初期値とし、UIは有効/無効切替、プレビュー更新、`insertTextAtCursor` による変数挿入に対応します。
- 保存/送信はローディング状態を持ち、`saveThankYouEmailSettings` / `sendThankYouEmails`（モック）を呼びます。

### 画面（`thankYouScreenSettings.html`, `thankYouScreenSettings.js`）
- アンケートタイトルとサンクスメッセージを初期表示し、500文字制限と連続回答許可トグルを提供します。
- 設定は `localStorage`（`thankYouScreenSettings_{id}`）へ保存し、基準値との差分で保存可否/確認挙動を制御します。
- 破壊的操作は `showConfirmationModal` を利用し、見出し等はアクティブ言語に追随します。

## グループ管理（`group-edit.html`, `groupEdit.js`）
- `groupService.js`（静的JSON）からグループ情報を取得し、作成者請求/グループ請求の表示切替に対応します。
- 請求情報は閲覧/編集モードとインラインバリデーションを備え、フォーム全体とは別に変更追跡します。
- メンバー一覧はアバター、ロール選択、ステータスバッジ、削除、ドラッグハンドル（Sortable）を表示し、クイックソートで並び替え可能です。
- 未保存時の遷移/削除は確認モーダルで保護し、CRUDはメモリ上の `groups` キャッシュ更新に留まります。

## 請求（`invoiceList.html`, `invoice-detail.html`, `invoice-print.html`）
- 利用者向け請求の正本は `docs/画面設計/仕様/請求関連仕様マップ.md` を入口とし、画面横断要件は `04_invoice_screen.md`、帳票/PDF/印刷要件は `05_invoice_document.md` を参照します。
- 一覧は `data/core/invoices.json` を請求書単位で表示し、個人アカウント請求と各グループアカウント請求を同一時系列に並べます。カードには請求先アカウント名と請求先を表示し、空状態と取得失敗時には再読み込み導線を表示します。
- 詳細は主導線として `INV-...` を受け付け、`users/groups` から請求先を解決して A4 の Invoice Sheet を画面内に描画します。PDF ダウンロードは `html2pdf` で `#invoice-sheet-container` を対象に生成します。
- 改ページは固定件数ではなく実表示高さに基づいて動的に行います。`AGG-...` は内部互換用に残り、指定時は `invoiceService.js` が `isSubtotal` 行を挿入します。
- 印刷ページは同じ `id` 仕様を使って印刷用 HTML を生成し、描画後に `window.print()` を自動実行します。`isSubtotal` 行の扱いは詳細/PDF と印刷で差分があります。
- `02_dashboard/seikyuusyo_sample.html` は現行導線の正本ではなく、サンプル/参考実装として扱います。

## アカウント・セキュリティ
- アカウント情報モーダルは `modalHandler.js` により遅延読込し、`accountInfoModal.js` で描画、コピー操作は共通クリップボード補助を再利用します。
- パスワード変更（`password_change.js`）は3ステップ（現パス検証モック、強度評価、完了表示）で、表示切替とキャンセル確認を備えます。
- パスワードリセット（`reset-password.js`）は `zxcvbn` による強度メーター、表示切替、クライアント側バリデーション後の完了表示に対応します。

## 共通ユーティリティ・基盤
- `modalHandler.js` はモーダルHTML遅延読込、スクロールロック、クローズ挙動、機能別コールバック（アカウント/詳細/グループ/QR/レビュー詳細）を統合管理します。
- `utils.js` はスクロールロック、トースト、クリップボードコピー（フォールバック含む）、静的ファイルDL、共通HTML読込、ローディング/メッセージ表示、`debounce` を提供します。
- `sidebarHandler.js` は `tableManager.setGroupFilter` 連携、レスポンシブ制御、オーバーレイ表示中の背景スクロール抑止を担当します。
- 日付ピッカー、FAB、テーマ切替、チュートリアル補助等のUI部品は `02_dashboard/src/lib` と `02_dashboard/src/ui` に集約されています。

## モック実装・未連携項目
- アンケート複製、サンクスメール保存/送信、名刺設定保存、クーポン検証、グループCRUD、パスワード検証、SPEEDレビュー編集はクライアント側モック実装です。
- ページ再読込で `localStorage` 以外の変更は失われます。
- CSV解析は静的アセット前提で、ファイルアップロードや承認ワークフローは未実装です。
- メール送信、実ダウンロード生成、ライフサイクル更新はトースト/ログによる疑似挙動です。
