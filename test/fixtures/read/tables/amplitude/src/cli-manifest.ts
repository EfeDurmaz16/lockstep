// Snippet of amplitude/developer-cli src/generated/cli-manifest.ts at 3f9e3df4ab208532264e463d9ae58ff3204a3f89 (MIT,
// Copyright (c) 2026 Amplitude, Inc.): line 45 and the command, method, operationId and path lines of its first five
// operations (lines 47-50, 97-100, 129-132, 185-188, 241-244); scopes, parameters and bodies are left out.
// Kept at src/cli-manifest.ts here: the repository .gitignore drops every generated/ folder.
export const CLI_OPERATIONS = [
  {
    command: ['agent-analytics', 'insights', 'list'],
    method: 'GET',
    operationId: 'listAgentAnalyticsInsights',
    path: '/v1/projects/{project_id}/agent-analytics/insights',
  },
  {
    command: ['agent-analytics', 'insights', 'get'],
    method: 'GET',
    operationId: 'getAgentAnalyticsInsight',
    path: '/v1/projects/{project_id}/agent-analytics/insights/{insight_id}',
  },
  {
    command: ['agent-analytics', 'datasets', 'create'],
    method: 'POST',
    operationId: 'createAgentAnalyticsDataset',
    path: '/v1/projects/{project_id}/agent-analytics/datasets',
  },
  {
    command: ['agent-analytics', 'datasets', 'update'],
    method: 'PATCH',
    operationId: 'updateAgentAnalyticsDataset',
    path: '/v1/projects/{project_id}/agent-analytics/datasets/{dataset_id}',
  },
  {
    command: ['agent-analytics', 'datasets', 'remove-sessions'],
    method: 'DELETE',
    operationId: 'removeAgentAnalyticsDatasetSessions',
    path: '/v1/projects/{project_id}/agent-analytics/datasets/{dataset_id}/sessions',
  },
] as const;
