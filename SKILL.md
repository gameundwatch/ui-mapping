---
name: ui-mapping
description: >-
  Map a UI (web app, site, component library) into one self-contained Canvas HTML that shows every page,
  component and element with its real look, how they nest, which ones are shared or inherited, and how
  operations move between screens and states. Structure is read from the source code (any framework),
  the look is captured from the running UI. Use for "UIマップを作って", "画面とコンポーネントの関係を図にして",
  "画面遷移図", "テストのチェックリストや説明書の土台", "ui-mapping", or when someone needs a reviewable map
  of what a frontend actually contains. Not for designing new UI or for non-visual architecture diagrams.
metadata:
  version: "1.3.0"
---

# ui-mapping

コードから UI の構造を読み、動いている画面から実際の見た目を取り、両方を 1 枚の Canvas HTML にまとめる。
仕様の正本は [REQUIREMENTS.md](REQUIREMENTS.md)（要件 ID は P/D/R/C-n）、データの形は
[schema/ui-map.schema.json](schema/ui-map.schema.json) と [schema/ui-map.capture.schema.json](schema/ui-map.capture.schema.json)。
この文書は「何をどの順で、どの判断規則で行うか」だけを書く。

## 全体の流れ

```mermaid
flowchart LR
  code[ソースコード] -->|1. Claude が読む| yaml[ui-map.yaml<br/>構造・selector・状態]
  app[動いている UI<br/>dev サーバー推奨] -->|2. capture.mjs| cap[ui-map.capture.cache.json<br/>実寸・色・文字・アイコン]
  yaml --> cap
  yaml -->|3. validate.py| ok{OK?}
  cap --> b[4. build.py]
  ok --> b --> html[ui-map.html<br/>構造マップ]
  html -->|5. 確認| done[公開・共有]
```

| 段階 | 担い手 | 成果物 |
| --- | --- | --- |
| 1 構造の抽出 | Claude（この文書の規則） | `<name>.ui-map.yaml` |
| 2 見た目の取得 | `node scripts/capture.mjs` | `<name>.ui-map.capture.cache.json`（生成物で再ビルド用のキャッシュ。手で直さない: P-7） |
| 3 検証 | `python3 scripts/validate.py` | エラー一覧 |
| 4 ビルド | `python3 scripts/build.py` | `<name>.ui-map.html`（自己完結の 1 ファイル: P-5） |
| 5 確認 | Claude | スクリーンショット 1 枚と、取得失敗の内訳 |

## 置き場所

利用者が置き場所を指定しないとき、`<name>.ui-map.yaml` はセッションの一時領域（scratchpad）に書く（P-10）。`capture.mjs` と `build.py` は YAML の隣に出力するので、3 つとも同じ場所にそろう。HTML は絶対パスで渡し、一時領域は消えうることを一言添える。

取得結果を git 管理に置くかは利用者が決める。`.gitignore` は書き換えない。capture の出力に `git (P-7):` の行が出たら、その案内を利用者に 1 行で伝える（P-7）。

## 準備

- Python 3 と PyYAML。`jsonschema` があればスキーマ検証も行う（なければ組み込みの簡易検査）
- Node と、このディレクトリで `npm install`（playwright-core・js-yaml・opentype.js）
- ローカルの Google Chrome（capture は `channel: "chrome"` で起動する。ブラウザのダウンロードはしない）
- 対象 UI を動かせること。**開発サーバーを推奨**: ソース位置が取れて照合（D-19）が効く。Svelte 5 はそのまま、Vue / Nuxt は devtools（`vite-plugin-vue-tracer`）を有効にした開発サーバーで取れる

## 1. 構造を YAML に書く

対象のソースを読み、コードの構造をそのまま `children` の入れ子に写す（D-14）。並べ替え・まとめ直し・
推測による補完はしない。

### 1-1. 何をノードにするか

