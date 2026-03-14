
import { Mastra } from '@mastra/core';
import { assistantAgent } from './agents/assistantAgent';
import { confluenceWorkFlow } from './workflows/confluence-workflow';
import { createIssueWorkFlow } from './workflows/github-createIssue-workflow';

export const mastra = new Mastra({
  agents: { assistantAgent },
  // 作成したワークフローを追加
  workflows: { confluenceWorkFlow, createIssueWorkFlow }
})

