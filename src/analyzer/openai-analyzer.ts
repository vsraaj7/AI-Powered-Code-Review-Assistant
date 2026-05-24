import OpenAI from 'openai';
import { withRetry } from './retry.js';
import type { Analyzer, AnalysisResult, Finding, Severity, Category } from './types.js';
import type { ParsedDiff } from '../diff/types.js';
import type { ReviewConfig } from '../config/types.js';
import logger from '../logger/index.js';

// Regex patterns used to detect potential secret tokens in diff lines
const SECRET_PATTERNS = [
  /[A-Za-z0-9+/]{20,}/g,
];

/**
 * Extracts candidate secret tokens from a string.
 * Returns an array of unique token strings that look like secrets.
 */
function extractSecretTokens(text: string): string[] {
  const tokens = new Set<string>();
  for (const pattern of SECRET_PATTERNS) {
    const re = new RegExp(pattern.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      tokens.add(match[0]);
    }
  }
  return Array.from(tokens);
}

/**
 * Redacts secret tokens found in the diff lines referenced by a finding
 * from the finding's description and remediation fields.
 */
function redactSecrets(finding: Finding, diff: ParsedDiff): Finding {
  // Collect all addition lines from the file referenced by this finding
  const file = diff.files.find((f) => f.path === finding.filePath);
  if (!file) return finding;

  const referencedLines = file.lines.filter(
    (line) =>
      line.type === 'add' &&
      line.lineNumber >= finding.startLine &&
      line.lineNumber <= finding.endLine
  );

  if (referencedLines.length === 0) return finding;

  // Extract secret tokens from those lines
  const allTokens: string[] = [];
  for (const line of referencedLines) {
    allTokens.push(...extractSecretTokens(line.content));
  }

  if (allTokens.length === 0) return finding;

  // Sort by length descending so longer tokens are replaced first (avoids partial replacements)
  const sortedTokens = [...new Set(allTokens)].sort((a, b) => b.length - a.length);

  let { description, remediation } = finding;

  for (const token of sortedTokens) {
    // Escape special regex characters in the token
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'g');
    description = description.replace(re, '[REDACTED]');
    if (remediation !== null) {
      remediation = remediation.replace(re, '[REDACTED]');
    }
  }

  return { ...finding, description, remediation };
}

const VALID_SEVERITIES = new Set<string>(['critical', 'high', 'medium', 'low']);
const VALID_CATEGORIES = new Set<string>(['bug', 'security', 'code-smell', 'performance']);

function isValidSeverity(value: unknown): value is Severity {
  return typeof value === 'string' && VALID_SEVERITIES.has(value);
}

function isValidCategory(value: unknown): value is Category {
  return typeof value === 'string' && VALID_CATEGORIES.has(value);
}

function isValidFinding(value: unknown): value is Finding {
  if (typeof value !== 'object' || value === null) return false;
  const f = value as Record<string, unknown>;
  return (
    typeof f['filePath'] === 'string' &&
    typeof f['startLine'] === 'number' &&
    typeof f['endLine'] === 'number' &&
    isValidCategory(f['category']) &&
    isValidSeverity(f['severity']) &&
    typeof f['title'] === 'string' &&
    typeof f['description'] === 'string' &&
    (f['remediation'] === null || typeof f['remediation'] === 'string')
  );
}

export class OpenAIAnalyzer implements Analyzer {
  private readonly client: OpenAI;
  private readonly model: string;

  constructor() {
    const apiKey = process.env['OPENAI_API_KEY'];
    this.model = process.env['OPENAI_MODEL'] ?? 'gpt-4o';
    this.client = new OpenAI({ apiKey });
  }

  async analyze(diff: ParsedDiff, config: ReviewConfig): Promise<AnalysisResult> {
    const startTime = Date.now();

    // Short-circuit if there's nothing to analyze
    if (diff.files.length === 0 || diff.totalChangedLines === 0) {
      return { findings: [], durationMs: 0 };
    }

    // Build a serialized diff string showing only added lines
    const diffContent = this.buildDiffContent(diff);

    const enabledCategories = Object.entries(config.categories)
      .filter(([, enabled]) => enabled)
      .map(([cat]) => cat)
      .join(', ');

    const systemPrompt = `You are an expert code reviewer. Analyze the following code diff and identify issues in the added lines only (lines starting with +).

Return a JSON object with the following structure:
{
  "findings": [
    {
      "filePath": "<path to the file>",
      "startLine": <line number where the issue starts>,
      "endLine": <line number where the issue ends>,
      "category": "<one of: bug, security, code-smell, performance>",
      "severity": "<one of: critical, high, medium, low>",
      "title": "<short title of the issue>",
      "description": "<detailed description of the issue>",
      "remediation": "<suggested fix, or null if not applicable>"
    }
  ]
}

Rules:
- Analyze ONLY the added lines (lines prefixed with +) in the diff.
- Only report findings for these categories: ${enabledCategories}.
- NEVER include literal secret values, tokens, passwords, or API keys in any field.
- Assign severity "critical" to hardcoded secrets and injection vulnerabilities.
- Use line numbers from the new file (the + side of the diff).
- If no issues are found, return { "findings": [] }.`;

    const userMessage = `Here is the code diff to review:\n\n${diffContent}`;

    logger.debug({ model: this.model }, 'Sending diff to OpenAI for analysis');

    let rawContent: string;
    try {
      const response = await withRetry(
        () =>
          this.client.chat.completions.create({
            model: this.model,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userMessage },
            ],
          }),
        3,
        1000
      );

      rawContent = response.choices[0]?.message?.content ?? '';
    } catch (err) {
      logger.error({ err }, 'OpenAI API call failed after retries');
      throw err;
    }

    // Parse the JSON response
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      logger.error({ rawContent }, 'OpenAI returned malformed JSON response');
      throw new Error('OpenAI returned malformed JSON response');
    }

    // Validate and extract findings
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !Array.isArray((parsed as Record<string, unknown>)['findings'])
    ) {
      logger.error({ parsed }, 'OpenAI response missing findings array');
      throw new Error('OpenAI returned malformed JSON response');
    }

    const rawFindings = (parsed as Record<string, unknown>)['findings'] as unknown[];
    const findings: Finding[] = rawFindings
      .filter((f): f is Finding => {
        if (!isValidFinding(f)) {
          logger.warn({ finding: f }, 'Skipping invalid finding from OpenAI response');
          return false;
        }
        return true;
      })
      .map((finding) => redactSecrets(finding, diff));

    const durationMs = Date.now() - startTime;
    logger.info({ findingCount: findings.length, durationMs }, 'OpenAI analysis complete');

    return { findings, durationMs };
  }

  /**
   * Builds a diff content string showing file paths and only the added lines.
   */
  private buildDiffContent(diff: ParsedDiff): string {
    const parts: string[] = [];

    for (const file of diff.files) {
      if (file.isBinary) continue;

      const addedLines = file.lines.filter((line) => line.type === 'add');
      if (addedLines.length === 0) continue;

      parts.push(`--- ${file.path}`);
      parts.push(`+++ ${file.path}`);

      for (const line of addedLines) {
        parts.push(`+${line.lineNumber}: ${line.content}`);
      }
    }

    return parts.join('\n');
  }
}
