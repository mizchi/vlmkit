# vlmkit

ページの崩れを探し、変更前後の見た目を比較できます。以下の3つは API キーなしで動きます。

## セットアップ

Node.js 24 以降を使います。プロジェクトごとに一度だけ実行してください。

```bash
npm install -D @mizchi/vlmkit
npx playwright install chromium
```

## ページが崩れていないか調べる

```bash
npx vlmkit check integrity http://localhost:3000/
```

URL の代わりにローカルの HTML ファイルも渡せます。既定の3つの画面幅で問題を検出しなければ
`CLEAN` と表示します。`DEFECTS` の場合はルール名、要素、画面幅を確認し、修正して再実行します。
たとえば `[page-overflow-x] main @375` は幅 375px で main が横にはみ出したことを示します。
既定では実行記録を `.vlmkit/run-ledger.jsonl` に追記します。

## 前回の見た目と比べる

```bash
npx vlmkit snapshot http://localhost:3000/
```

初回は PC とモバイルの基準画像を既定で `test-results/snapshots/` に保存します。
ページを編集したら同じコマンドを実行し、差分の割合とヒートマップを確認します。
差分があっても既定の終了コードは 0 です。実行記録も上記のファイルに追記します。

## 手元の PNG を2枚比べる

```bash
npx vlmkit diff png before.png after.png
```

変更されたピクセル数と割合を表示し、既定で `test-results/png-diff/` にヒートマップを保存します。
この比較にはブラウザは不要です。

## Advanced

`npx vlmkit help` で組み込みコマンドの一覧が出ます。
`npx vlmkit check integrity -h` で短い使い方を、`--help` で全オプションを確認できます。

- [目的別にコマンドを選ぶ](../features.md)
- [CI で差分を失敗にする条件を設定する](../configuration.md#snapshot-and-ci-configuration)
- [JSON 出力、HTTP API、TypeScript クライアントを使う](../cli-reference.md)
- [エージェント向けスキルを導入する](../configuration.md#agent-skills)
- [日本語の解説を読む](../introduce.ja.md)

### AI を利用する機能の環境変数

| 変数 | 用途 | デフォルト |
|------|------|----------|
| `VLMKIT_LLM_PROVIDER` | LLM プロバイダ — `gemini` \| `anthropic` \| `openrouter` | gemini |
| `VLMKIT_LLM_MODEL` | LLM モデル | プロバイダのデフォルト (`openrouter` は qwen/qwen3-vl-8b-instruct) |
| `VLMKIT_VLM_MODEL` | VLM モデル (OpenRouter の id、直接呼ぶなら `gemini:` / `claude:`) | bytedance/ui-tars-1.5-7b |
| `OPENROUTER_API_KEY` | OpenRouter API キー | — |
| `GEMINI_API_KEY` | Google AI API キー | — |
| `ANTHROPIC_API_KEY` | Anthropic API キー | — |

`openai` という LLM プロバイダは存在しません。OpenAI のモデルは OpenRouter 経由で、id の
`openai/` はその接頭辞です（`OPENAI_API_KEY` を読むのは画像生成クライアントの `gpt-image-2` 直結経路だけで、
画像生成の既定は OpenRouter の `openai/gpt-image-2.5-flare`、`VLMKIT_IMAGE_MODEL` で変更できます）。`VLMKIT_LLM_PROVIDER=openai` は
`INVALID_PROVIDER` になります（エラーメッセージが下の経路を案内します）。

```sh
export VLMKIT_LLM_PROVIDER=openrouter
export VLMKIT_LLM_MODEL=openai/gpt-5.6-luna
export VLMKIT_VLM_MODEL=openai/gpt-5.6-luna
```

## ライセンス

MIT
