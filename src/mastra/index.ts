
import { Mastra } from '@mastra/core';
import { assistantAgent } from './agents/assistantAgent';
import { workFlow } from './workflows/confluence-workflow';

export const mastra = new Mastra({
  agents: { assistantAgent },
  // 作成したワークフローを追加
  workflows: { workFlow }
})