マークアップの要素ごとに、上から順に判定する（D-15, D-16）。

```
コード上の要素 E
 ├ コンポーネント呼び出し（<SignalCard />, <Header/> …）      → kind: component
 ├ 最小要素                                                    → kind: element（必ずノード）
 │   button a input select textarea label output canvas img svg i h1-h6 code pre
 │   ＋ id か class を持ち、子要素を持たない要素（span.sub など）
 │   最小要素も子ノードを持てる（button の中の <i> アイコンなど）
 └ 入れ物
     A. 意味を持つタグ header nav main section article aside footer form fieldset dialog ul ol li table → ノード
     B. role 属性を持つ                                                                              → ノード
     C. id か class を持ち、子ノードを 2 つ以上まとめる                                                  → ノード
     どれにも当たらない（style だけの div、子 1 つの包み）→ ノードにせず、子を 1 つ上の親へつなぐ
```

- `<option>` のようなネイティブ部品の中身はノードにしない（select が最小要素）
- コンポーネントのルート要素は、コンポーネントノード自身で表す。ルート要素を別ノードにしない
- 共通コンポーネント（複数の親から使われる）は最上位に 1 度だけ定義し、使う場所では `{ref: <id>}` で参照する（D-3）
- 継承・派生（ボタンの基底と OK/キャンセル など）は `edges` に `type: extends` で書く

### 1-2. 各ノードに書くこと

| 欄 | 書き方 |
| --- | --- |
| `name` | コンポーネントはコード上の名前（`SignalCard`）。要素は `タグ#id` か `タグ.class`。同じ親の下で区別がつかないときは `button[title=Save]` のように属性を足す（D-12）。マップには `<name>` で出る |
| `selector` | **最初の親の領域の中で**評価される CSS セレクタ（D-7）。ページ直下は document。ルートを複数持つ断片（見出し + canvas など）は配列で書く。`:has()` や `:nth-of-type()` で兄弟を区別してよい |
| `source` | `path:line`。**行番号は必ず番号付きで読んで確かめる**（目算でずれた実例あり）。`{#if}` の行ではなく要素自身の行を書く |
| `when` / `each` | `{#if}`・`v-if`・`&&` の条件、`{#each}`・`map` の繰り返し対象を、コードの式のまま写す（D-17） |
| `dom: false` | 自身の DOM を持たないもの（Provider、ロジックだけのコンポーネント）（D-18） |
| `states` | 操作しないと現れない見た目（ダイアログ表示、トグル、入力中の補完など）。状態はその見た目を持つ部品に書き、`set` にコード上の State 変数への代入（例: `{ac.open: true}`）、`actions`（click / hover / focus / fill / select / press / wait）に読み込み直後からの再現手順を書く（D-9, D-20） |
| `label` / `description` / `test_points` | 人向けの説明。説明書・チェックリストへの転用欄（D-5）。分からなければ空にする |

### 1-3. State 変数（D-20）

表示を切り替える変数を、最上位の `state_vars` に書く。**漏れなく拾うため、次の 4 つを全部探す**（grep で一覧にしてから判断する）:

1. 出し分け: `{#if}` / `{:else if}` / `v-if` / `&&` / 三項演算子で要素を出すか決めている条件
2. 見た目の切り替え: `class:x={…}`、`:class`、`className={cond ? …}`、`style={…(cond)}`
3. 中身の差し替え: マークアップ内の三項演算子（`{isPlaying ? 'fa-stop' : 'fa-play'}`、ラベルの切り替え）
4. 状態の定義: ストアやクラスのフィールド（`$state`、`useState`、`ref`）と、コンポーネント内のローカル状態

値を入れるだけのもの（位置・ズーム・入力値・描画用の数値）は、構成が変わらないので対象外にする。
操作で再現できないもの（音声エンジンの状態など）も `state_vars` には書き、`description` に未取得の理由を書く。

