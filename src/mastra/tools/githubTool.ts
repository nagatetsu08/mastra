import { createTool } from "@mastra/core/tools";
import { z } from "zod"

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

export const githubCreateIssueTool = createTool({
    id: "githubCreateIssueTool",
    description: "GitHub上で複数のIssueを作成します。バグ報告、機能要求、質問などに使用できます。",
    inputSchema: z.object({
        owner: z.string().describe("リポジトリ所有者名（ユーザ名 or organization名）"),
        repo: z.string().describe("リポジトリ名"),
        issues: z.array(
            z.object({
                title: z.string().describe("Issueのタイトル"),
                body: z.string().optional().describe("Issueの本文")
            })
        ).describe("作成するIssueのリスト")
    }),
    outputSchema: z.object({
        success: z.boolean(),
        //createdIssues（作成したIssueもかえってくるので）配列で定義
        createdIssues:z.array (
            z.object({
                issueNumber: z.number().optional(),
                issueUrl: z.string().optional(),
                title: z.string()
            })
        ),
        errors: z.array(z.string()).optional()
    }),
    execute: async({ context }) => {
        // InputSchemaに従いつつ、分割代入で取得。
        const { owner, repo, issues } = context
        // Issue作成後の入れ物を初期化
        const createdIssues: Array<{ issueNumber? :number, issueUrl? :string, title: string }> = [];
        const errors: string[] = [];

        for (const issue of issues) {
            try {
                // issue作成のAPIを実行
                const response = await fetch(
                    `https://api.github.com/repos/${owner}/${repo}/issues`,
                    {
                        method: "POST",
                        headers: {
                            Accept: "application/vnd.github+json",
                            Authorization: `Bearer ${GITHUB_TOKEN}`,
                            "X-GitHub-Api-Version": "2022-11-28",
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({
                            title: issue.title,
                            body: issue.body
                        }),
                    }
                );

                if(!response.ok) {
                    const errorData = await response.json();
                    const errorMessage = `GitHub API エラー： ${response.status}
                        - ${errorData.message || "Unknown error"}
                    `

                    //作成失敗したissueはerrorsに格納
                    errors.push(`Failed to create issue "${issue.title}":${errorMessage}`);
                    continue;
                }
                // issueを作成できた場合はcreatedIssuesに保存
                const issueData = await response.json();
                createdIssues.push({
                    issueNumber: issueData.number,
                    issueUrl: issueData.html_url,
                    title: issue.title
                });
            } catch(error) {
                const errorMessage = `リクエスト失敗： ${error instanceof Error ? error.message : "Unknown error"}`;
                errors.push(`Error creating issue "${issue.title}" : ${errorMessage}`)
            }
        }
        return {
            success: createdIssues.length > 0,
            createdIssues,
            errors: errors.length > 0 ? errors : undefined,
        }
    },
});