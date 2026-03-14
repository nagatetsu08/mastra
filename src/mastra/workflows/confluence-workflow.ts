import { createWorkflow, createStep } from "@mastra/core/workflows";
import { confluenceSearchPagesTool, confluenceGetPagesTool } from "../tools/confluenceTools";
import { assistantAgent } from './../agents/assistantAgent';
import { z } from "zod"

// ワークフローの流れ
// 1.ユーザーの入力を受け取り、AIエージェントを使ってCQLクエリを作成
// 2.confluenceSearchPagesToolを使って、Confluenceから該当ページ一覧を取得
// 3.2の結果から最初の1ページを取得するのに必要な情報を整理し、抽出(次に渡す)
// 4.confluenceGetPagesToolで詳細ページを取得
// 5.4の結果をこれまで入力した値を使って、AIに聞く前のpromptを作成
// 6.AIにpromptを投げて、返ってきたレスポンスをoutputSchemaに沿って整形して返却する


// ツールからステップを作成（ワークフロー上で使えるようにする）
const confluenceSearchPagesStep = createStep(confluenceSearchPagesTool)
const confluenceGetPagesStep = createStep(confluenceGetPagesTool)

// ワークフローの大枠定義
export const confluenceWorkFlow = createWorkflow({
    id: 'confluenceWorkFlow',
    description: "自然言語の質問からConfluenceで要件定義を検索し、内容を要約して回答します。",
    inputSchema: z.object({
        query: z
            .string()
            .describe("検索したい内容を自然言語で入力してください（例：AIについての情報、最新のプロジェクト情報）"),
    }),
    outputSchema: z.object({
        text: z.string().describe("要約された回答")
    }),
})

// まず最初に動くStep
// ユーザーの入力からクエリを作成するステップの構築（実行はまだ）
.then(
    createStep({
        id: "generate-cql-query",
        inputSchema: z.object({
            query: z.string()
        }),
        outputSchema: z.object({
            cql: z.string()
        }),
        // CQL構文（~は含んでいるという意味。=は完全一致。：より右は単な流説明）
        execute: async({ inputData }) => {
            const prompt = `以下の自然言語の検索要求をConfluence CQL（Confluence Query Language）に変換してください。
                CQLの基本的な構文：
                - text ~ "検索語"：全文検索
                - title ~ "タイトル"：タイトル検索
                - space = "スペースキー"：特定のスペース内検索
                - type = page:ページのみ検索
                - created >= "2024-01-01"：日付フィルタ

                検索要求：${inputData.query}

                重要：
                - 単純な単語検索の場合は、text ~ "単語"の形式を使用
                - 複数の単語を含む場合はANDで結合
                - 日本語の検索語もそのまま使用可能
                - レスポンスはCQLクエリのみを返してください

                CQLクエリ：
            `;

            try {
                // ここでassistantAgent（AI）を使って、ユーザー入力をユーザクエリに変換
                const result = await assistantAgent.generateVNext(prompt);
                // マークダウンコードブロックや余分なテキストを除去してCQLのみ抽出
                let cql = result.text.trim();
                const codeBlockMatch = cql.match(/```(?:cql)?\s*([\s\S]*?)```/);
                if (codeBlockMatch) {
                    cql = codeBlockMatch[1].trim();
                }
                // 複数行の場合は最初の行のみ使用
                cql = cql.split("\n")[0].trim();
                // 「CQLクエリ：」などのラベルプレフィックスを除去
                cql = cql.replace(/^.*[:：]\s*/, "").trim();
                // 外側の引用符を除去
                cql = cql.replace(/^["']|["']$/g, "").trim();
                // CQLが空または無効な場合はフォールバック
                if (!cql || cql.length < 3) {
                    cql = `text ~ "${inputData.query}"`;
                }
                console.log("[generate-cql-query] 生成されたCQL:", cql);
                return { cql }
            } catch (error) {
                const fallbackCql = `text ~ "${inputData.query}"`;
                return { cql: fallbackCql }
            }
        }
    }),
)

// 前のステップで作成したクエリを引数にうけてツールを実行
.then(confluenceSearchPagesStep)

//
.then(
    createStep({
        id: "select-first-page",
        inputSchema: z.object({
            pages: z.array(
                z.object({
                    id: z.string(),
                    title: z.string(),
                    url: z.string().optional(),
                })
            ),
            total: z.number(),
            error: z.string().optional(),
        }),
        outputSchema: z.object({
            pageId: z.string(),
            expand: z.string().optional()
        }),
        execute: async({ inputData }) => {
            //ページの一覧取得(前段のツールの実行結果がinputとなる)
            const { pages, error } = inputData;

            if (error) {
                throw new Error(`検索エラー：${error}`)
            }

            if(!pages || pages.length === 0) {
                throw new Error("検索結果が見つかりませんでした。")
            }

            // 最初のページを取得
            const firstPage = pages[0]
            return {
                pageId: firstPage.id,
                expand: "body.storage"
            }
        }
    })
)

// 前のステップの実行結果を引数にツールを実行
.then(confluenceGetPagesStep)

.then(
    createStep({
        id: "prepare-promt",
        inputSchema: z.object({
            page: z.object({
                id: z.string(),
                title: z.string(),
                url: z.string(),
                content: z.string().optional(),
            }),
            error: z.string().optional(),
        }),
        outputSchema: z.object({
            prompt: z.string(),
            originalQuery: z.string(),
            pageTitle: z.string(),
            pageUrl: z.string(),
        }),

        execute: async({ inputData, getInitData }) => {
            // 1つ前のステップのoutputSchemaから渡されたデータ
            const { page, error } = inputData;

            // ワークフローの最初に設定されたデータ（ユーザ入力値）
            const initData = getInitData();

            if (error || !page || !page.content) {
                return {
                    prompt: "ページの内容が取得できませんでした",
                    originalQuery: initData.query || "",
                    pageTitle: page?.title || "",
                    pageUrl: page?.url || ""
                }
            }
            // エージェントへの指示を作成
            const prompt = `以下のConfluenceページの内容に基づいて、ユーザーの質問に答えてください
                ユーザーの質問： ${initData.query}

                ページタイトル： ${page.title}
                ページ内容：
                ${page.content}

                回答は簡潔でわかりやすく、必要に応じて箇条書きを使用してください。
            `
            return {
                prompt,
                originalQuery: initData.query || "",
                pageTitle: page.title,
                pageUrl: page.url,
            }
        }
    })
)

.then(
    createStep({
        id: "assistant-response",
        inputSchema: z.object({
            prompt: z.string(),
            originalQuery: z.string(),
            pageTitle: z.string(),
            pageUrl: z.string(),
        }),
        // ワークフロー大枠のOutputSchemaに合わせる
        outputSchema: z.object({
            text: z.string(),
        }),

        execute: async ({ inputData }) => {
            try {
                const result = await assistantAgent.generateVNext(inputData.prompt)
                return { text: result.text }
            } catch (error) {
                return {
                    text: "エラーが発生しました。" + String(error)
                }
            }
        }
    })
)
// 終了の合図
.commit()