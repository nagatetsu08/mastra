import { title } from 'process';
import { createWorkflow, createStep } from "@mastra/core/workflows";
import { confluenceSearchPagesTool, confluenceGetPagesTool } from "../tools/confluenceTools";
import { githubCreateIssueTool } from './../tools/githubTool';
import { assistantAgent } from '../agents/assistantAgent';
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
const githubCreateIssueStep = createStep(githubCreateIssueTool)

// ワークフローの大枠定義
export const createIssueWorkFlow = createWorkflow({
    id: 'createIssueWorkFlow',
    description: "自然言語の質問からConfluenceで要件定義を検索し、GitHub Issueとして自動作成します",
    inputSchema: z.object({
        query: z
            .string()
            .describe("タスクを生成したいページのタイトルを指定してください"),
        owner: z.string().describe("リポジトリ所有者名（ユーザ名 or organization名）"),
        repo: z.string().describe("リポジトリ名"),
    }),
    // GithubツールのoutputSchemaをそのまま指定
    outputSchema: githubCreateIssueTool.outputSchema
})

// まず最初に動くStep
// ユーザーの入力からクエリを作成するステップの構築（実行はまだ）
.then(
    createStep({
        id: "generate-cql-query",
        inputSchema: z.object({
            query: z.string(),
            owner: z.string(),
            repo: z.string(),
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
        id: "create-development-task",
        // Confluenceページ取得ツールのoutputSchemaをそのまま指定
        inputSchema: confluenceGetPagesTool.outputSchema,
        // GitHub Issue作成ツールのinputSchemaをそのまま指定
        outputSchema: githubCreateIssueTool.inputSchema,

        execute: async({ inputData, getInitData }) => {
            // 前のステップから渡ってくるConfluenceの詳細ページの情報
            const { page, error } = inputData
            // GitHubのリポジトリ情報を初期データから
            const { owner, repo, query } = getInitData()

            // いずれかの情報がとれないときはエラーメッセージを送信
            if (error || !page || !page.content) {
                return {
                    owner: owner || "",
                    repo: repo || "",
                    issues: [{
                        title: "エラー：ページの内容が取得できませんでした",
                        body: "Confluenceページの内容を取得できませんでした",
                    }],
                }
            }

            //AIエージェントからの出力フォーマットを指定
            const outputSchemaFromAI = z.object({
                issues: z.array(
                    z.object({
                        title: z.string(),
                        body: z.string()
                    })
                )
            });

            // プロンプト
            const analysisPrompt = `以下のConfluenceページの内容は要件定義書です。これを分析し、GitHub Issueを複数生成するための情報を生成してください。
                ユーザーの質問： ${query}
                ページタイトル： ${page.title}
                詳細：${page.content}

                重要：
                - 要件定義書の内容を機能やコンポーネント単位で分割
                - 各Issueのtitleは簡潔でわかりやすく
                - bodyはMarkdown形式で構造化
                - フォーマットはJSON配列形式で、必ず出力。枕詞は不要。トップの配列は必ず角括弧で囲む。
                - \`\`\`jsonのようなコードブロックは不要
                - 曖昧な部分は「要確認」として記載
                - 作成するIssueは最大で5つまで
            `

            try {
                const result = await assistantAgent.generateVNext(
                    analysisPrompt, {
                        // 出力フォーマット指定
                        output: outputSchemaFromAI
                    }
                );
                // JSON文字列から値をパースしてjavascriptで扱えるオブジェクトに変換
                // その中にある配列（中身オブジェクトの塊いくつか）をmapで回して必要な値だけを抽出して配列化している。
                // mapは元の配列を使って、新しい配列を作るもの
                const parsedResults = JSON.parse(result.text);
                const issues = parsedResults.issues.map((issue: any) => ({
                    title: issue.title,
                    body: issue.body
                }));
                return {
                    owner: owner || "",
                    repo: repo || "",
                    issues: issues
                }
            } catch (error) {
                return {
                    owner: owner,
                    repo: repo,
                    issues: [{
                        title: "エラー： Issue作成に失敗しました",
                        body: "エラーが発生しました" + String(error)
                    }]
                }
            }
        }
    })
)

.then(githubCreateIssueStep)

// 終了の合図
.commit()