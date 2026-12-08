# data/ ディレクトリ

## ファイル一覧

| ファイル/ディレクトリ | 内容 |
|---|---|
| `teams.csv` | チーム情報原本（UTF-8 BOMなし）。Hivee・スプレッドシート読み込み失敗時のフォールバック |
| `cast.json` | 実況・解説担当者候補リスト（`cast` / `operator` / `observer` 各配列。省略キーは空配列） |
| `cast_icon/` | キャストアイコン画像（`{キャスト名}.{拡張子}`）。`/bundles/ika-terrace-node/cast-icons/{キャスト名}` で配信（拡張子を除いた basename 一致で検索） |
| `hivee.json` | Hivee の対象イベントURL設定 |
| `sheets.json` | Googleスプレッドシート（申請フォーム/選手情報登録フォーム）の参照URL設定 |
| `credentials/` | GCPサービスアカウントの鍵JSON（配下の最初の `.json` を自動検出）と Hivee の API キー（`hivee_apikey.txt`）の配置先。中身は読み取り禁止 |
| `weapon_aliases.csv` | 武器名（`ja`）↔ 画像ファイル名（`id`）の対応表 |
| `weapon_flat_10_0_0/` | 武器アイコン画像（`{id}.png`）。`/bundles/ika-terrace-node/weapon-images/{id}.png` で配信 |

## teams.csv 仕様（フォールバック用）

| 列名 | 内容 |
|---|---|
| `チーム名` | チーム名原本。編集禁止。Dashboard 表示で使用 |
| `チーム名(表示用)` | Graphic 表示用チーム名。`<br>` 等の HTML タグを含められる。空の場合は `チーム名` にフォールバック |
| `プレイヤー1`〜`プレイヤー4` | プレイヤー名。列名に数字（半角 `1`〜`4` / 全角 `１`〜`４` / 丸数字 `①`〜`④`）を含めば認識される |
| `意気込み`（または `コメント`） | チームの意気込み。列名に `意気込み` または `コメント` を含めば認識される。無ければ空文字 |

チーム ID は読み込み順の連番文字列（`"1"`, `"2"`, ...）で自動付与される。チーム名の重複チェックは行わない。
CSV由来のチームは `xId` / `weapons` が空になる（スプレッドシートにしか無い情報のため）。

## Hivee 連携仕様

チーム情報を Hivee API v1（`https://hivee.jp/api/v1`、読み取り専用）から構築する（スプレッドシート・CSVより優先）。仕様の原典は `https://hivee.jp/api/v1/docs.md`。

1. `data/hivee.json` の `eventUrl` をイベントIDに解決する（UUID ならそのまま、URL なら `GET /resolve`）
2. `GET /events/{id}/entrants` で出場者を全件取得する（ページネーション無し）。チーム自身と、そのメンバー個人の両方が同じ配列に入っている
3. `is_team === true` のエントリーをチームとし、`member_ids` で同じ応答からメンバーを引く

| Team の項目 | Hivee の値 |
|---|---|
| `id` | API が返した順の連番（`"1"`, `"2"`, ...） |
| `name` | チームの `display_name` |
| `viewname` | チームの `stream_name`（配信管理で設定した配信用の表示名）。未設定なら `display_name` |
| `comment` | 空文字（API v1 は参加登録の記入欄の回答を返さない。Dashboard で転記する） |
| `players[].name` | メンバーの `stream_name`。未設定なら `display_name` |
| `players[].xId` | 空文字（API v1 は X ID を返さない） |
| `players[].weapons` | メンバーの `characters` のうち `content === "splatoon"` の `code` を `weapon_aliases.csv` の `id` に変換したもの |

