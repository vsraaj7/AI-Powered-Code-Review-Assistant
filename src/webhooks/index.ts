import { Router } from 'express';
import { createGithubRouter } from './github.js';
import { createGitlabRouter } from './gitlab.js';
import { runReviewPipeline } from '../pipeline.js';
import { GitHubAdapter } from '../vcs/github-adapter.js';
import { GitLabAdapter } from '../vcs/gitlab-adapter.js';
import type { ReviewJob, WebhookEvent } from './types.js';
import { v4 as uuidv4 } from 'uuid';
import logger from '../logger/index.js';

export function createWebhookRouter(): Router {
  const router = Router();

  function enqueueJob(event: WebhookEvent, adapter: GitHubAdapter | GitLabAdapter): void {
    const job: ReviewJob = {
      id: uuidv4(),
      event,
      enqueuedAt: new Date(),
      status: 'pending',
    };

    logger.info(
      { jobId: job.id, repositoryId: event.repositoryId, prNumber: event.prNumber },
      'Review job enqueued'
    );

    // Fire-and-forget: run the pipeline asynchronously without awaiting
    runReviewPipeline(job, adapter).catch((err: unknown) => {
      logger.error(
        { jobId: job.id, repositoryId: event.repositoryId, prNumber: event.prNumber, err },
        'Unhandled error in review pipeline'
      );
    });
  }

  function enqueueGithubJob(event: WebhookEvent): void {
    enqueueJob(event, new GitHubAdapter());
  }

  function enqueueGitlabJob(event: WebhookEvent): void {
    enqueueJob(event, new GitLabAdapter());
  }

  router.use('/github', createGithubRouter(enqueueGithubJob));
  router.use('/gitlab', createGitlabRouter(enqueueGitlabJob));

  return router;
}
