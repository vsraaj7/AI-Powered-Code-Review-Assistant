import type { VcsAdapter, ReviewComment } from './types.js';
import type { WebhookEvent } from '../webhooks/types.js';

const token = process.env['GITLAB_TOKEN'];
const baseUrl = process.env['GITLAB_BASE_URL'] ?? 'https://gitlab.com';

export class GitLabAdapter implements VcsAdapter {
  async fetchDiff(event: WebhookEvent): Promise<string> {
    const projectId = encodeURIComponent(event.repositoryId);
    const url = `${baseUrl}/api/v4/projects/${projectId}/merge_requests/${event.prNumber}/diffs`;

    const response = await fetch(url, {
      headers: {
        'PRIVATE-TOKEN': token ?? '',
        'Accept': 'text/plain',
      },
    });

    if (!response.ok) {
      throw new Error(
        `GitLab fetchDiff failed: ${response.status} ${response.statusText}`
      );
    }

    return response.text();
  }

  async fetchConfig(event: WebhookEvent): Promise<string | null> {
    const projectId = encodeURIComponent(event.repositoryId);
    const filePath = encodeURIComponent('.kiro-review.yml');
    const url = `${baseUrl}/api/v4/projects/${projectId}/repository/files/${filePath}?ref=${encodeURIComponent(event.headSha)}`;

    const response = await fetch(url, {
      headers: {
        'PRIVATE-TOKEN': token ?? '',
        'Accept': 'application/json',
      },
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(
        `GitLab fetchConfig failed: ${response.status} ${response.statusText}`
      );
    }

    const data = (await response.json()) as { content: string };
    return Buffer.from(data.content, 'base64').toString('utf-8');
  }

  async postReviewComment(event: WebhookEvent, comment: ReviewComment): Promise<void> {
    const projectId = encodeURIComponent(event.repositoryId);
    const url = `${baseUrl}/api/v4/projects/${projectId}/merge_requests/${event.prNumber}/discussions`;

    const body = {
      body: comment.body,
      position: {
        base_sha: event.baseSha,
        start_sha: event.baseSha,
        head_sha: event.headSha,
        position_type: 'text',
        new_path: comment.path,
        new_line: comment.line,
      },
    };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'PRIVATE-TOKEN': token ?? '',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      throw new Error(
        `GitLab postReviewComment failed: ${response.status} ${response.statusText}`
      );
    }
  }

  async postSummaryComment(event: WebhookEvent, body: string): Promise<void> {
    const projectId = encodeURIComponent(event.repositoryId);
    const url = `${baseUrl}/api/v4/projects/${projectId}/merge_requests/${event.prNumber}/notes`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'PRIVATE-TOKEN': token ?? '',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ body }),
    });

    if (!response.ok) {
      throw new Error(
        `GitLab postSummaryComment failed: ${response.status} ${response.statusText}`
      );
    }
  }
}