```yaml
state_vars:
  - {name: app.showSnippets, initial: false, source: "frontend/src/lib/state.svelte.ts:30"}
  - {name: ac.open,          initial: false, source: "frontend/src/lib/render/autocomplete.svelte.ts:8"}
```

- `name` はコードに書かれた名前のまま（`app.chain.length` のように、条件で使われている式の形でよい）
- 状態は、**その状態で初めて現れる部品、または見た目が変わる最も内側の部品自身**に書く（再生ボタン、ChainRow、Legend、SnippetModal、タブで切り替わる各パネル）。祖先のカードには自動で伝わる
  - 親に書いてはいけない理由: 子孫が取得時に引き継ぐのは、`when` / `each` を持つ祖先の**最初の状態の操作だけ**（P-9）。タブの状態を親にまとめて書くと、2 番目以降のタブでしか現れない子孫は一度も画面に出ず、取得できない
  - 初期には隠れている部品（タブの中身、モーダル、トースト、トグルで出る欄）には、`when` に表示条件を書き、その部品自身に出す操作を `states` で書く
- 1 つの操作で複数の変数が変わるなら、`set` に全部書く
- レスポンシブ（D-22）: スマホ幅でだけ現れる部分は状態として扱う。`state_vars` に `{name: viewport.width, initial: 1280}` を置き、その幅で現れる部品自身に `{id: phone, set: {viewport.width: 390}, actions: [{viewport: {w: 390, h: 844}}]}` のように書く。スマホ幅のメニュー展開などは、viewport の操作に続けてクリックを書く（例: `+ Stage` は `app.chain.length` と `app.editTarget.kind` を変える）
- フレームワークのない HTML では、見た目を切り替える DOM の状態（`dialog.delete.open`、`aside.sidebar.classList.collapsed`）を変数とする

ページは `kind: page` と `url`（`base_url` からの相対で可）を持つ。ページ間の移動は `edges` に `type: navigate`、
操作で別の部品の状態が変わるものは `type: triggers` と `to_state` を書く（D-10）。

### 1-4. 迷ったときの原則

- コードに書いてあるとおりに写す。見た目から構造を推測しない（D-14）
- 条件付きで今は出ていない要素も、コードにあれば書く（マップ上は理由付きで「未取得」になる: R-9）
- フレームワーク固有の書き方は、上の判定に当てはめて読み替える。専用のパーサーは作らない（P-2）

## 2. 見た目を取得する

```sh
node scripts/capture.mjs <map>.ui-map.yaml [--base-url http://localhost:5173/] [-o out.capture.cache.json]
```

capture が自動で行うこと（設定は不要）:

- 祖先をたどって selector を順に絞り込み、ノードの領域を特定する。`each` の要素は全インスタンスを取る
- 祖先の状態の操作を引き継ぐ（P-9）。操作のあとはブラウザ状態（localStorage など）を作り直し、次の取得に持ち越さない
- **ページは書き換えない**。実際の大きさで測り、スクロールで隠れた中身はスクロール領域（viewport）として記録する（R-16）
- 背景画像は検出して近似の単色（平均色）で、壁紙のように画面全体を背後から覆う固定要素はページの背景として記録する（R-21。白文字が白地に消えない）
- アイコンは、アイコンフォントは文字の輪郭から、CSS マスク方式（@nuxt/icon、iconify）はマスクの SVG から、ベクタにする（R-15, R-22）
- 実際の重なり順で並べ、手前の要素に覆われた奥の要素は記録しない（R-20。モーダル表示時に背後が透けない）
- 色・枠線・角丸・文字・行ごとの文字位置を取る（woff2 しかないアイコンフォントは輪郭を取り出せない）
- 開発ビルドがソース位置を出していれば、`source` と照合して不一致を一覧にする（D-19）

出力の最後を必ず読む:

