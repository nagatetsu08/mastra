import { Agent  } from "@mastra/core/agent";
import { bedrock } from "@ai-sdk/amazon-bedrock";

// エージェント定義
export const assistantAgent = new Agent({
    name: "assistant",
    instructions: "あなたは親切で知識豊富なAIアシスタントです。ユーザーの質問に対してわかりやすく丁寧に回答してください",
    model: bedrock("apac.anthropic.claude-3-haiku-20240307-v1:0"),
})

