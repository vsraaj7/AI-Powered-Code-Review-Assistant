import { Octokit } from '@octokit/rest';
import type { VcsAdapter, ReviewComment } from './types.js';
import type { WebhookEvent } from '../webhooks/types.js';

export class GitHubAdapter implements VcsAdapter {
  private readonly octokit: Octokit;

  constructor() {
    const token = process.env['GITHUB_TOKEN'];
    this.octokit = new Octokit({ auth: token });
  }

  async fetchDiff(event: WebhookEvent): Promise<string> {
    const [owner, repo] = event.repositoryId.split('/');
    const response = await this.octokit.pulls.get({
      owner,
      repo,
      pull_number: event.prNumber,
      mediaType: { format: 'diff' },
    });
    return response.data as unknown as string;
  }

  async fetchConfig(event: WebhookEvent): Promise<string | null> {
    const [owner, repo] = event.repositoryId.split('/');
    try {
      const response = await this.octokit.repos.getContent({
        owner,
        repo,
        path: '.kiro-review.yml',
        ref: event.headSha,
      });
      const data = response.data;
      // Ensure it's a file (not a directory or submodule)
      if (Array.isArray(data) || data.type !== 'file') {
        return null;
      }
      // Decode base64 content
      return Buffer.from(data.content, 'base64').toString('utf-8');
    } catch (err: unknown) {
      // Return null for 404 (file not found)
      if (isOctokitError(err) && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async postReviewComment(event: WebhookEvent, comment: ReviewComment): Promise<void> {
    const [owner, repo] = event.repositoryId.split('/');
    await this.octokit.pulls.createReviewComment({
      owner,
      repo,
      pull_number: event.prNumber,
      commit_id: event.headSha,
      path: comment.path,
      line: comment.line,
      side: comment.side,
      body: comment.body,
    });
  }

  async postSummaryComment(event: WebhookEvent, body: string): Promise<void> {
    const [owner, repo] = event.repositoryId.split('/');
    await this.octokit.issues.createComment({
      owner,
      repo,
      issue_number: event.prNumber,
      body,
    });
  }
}

interface OctokitError {
  status: number;
  message: string;
}

function isOctokitError(err: unknown): err is OctokitError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    typeof (err as OctokitError).status === 'number'
  );
}
