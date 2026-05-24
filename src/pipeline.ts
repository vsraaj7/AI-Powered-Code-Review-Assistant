import { parseDiffString } from './diff/parser.js';
import { loadReviewConfig } from './config/review-config.js';
import { OpenAIAnalyzer } from './analyzer/openai-analyzer.js';
import { ReviewPoster } from './poster/poster.js';
import type { ReviewJob } from './webhooks/types.js';
import type { VcsAdapter } from './vcs/types.js';
import logger from './logger/index.js';

export async function runReviewPipeline(job: ReviewJob, adapter: VcsAdapter): Promise<void> {
  job.status = 'running';

  const { repositoryId, prNumber } = job.event;
  const jobId = job.id;

  logger.info({ repositoryId, prNumber, jobId }, 'Starting review pipeline');

  const startTime = Date.now();

  // Stage 1: Fetch diff
  let rawDiff: string;
  try {
    rawDiff = await adapter.fetchDiff(job.event);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    job.failureStage = 'diff-fetch';
    job.failureMessage = errorMessage;
    job.status = 'failed';
    logger.error(
      { repositoryId, prNumber, jobId, failureStage: 'diff-fetch', errorMessage },
      'Review pipeline failed at diff-fetch stage'
    );
    return;
  }

  // Stage 2: Parse diff
  let parsedDiff: ReturnType<typeof parseDiffString>;
  try {
    parsedDiff = parseDiffString(rawDiff);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    job.failureStage = 'diff-parse';
    job.failureMessage = errorMessage;
    job.status = 'failed';
    logger.error(
      { repositoryId, prNumber, jobId, failureStage: 'diff-parse', errorMessage },
      'Review pipeline failed at diff-parse stage'
    );
    return;
  }

  // Stage 3: Load config
  let config: ReturnType<typeof loadReviewConfig>['config'];
  let configError: string | null;
  try {
    const rawConfig = await adapter.fetchConfig(job.event);
    const result = loadReviewConfig(rawConfig);
    config = result.config;
    configError = result.configError;
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    job.failureStage = 'config-load';
    job.failureMessage = errorMessage;
    job.status = 'failed';
    logger.error(
      { repositoryId, prNumber, jobId, failureStage: 'config-load', errorMessage },
      'Review pipeline failed at config-load stage'
    );
    return;
  }

  // Stage 4: Analyze
  let analysisResult: Awaited<ReturnType<InstanceType<typeof OpenAIAnalyzer>['analyze']>>;
  try {
    const analyzer = new OpenAIAnalyzer();
    analysisResult = await analyzer.analyze(parsedDiff, config);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    job.failureStage = 'analyze';
    job.failureMessage = errorMessage;
    job.status = 'failed';
    logger.error(
      { repositoryId, prNumber, jobId, failureStage: 'analyze', errorMessage },
      'Review pipeline failed at analyze stage'
    );
    return;
  }

  // Stage 5: Post comments
  try {
    const poster = new ReviewPoster();
    await poster.post(
      job.event,
      analysisResult,
      config,
      adapter,
      configError ?? undefined,
      parsedDiff.truncated
    );
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    job.failureStage = 'post';
    job.failureMessage = errorMessage;
    job.status = 'failed';
    logger.error(
      { repositoryId, prNumber, jobId, failureStage: 'post', errorMessage },
      'Review pipeline failed at post stage'
    );
    return;
  }

  job.status = 'completed';

  const durationMs = Date.now() - startTime;
  const findingCount = analysisResult.findings.length;

  logger.info(
    { repositoryId, prNumber, jobId, findingCount, durationMs },
    'Review pipeline completed'
  );
}
