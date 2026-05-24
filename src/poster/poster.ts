import { filterFindings } from './filter.js';
import { formatFinding } from './formatter.js';
import { withRetry } from '../analyzer/retry.js';
import type { Poster } from './types.js';
import type { Finding, AnalysisResult } from '../analyzer/types.js';
import { SEVERITY_ORDER } from '../analyzer/types.js';
import type { ReviewConfig } from '../config/types.js';
import type { VcsAdapter } from '../vcs/types.js';
import type { WebhookEvent } from '../webhooks/types.js';
import logger from '../logger/index.js';

export class ReviewPoster implements Poster {
  async post(
    event: WebhookEvent,
    result: AnalysisResult,
    config: ReviewConfig,
    adapter: VcsAdapter,
    configError?: string,
    truncated?: boolean
  ): Promise<void> {
    // 1. Filter findings
    const filtered = filterFindings(result.findings, config);

    // 2. Post config error warning if present
    if (configError !== undefined) {
      const warningBody = `⚠️ **Config Error**: ${configError}\n\nFalling back to default configuration.`;
      await withRetry(() => adapter.postSummaryComment(event, warningBody), 3, 1000);
    }

    // 3. Post inline review comments for each passing finding
    for (const finding of filtered) {
      try {
        await withRetry(
          () =>
            adapter.postReviewComment(event, {
              path: finding.filePath,
              line: finding.startLine,
              side: 'RIGHT',
              body: formatFinding(finding),
            }),
          3,
          1000
        );
      } catch (err) {
        logger.error(
          { err, filePath: finding.filePath, startLine: finding.startLine },
          'Failed to post review comment after retries'
        );
        // Continue to next comment
      }
    }

    // 4. Build and post summary comment
    const summaryBody = buildSummary(filtered, truncated ?? false);
    await withRetry(() => adapter.postSummaryComment(event, summaryBody), 3, 1000);
  }
}

/**
 * Builds the summary comment body from the filtered findings list.
 */
function buildSummary(findings: Finding[], truncated: boolean): string {
  if (findings.length === 0) {
    let body = '✅ **No issues detected** — the diff looks clean!';
    if (truncated) {
      body +=
        '\n\n⚠️ **Note**: This review is partial — the diff exceeded 10,000 changed lines and was truncated.';
    }
    return body;
  }

  // Group findings by category + severity
  const groups = new Map<string, { category: string; severity: string; count: number }>();

  for (const finding of findings) {
    const key = `${finding.category}::${finding.severity}`;
    const existing = groups.get(key);
    if (existing !== undefined) {
      existing.count += 1;
    } else {
      groups.set(key, { category: finding.category, severity: finding.severity, count: 1 });
    }
  }

  // Sort groups: by severity descending, then category alphabetically
  const sorted = Array.from(groups.values()).sort((a, b) => {
    const severityDiff =
      (SEVERITY_ORDER[b.severity as keyof typeof SEVERITY_ORDER] ?? 0) -
      (SEVERITY_ORDER[a.severity as keyof typeof SEVERITY_ORDER] ?? 0);
    if (severityDiff !== 0) return severityDiff;
    return a.category.localeCompare(b.category);
  });

  const rows = sorted
    .map((g) => `| ${g.category} | ${g.severity} | ${g.count} |`)
    .join('\n');

  let body =
    `## Code Review Summary\n\n` +
    `Found ${findings.length} issue(s):\n\n` +
    `| Category | Severity | Count |\n` +
    `|----------|----------|-------|\n` +
    rows;

  if (truncated) {
    body +=
      '\n\n⚠️ **Note**: This review is partial — the diff exceeded 10,000 changed lines and was truncated.';
  }

  return body;
}
