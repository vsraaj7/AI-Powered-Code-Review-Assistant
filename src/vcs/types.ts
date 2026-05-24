import type { WebhookEvent } from '../webhooks/types.js';

export interface ReviewComment {
  path: string;
  line: number;       // target line in the diff (new file line number)
  side: 'RIGHT';      // always comment on the new version
  body: string;
}

export interface VcsAdapter {
  fetchDiff(event: WebhookEvent): Promise<string>;           // raw unified diff string
  fetchConfig(event: WebhookEvent): Promise<string | null>;  // raw .kiro-review.yml content or null
  postReviewComment(event: WebhookEvent, comment: ReviewComment): Promise<void>;
  postSummaryComment(event: WebhookEvent, body: string): Promise<void>;
}
