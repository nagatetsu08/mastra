import { createTool } from "@mastra/core/tools";
import { z } from "zod"

const CONFLUENCE_BASE_URL = process.env.CONFLUENCE_BASE_URL || ""
const CONFLUENCE_API_TOKEN = process.env.CONFLUENCE_API_TOKEN || ""
const CONFLUENCE_USER_EMAIL = process.env.CONFLUENCE_USER_EMAIL || ""

// confluence認証を突破するために使用する関数
function getAuthHeaders(): Record<string, string> {
    // 認証のbase64エンコード
    const auth = Buffer.from(
        `${CONFLUENCE_USER_EMAIL}:${CONFLUENCE_API_TOKEN}`
    ).toString("base64");
    
    return {
        // APIのBasic認証設定
        Authorization: `Basic ${auth}`,
        Accept: "application/json",         
        "Content-Type" : "application/json"
    }
}

async function callConfluenceAPI(
    endpooint: string,
    options: RequestInit = {}
) : Promise<any> {
    const url = `${CONFLUENCE_BASE_URL}/wiki/rest/api${endpooint}`;
    // fetch apiコール
    const response = await fetch(
        url, 
        {
            ...options, 
            headers: {
                ...getAuthHeaders(),
                ...options.headers,
            }
        }
    );

    // APIコールに成功しなかったらエラーとする
    if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Confluence API error: ${response.status} - ${body}`);
    }
    return response.json()
}

// Confluenceページ検索ツール
// zodを使って型チェック
export const confluenceSearchPagesTool = createTool({
    // ツールID
    id: "confluence-search-pages",
    // ツールの説明
    description: "Confluenceでページを検索します",
    // inputパラメータとその型（オブジェクトでその中身はstringのcqlってパラメータ）
    inputSchema: z.object({
        cql: z.string().describe("検索クエリ"),
    }),
    // outputとなるパラメータ
    outputSchema: z.object({
        pages: z.array(
            z.object({
                id: z.string().describe("ページID"),
                title: z.string().describe("ページのタイトル"),
                url: z.string().optional().describe("ページのURL")
            })
        ),
        total: z.number().describe("検索結果の総数"),
        error: z.string().optional().describe("エラーメッセージ")
    }),

    // 実行される処理
    // contextは引数。で、オブジェクトで渡す必要があるので{}でかこう。
    execute: async ({context}) => {
        // CQLクエリをURLエンコードしてパラメータに追加
        const params = new URLSearchParams();
        params.append("cql", context.cql)
        
        try {
            // APIコール
            const data = await callConfluenceAPI(`/search?${params.toString()}`);
            
            // 検索結果からページ一覧を生成
            const pages = data.results.map((result: any) =>({
                id: result.content?.id,
                title: result.content?.title,
                url: result.url ? `${CONFLUENCE_BASE_URL}/wiki${result.url}` : undefined,
            }));
            return {
                pages,
                total: data.totalSize
            }
        } catch (error) {
            return {
                pages: [],
                total: 0,
                error: String(error)
            }
        }
    }
})

// ページ詳細取得ツール
export const confluenceGetPagesTool = createTool({
    // ツールID
    id: "confluence-get-pages",
    // ツールの説明
    description: "指定されたIDのConfluenceページの詳細を取得します",
    // inputパラメータとその型（オブジェクトでその中身はstringのcqlってパラメータ）
    inputSchema: z.object({
        pageId: z.string().describe("取得するページID"),
        expand: z
            .string()
            .optional()
            .describe("追加で取得する情報（body.storage,version,space）")
    }),
    // outputとなるパラメータ
    outputSchema: z.object({
        page: z.object({
            id: z.string().describe("ページID"),
            title: z.string().describe("ページのタイトル"),
            url: z.string().describe("ページのURL"),
            content: z.string().optional().describe("ページコンテンツ（HTML）"),
        }),
        error: z.string().optional().describe("エラーメッセージ")
    }),

    // 実行される処理
    // contextは引数。で、オブジェクトで渡す必要があるので{}でかこう。
    execute: async ({context}) => {
        // クエリをURLエンコードしてパラメータに追加
        const params = new URLSearchParams();
        if(context.expand) params.append("expand", context.expand)
        
        try {
            const endpoint = `/content/${context.pageId}${params.toString() ? `?${params.toString()}` : ""}`

            // APIコール
            const page = await callConfluenceAPI(endpoint);
            
            return {
                page: {
                    id: page.id,
                    title: page.title,
                    url: `${CONFLUENCE_BASE_URL}/wiki/${page._links?.webui}`,
                    content: page.body?.storage?.value || undefined,
                },
            };
        } catch (error) {
            return {
                page: {
                    id :'',
                    title: '',
                    url: '',
                    content: undefined
                },
                error: String(error)
            };
        }
    }
});