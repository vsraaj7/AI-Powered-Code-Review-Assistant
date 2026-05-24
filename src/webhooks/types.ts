export interface WebhookEvent {
  platform: 'github' | 'gitlab';
  repositoryId: string;   // "owner/repo" for GitHub, numeric project ID for GitLab
  prNumber: number;
  headSha: string;
  baseSha: string;
  action: 'opened' | 'synchronize' | 'reopened' | 'open' | 'update' | 'reopen';
  rawPayload: unknown;
}

export interface ReviewJob {
  id: string;           // UUID
  event: WebhookEvent;
  enqueuedAt: Date;
  status: 'pending' | 'running' | 'completed' | 'failed';
  failureStage?: 'diff-fetch' | 'diff-parse' | 'config-load' | 'analyze' | 'post';
  failureMessage?: string;
}