```
captured: … (128 ok, 34 failed)
source check (D-19): 83/83 match        ← 不一致があれば YAML の source を実ファイルで確かめて直す
icons (R-15): 13/13 glyphs vectorized
git (P-7): … is a cache and is not ignored; …   ← git の作業ツリーの中で ignore されていないときだけ出る
```

`failed` は 1 件ずつ理由を分類する。`node not visible` で `when` が付いているもの、`ancestor not visible`、
`no DOM of its own` は想定内。それ以外（selector の誤り、状態の持ち越し、操作の失敗）は YAML か actions を直して取り直す。

## 3. 検証とビルド

```sh
python3 scripts/validate.py <map>.ui-map.yaml
python3 scripts/build.py <map>.ui-map.yaml        # 隣の <map>.ui-map.capture.cache.json を自動で結合する
```

validate は、スキーマ違反と、参照切れ（存在しない id / state / page）を報告する。エラーが 0 になるまで YAML を直す。
build は取得結果の id と状態が YAML と食い違えば止まる。そのときは取得し直す。

## 4. 出来上がるもの

1 枚の HTML に 1 つの構造ビュー。左半分＝ドメイン方向（ページ → 入れ子 → コンポーネント → 細分化された要素、左→右）、
右半分＝コンポーネント方向（右端が最も基本的な共通元・継承元、左へ行くほど派生・合成、右→左）（R-11, R-13）。
ページ遷移は上下の矢印（R-12）、操作による変化は triggers の矢印とカードの状態タブ（R-19）で表す。

カードの描き方:

- 縮尺は全カード共通（既定 0.5、`scale` で変更: D-13）。カードの大きさは実寸に比例する（R-8）
- カード自身と直下の子の中は実物の文字・アイコン・色で描く。孫以下はスケルトン（R-3）。ページカードは外形と子の枠だけ（R-1）
- 子の領域は常時は描かない。フォーカスしたカードの中でホバーしたときだけ実線の枠と `<name>` が出る（R-10）
- カードのクリックでフォーカスし、隣接カード以外は半透明になる。カードは動かない（C-8）
- カードのバッジは State 変数の代入のプリセット。先頭は「初期状態」、子孫の状態は祖先のカードにも付く。カードをクリックすると詳細パネルが開き、「State」欄で変数を個別に切り替えられる（R-19）。未フォーカス時はパネルを出さない（C-9）
- 子が親の中に複数あるときは、包含の矢印の中ほどに件数だけのチップ（例: 3）が出る（R-17）
- 画面に表示されなかった要素は既定で隠れる。ヘッダーの「すべての要素を表示」で出す（R-18）
- スクロールで隠れた中身: 親のカードでは枠の外へ薄く描いて境界線を引く。スクロール領域そのもののカードでは全体を描き、表示域の位置に線を引く（R-16）

## 5. 確認して渡す

**利用者に渡すのは HTML（P-5）。** YAML と取得結果は中間データなので、見せたり読ませたりしない。YAML（＋取得結果）からの HTML 化は `scripts/build.py` が機械的に行うので、YAML を直したら必ずビルドし直して HTML で確認してもらう。

1. 生成した HTML を Chrome で開き、コンソールエラーが 0 であることと、スクリーンショット 1 枚で全体の形を確かめる
2. 取得失敗の内訳（想定内 / 要修正）と、source 照合の結果を報告する
3. 共有が必要なら Artifact として公開する（非公開で作られる）。公開・コミットは依頼があるときだけ

## 既知の限界

- 見た目の取得は Web のみ（P-6）。ネイティブ・CLI・ゲーム UI は構造だけ書ける
- ソース位置の照合は Svelte 5 と Vue（Nuxt devtools の tracer）で確認済み。React は未確認
- インライン SVG のアイコンは、まだ枠として描く（ベクタ化はアイコンフォントと CSS マスク方式）
- 状態の再現は `actions` で書ける操作に限る。ログインが必要な画面などは、取得前の準備を別途用意する