- メンバーは `member_ids` の先頭 4 人。5 人目以降はログ警告のうえ捨て、4 人未満は空のプレイヤーで埋める
- 失格のチームも含め、プログラムでの絞り込みはしない
- ブキコード（例 `shooter_normal_00`）は `weapon_aliases.csv` の `id`（例 `Path_Wst_Shooter_Normal_00`）から `Path_Wst_` を除いて小文字化した値と一致する。一致しないコードはログ警告のうえ無視する
- 失敗（設定・キー未配置、401/404/429、通信エラー、応答形式不正）やチーム 0 件の場合は `null` を返す。起動時は次の取得元へフォールバックし、再読込ボタンでは `teamsPool` を変更しない

### `data/hivee.json` の形式

```json
{
  "eventUrl": "https://hivee.jp/events/XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX"
}
```

`eventUrl` にはイベントのURL・短縮URL・`?p=` 付きURL・イベントID（UUID）のいずれを書いてもよい。

### API キー

- コミュニティの運営が Hivee の「コミュニティ設定 → API キー」で発行し（`hv_` で始まる 43 文字）、`data/credentials/hivee_apikey.txt` に保存する。前後の空白・改行は読み込み時に除去される
- キーありでは下書き・非公開イベントと全出場者、`stream_name` を取得できる
- 中身は読み取り禁止。コードからはログ・例外メッセージに含めない

### 主催者側の Hivee 設定（よくある詰まりポイント）

- ブキは、参加枠の記入欄に「使用キャラ」を追加し、「参加者一覧に公開」を有効にしていないと API に出てこない（`weapons` が空になる）
- 意気込みを参加登録の記入欄で集めても API には出てこないため、Dashboard のプレビュー編集で転記する

## Googleスプレッドシート連携仕様

チーム情報は以下2つのスプレッドシートを読み合わせて構築する（Hivee より後、CSVより優先）。

- **申請フォームの回答**（大会ごとにURLが変わる）: 列 `チーム名`, `プレイヤーNの名前`, `プレイヤーNのX(Twitter)ID`（N=1〜4）, 意気込み（列名に `意気込み` または `コメント` を含む列。無い場合はログ警告のうえ空文字）
- **選手情報登録フォームの回答**（固定）: 列 `プレイヤー名`, `X(Twitter) ID`, `持ちブキを選択してください（最大3つまで）`

突合ロジック: 申請フォームの「プレイヤーNの名前」+「プレイヤーNのX ID」をキーに、選手情報登録フォームの行を検索し、一致した行の「持ちブキ」を取得する。

- 名前は前後空白をtrimして比較
- X IDは先頭 `@` の有無・大文字小文字を無視して正規化してから比較
- 持ちブキはカンマ等（`,` `、` `，`）区切りで1セルに複数格納されている前提でパースし、`weapon_aliases.csv` の `ja`列と照合して `id`（画像ファイル名）に変換する。マッチしない武器名はログ警告のうえ無視する

### `data/sheets.json` の形式

```json
{
  "applicationForm": {
    "url": "https://docs.google.com/spreadsheets/d/XXXXXXXX/edit",
    "sheetTitle": "フォームの回答 1"
  },
  "playerRegistrationForm": {
    "url": "https://docs.google.com/spreadsheets/d/XXXXXXXX/edit",
    "sheetTitle": "フォームの回答 1"
  }
}
```

`url` はスプレッドシートのURLをそのまま貼り付ければよい（IDを正規表現で自動抽出する）。`sheetTitle` はワークシート（タブ）名。省略時・不一致時は先頭シートにフォールバックする。

### サービスアカウントの準備（よくある詰まりポイント）

1. GCPでサービスアカウントを作成し、鍵（JSON）をダウンロードして `data/credentials/` 配下に配置する
2. 鍵JSON内の `client_email` を、対象スプレッドシート（申請フォーム・選手情報登録フォーム両方）に**閲覧者として共有**する（共有を忘れると読み込みに失敗し、CSVへフォールバックする）
3. Google Sheets API がGCPプロジェクトで有効化されていることを確認する

読み込みに失敗した場合（鍵未配置・共有忘れ・API未有効化等）は `teams.csv` に自動フォールバックする。Dashboardの「設定｜チーム情報再読込」パネルから手動再読込もできる。
