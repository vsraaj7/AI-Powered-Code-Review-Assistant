import type { WebhookEvent } from '../webhooks/types.js';
import type { AnalysisResult } from '../analyzer/types.js';
import type { ReviewConfig } from '../config/types.js';
import type { VcsAdapter } from '../vcs/types.js';

export interface Poster {
  post(
    event: WebhookEvent,
    result: AnalysisResult,
    config: ReviewConfig,
    adapter: VcsAdapter,
    configError?: string,
    truncated?: boolean
  ): Promise<void>;
}
