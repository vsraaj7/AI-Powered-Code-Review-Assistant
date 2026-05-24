# Design Document

## AI-Powered Code Review Assistant

---

## Overview

The AI-Powered Code Review Assistant is a Node.js/TypeScript service that listens for pull request (PR) webhook events from GitHub and GitLab, retrieves the PR diff, sends it to OpenAI GPT-4 for analysis, and posts the resulting findings as inline review comments back to the originating VCS platform.

The service is structured as a stateless HTTP server (Express) that processes webhook events asynchronously. Each review pipeline runs as an isolated async job: receive → validate → fetch diff → parse → analyze → post comments. This keeps the webhook endpoint fast (immediate 200 ACK) while the review work happens in the background.

**Key design decisions:**

- **Stateless processing**: No database is required for the core review flow. Each webhook event carries enough context to drive the full pipeline. This simplifies deployment and horizontal scaling.
- **Platform abstraction**: GitHub and GitLab are treated as interchangeable VCS adapters behind a common interface, so the core pipeline is platform-agnostic.
- **Secrets never in code**: All credentials are loaded exclusively from environment variables via `dotenv`. A `.env.example` template is committed; the actual `.env` is gitignored.
- **Async job processing**: Webhook handlers return HTTP 200 immediately and enqueue the review job to avoid VCS platform timeout penalties.
- **OpenAI as the default AI provider**: The Analyzer is designed behind an interface so alternative providers can be swapped in without touching the pipeline.

---

## Architecture

```mermaid
graph TD
    GH[GitHub / GitLab] -->|Webhook POST| WH[Webhook Handler\nExpress Router]
    WH -->|Validate signature| SV[Signature Validator]
    SV -->|Valid| Q[Review Job Queue\nin-process async]
    SV -->|Invalid| R401[HTTP 401 + log]
    Q --> DP[Diff Fetcher\nVCS Adapter]
    DP --> PA[Diff Parser\nparse-diff]
    PA --> AN[Analyzer\nOpenAI GPT-4]
    AN --> PO[Poster\nVCS Adapter]
    PO --> GH
    WH --> HC[Health Check\nGET /health]
    AN -->|retry w/ backoff| AN
    PO -->|retry w/ backoff| PO
    WH --> LOG[Structured Logger\npino]
```

### Request Lifecycle

1. VCS platform sends a `POST /webhooks/github` or `POST /webhooks/gitlab` event.
2. The webhook handler immediately validates the HMAC signature (GitHub) or token (GitLab).
3. On validation failure, the handler returns HTTP 401 and logs the event.
4. On success, the handler returns HTTP 200 and enqueues a `ReviewJob` for async processing.
5. The `ReviewJob` runs the full pipeline: fetch diff → parse → load config → analyze → post comments.
6. Structured log entries are emitted at each stage.

---

## Components and Interfaces

### 1. Webhook Handler (`src/webhooks/`)

Responsible for receiving and validating incoming webhook events from both platforms.

```typescript
// src/webhooks/types.ts
export interface WebhookEvent {
  platform: 'github' | 'gitlab';
  repositoryId: string;   // "owner/repo" for GitHub, numeric project ID for GitLab
  prNumber: number;
  headSha: string;
  baseSha: string;
  action: 'opened' | 'synchronize' | 'reopened'; // GitHub; GitLab uses 'open' | 'update'
  rawPayload: unknown;
}
```

**GitHub signature validation** uses HMAC-SHA256 over the raw request body, compared against the `X-Hub-Signature-256` header using `crypto.timingSafeEqual` to prevent timing attacks.

**GitLab signature validation** compares the `X-Gitlab-Token` header value against the configured secret using `crypto.timingSafeEqual`.

Both validators require the raw (unparsed) request body, so `express.raw({ type: 'application/json' })` is used on the webhook routes before JSON parsing.

### 2. VCS Adapter (`src/vcs/`)

A platform-agnostic interface for all VCS API operations. Two concrete implementations are provided.

```typescript
// src/vcs/types.ts
export interface VcsAdapter {
  fetchDiff(event: WebhookEvent): Promise<string>;           // raw unified diff string
  fetchConfig(event: WebhookEvent): Promise<string | null>;  // raw .kiro-review.yml content or null
  postReviewComment(event: WebhookEvent, comment: ReviewComment): Promise<void>;
  postSummaryComment(event: WebhookEvent, body: string): Promise<void>;
}

export interface ReviewComment {
  path: string;
  line: number;       // target line in the diff (new file line number)
  side: 'RIGHT';      // always comment on the new version
  body: string;
}
```

**GitHub adapter** uses `@octokit/rest` with a GitHub App installation token or a personal access token (PAT). Token is loaded from `GITHUB_TOKEN` env var.

**GitLab adapter** uses the GitLab REST API (`/api/v4`) with a project access token loaded from `GITLAB_TOKEN` env var.

### 3. Diff Parser (`src/diff/`)

Wraps the `parse-diff` npm package to produce a typed structured representation.

```typescript
// src/diff/types.ts
export type ChangeType = 'add' | 'del' | 'normal';

export interface DiffLine {
  type: ChangeType;
  content: string;       // line content without the leading +/-/ 
  lineNumber: number;    // line number in the new file (undefined for deletions)
  oldLineNumber: number; // line number in the old file (undefined for additions)
}

export interface DiffFile {
  path: string;          // new file path (or old path for deletions)
  isBinary: boolean;
  lines: DiffLine[];
}

export interface ParsedDiff {
  files: DiffFile[];
  totalChangedLines: number;  // additions + deletions only
  truncated: boolean;
}
```

Binary files are detected by the `parse-diff` library's `isBinary` flag and excluded from analysis. If `totalChangedLines > 10_000`, the parser truncates to the first 10,000 changed lines and sets `truncated: true`.

**Re-serialization**: The parser exposes a `serialize(parsed: ParsedDiff): string` function that reconstructs a unified diff string from the structured representation. This enables the round-trip correctness property.

### 4. Config Loader (`src/config/`)

Reads and validates `.kiro-review.yml` from the repository root.

```typescript
// src/config/types.ts
export interface ReviewConfig {
  categories: {
    bug: boolean;
    security: boolean;
    'code-smell': boolean;
    performance: boolean;
  };
  minimumSeverity: 'critical' | 'high' | 'medium' | 'low';
  excludePatterns: string[];  // glob patterns
}

export const DEFAULT_CONFIG: ReviewConfig = {
  categories: { bug: true, security: true, 'code-smell': true, performance: true },
  minimumSeverity: 'low',
  excludePatterns: [],
};
```

If the YAML is invalid or contains unrecognized fields, the loader returns `DEFAULT_CONFIG` and sets a `configError` string that the Poster will include in a warning comment.

### 5. Analyzer (`src/analyzer/`)

Sends the parsed diff to OpenAI GPT-4 and returns structured findings.

```typescript
// src/analyzer/types.ts
export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type Category = 'bug' | 'security' | 'code-smell' | 'performance';

export interface Finding {
  filePath: string;
  startLine: number;
  endLine: number;
  category: Category;
  severity: Severity;
  title: string;
  description: string;
  remediation: string | null;
}

export interface AnalysisResult {
  findings: Finding[];
  durationMs: number;
}

export interface Analyzer {
  analyze(diff: ParsedDiff, config: ReviewConfig): Promise<AnalysisResult>;
}
```

**OpenAI implementation** (`src/analyzer/openai-analyzer.ts`):

- Uses the `openai` npm package (official SDK).
- API key loaded from `OPENAI_API_KEY` env var — never hardcoded.
- Sends a structured system prompt instructing GPT-4 to return findings as a JSON array matching the `Finding` schema.
- Uses `response_format: { type: 'json_object' }` to enforce structured output.
- Implements exponential backoff retry (up to 3 attempts) for transient errors (5xx, rate limits).
- Hardcoded secrets detected in the diff are redacted from the Finding's `description` and `remediation` fields before returning — the finding references the line but never echoes the secret value.

**Prompt design**: The system prompt instructs the model to:
1. Analyze only the added lines (`+` lines) in the diff.
2. Return a JSON object `{ findings: Finding[] }`.
3. Never include literal secret values in any field.
4. Assign severity `critical` to hardcoded secrets and injection vulnerabilities.

### 6. Poster (`src/poster/`)

Translates findings into formatted review comments and posts them via the VCS adapter.

```typescript
// src/poster/types.ts
export interface Poster {
  post(
    event: WebhookEvent,
    result: AnalysisResult,
    config: ReviewConfig,
    adapter: VcsAdapter,
    configError?: string
  ): Promise<void>;
}
```

**Filtering**: Before posting, the Poster filters findings by:
1. `config.categories` — skip findings whose category is disabled.
2. `config.minimumSeverity` — skip findings below the threshold.
3. `config.excludePatterns` — skip findings whose `filePath` matches any glob pattern (using `micromatch`).

**Comment format** (Markdown):

```
**[{SEVERITY}] {CATEGORY}: {title}**

{description}

💡 **Suggested fix:** {remediation}
```

**Summary comment** lists total findings grouped by category and severity. If zero findings pass the filter, a "✅ No issues detected" summary is posted.

**Retry**: Each `postReviewComment` call is retried up to 3 times with exponential backoff on VCS API errors.

### 7. Structured Logger (`src/logger/`)

Uses `pino` for structured JSON logging. All log entries include `repositoryId`, `prNumber`, and `timestamp`. Secret values, tokens, and PII are never logged — the logger is configured with a `redact` list covering known secret field paths.

### 8. Health Check (`GET /health`)

Returns `{ status: 'ok' }` with HTTP 200 under normal conditions. Returns `{ status: 'degraded', reason: string }` with HTTP 503 if the OpenAI API is unreachable (checked via a lightweight ping on startup and cached for 30 seconds).

---

## Data Models

### Environment Variables

All secrets and configuration are loaded from environment variables. The `.env` file is gitignored. A `.env.example` is committed with placeholder values.

```
# .env.example

# --- Server ---
PORT=3000
NODE_ENV=development

# --- GitHub Integration ---
# GitHub App installation token OR personal access token with repo scope
GITHUB_TOKEN=your_github_token_here
# Webhook secret configured in GitHub App / repository settings
GITHUB_WEBHOOK_SECRET=your_github_webhook_secret_here

# --- GitLab Integration ---
# GitLab project access token with api scope
GITLAB_TOKEN=your_gitlab_token_here
# Webhook secret token configured in GitLab project webhook settings
GITLAB_WEBHOOK_SECRET=your_gitlab_webhook_secret_here

# --- OpenAI ---
# OpenAI API key — never commit the real value
OPENAI_API_KEY=your_openai_api_key_here
# Model to use (default: gpt-4o)
OPENAI_MODEL=gpt-4o

# --- Logging ---
LOG_LEVEL=info
```

**Startup validation**: On boot, the application validates that all required env vars are present and non-empty. If any are missing, the process exits with a descriptive error before accepting traffic. This prevents silent misconfiguration.

```typescript
// src/config/env.ts
import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.string().default('3000'),
  GITHUB_TOKEN: z.string().min(1),
  GITHUB_WEBHOOK_SECRET: z.string().min(1),
  GITLAB_TOKEN: z.string().min(1),
  GITLAB_WEBHOOK_SECRET: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_MODEL: z.string().default('gpt-4o'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
});

export type Env = z.infer<typeof EnvSchema>;
export const env = EnvSchema.parse(process.env);
```

### ReviewJob

```typescript
export interface ReviewJob {
  id: string;           // UUID
  event: WebhookEvent;
  enqueuedAt: Date;
  status: 'pending' | 'running' | 'completed' | 'failed';
  failureStage?: 'diff-fetch' | 'diff-parse' | 'config-load' | 'analyze' | 'post';
  failureMessage?: string;
}
```

### Severity Ordering

```typescript
export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};
```

Used by the Poster to filter findings below the configured minimum severity threshold.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Webhook Signature Validation Correctness

*For any* webhook payload and any HMAC secret, a request signed with the correct secret SHALL be accepted (HTTP 200 enqueued), and a request with a tampered payload or incorrect signature SHALL be rejected with HTTP 401.

**Validates: Requirements 1.4, 1.5**

---

### Property 2: Diff Parse Round-Trip

*For any* valid unified diff string, parsing it into a `ParsedDiff` and then re-serializing it with `serialize()` SHALL produce a string that, when parsed again, yields a structurally equivalent `ParsedDiff` — same files, same line counts, same change types for each line.

**Validates: Requirements 2.2, 2.6**

---

### Property 3: Binary Files Are Excluded

*For any* diff containing a random mix of binary and text files, the set of `DiffFile` entries passed to the Analyzer SHALL contain no binary files — all binary entries are filtered out before analysis, without producing an error.

**Validates: Requirements 2.5**

---

### Property 4: Truncation Invariant

*For any* diff whose `totalChangedLines` exceeds 10,000, the resulting `ParsedDiff.totalChangedLines` SHALL be at most 10,000 and `ParsedDiff.truncated` SHALL be `true`.

**Validates: Requirements 2.3**

---

### Property 5: Finding Structural Validity

*For any* `AnalysisResult` produced by the Analyzer for a given `ParsedDiff`, every `Finding` SHALL satisfy all of the following simultaneously: `severity` is one of `critical | high | medium | low`; `category` is one of `bug | security | code-smell | performance`; `description` is a non-empty string; `filePath` exists in `ParsedDiff.files`; and `startLine` is a line number present in that file's `lines` array.

**Validates: Requirements 3.2, 3.3, 3.4**

---

### Property 6: Secret Values Not Echoed in Findings

*For any* diff line containing a synthetic secret string, the `description` and `remediation` fields of any `Finding` referencing that line SHALL NOT contain the literal secret value.

**Validates: Requirements 4.4**

---

### Property 7: Review Comment Format Completeness

*For any* `Finding`, the formatted Markdown comment body produced by the Poster's formatter SHALL contain the finding's category, severity, description, and remediation (when non-null).

**Validates: Requirements 5.2**

---

### Property 8: Summary Comment Count Accuracy

*For any* list of findings that pass the Poster's filter, the summary comment body SHALL contain the correct count of findings for each category and severity combination present in the list.

**Validates: Requirements 5.3**

---

### Property 9: Severity Filter Monotonicity

*For any* list of findings and any minimum severity threshold T, the set of findings returned by the Poster's filter with threshold T SHALL be a superset of the findings returned with any strictly higher threshold T'.

**Validates: Requirements 6.4**

---

### Property 10: Category Filter Correctness

*For any* list of findings and any `ReviewConfig` with a subset of categories enabled, every finding in the filtered output SHALL have a category that is enabled in the config, and no finding with a disabled category SHALL appear in the output.

**Validates: Requirements 6.3**

---

### Property 11: Glob Exclusion Filter Correctness

*For any* list of findings and any set of glob exclusion patterns, no finding whose `filePath` matches any of the patterns SHALL appear in the filtered output.

**Validates: Requirements 6.5**

---

### Property 12: Config Fallback on Invalid YAML

*For any* invalid YAML string passed to the config loader, the returned config SHALL be structurally equal to `DEFAULT_CONFIG` and the `configError` field SHALL be non-null.

**Validates: Requirements 6.6**

---

### Property 13: No Secrets in Log Entries

*For any* review pipeline execution where the VCS tokens and OpenAI API key are known values, no structured log entry emitted during that execution SHALL contain those literal token or key values.

**Validates: Requirements 7.4**

---

## Error Handling

| Failure Scenario | Behavior |
|---|---|
| Webhook signature invalid | Return HTTP 401, log with `repositoryId` and event type, drop event |
| Diff fetch fails (VCS API error) | Log failure with stage `diff-fetch`, mark job failed, no comments posted |
| Diff parse error | Log failure with stage `diff-parse`, mark job failed |
| Config YAML invalid | Fall back to `DEFAULT_CONFIG`, post warning comment on PR, continue review |
| OpenAI API unavailable | Retry up to 3× with exponential backoff (1s, 2s, 4s); on final failure log stage `analyze` and mark job failed |
| OpenAI returns malformed JSON | Log parse error, mark job failed with stage `analyze` |
| VCS comment post fails | Retry up to 3× per comment; on final failure log and continue to next comment |
| Missing required env var | Process exits at startup with descriptive error message |
| Diff exceeds 10,000 lines | Truncate to 10,000 lines, set `truncated: true`, post truncation notice as summary comment |

**Exponential backoff implementation**:

```typescript
async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 1000
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw new Error('unreachable');
}
```

---

## Testing Strategy

### Unit Tests (Vitest)

Unit tests cover specific examples, edge cases, and error conditions for each component in isolation. External dependencies (OpenAI API, VCS APIs) are mocked.

Key unit test areas:
- **Signature validation**: valid HMAC, invalid HMAC, missing header, empty body
- **Diff parser**: single-file diff, multi-file diff, binary file detection, truncation at 10,000 lines, empty diff
- **Config loader**: valid YAML, invalid YAML fallback, missing file fallback, unknown fields fallback
- **Poster filter**: severity threshold filtering, category filtering, glob exclusion patterns
- **Analyzer**: malformed OpenAI response handling, retry logic, secret redaction
- **Env validation**: missing required vars cause process exit

### Property-Based Tests (fast-check)

Property-based tests use [fast-check](https://fast-check.dev/) to verify universal properties across randomly generated inputs. Each test runs a minimum of 100 iterations.

**Feature: ai-code-review-assistant**

| Property | Test Description |
|---|---|
| Property 1 | Generate random payloads and secrets → sign correctly → assert accepted; tamper payload → assert HTTP 401 |
| Property 2 | Generate random valid unified diff strings → parse → serialize → parse again → assert structural equivalence |
| Property 3 | Generate diffs with random mix of binary and text files → assert no binary files reach the Analyzer |
| Property 4 | Generate diffs with random line counts > 10,000 → assert truncated ≤ 10,000 lines and `truncated === true` |
| Property 5 | Generate random mock Analyzer outputs → assert every Finding has valid severity, category, non-empty description, and references a real diff location |
| Property 6 | Generate mock diff lines with synthetic secret strings → assert finding descriptions never echo the secret value |
| Property 7 | Generate random Findings → assert formatted comment body contains category, severity, description, and remediation |
| Property 8 | Generate random finding lists → assert summary comment counts match actual grouped counts |
| Property 9 | Generate random finding lists and severity thresholds → assert filter output is monotonically non-decreasing as threshold lowers |
| Property 10 | Generate random finding lists and category configs → assert all output findings have enabled categories only |
| Property 11 | Generate random finding lists and glob patterns → assert no output finding's filePath matches any pattern |
| Property 12 | Generate random invalid YAML strings → assert config loader always returns `DEFAULT_CONFIG` with non-null `configError` |
| Property 13 | Run pipeline with known token values → assert no log entry contains those literal values |

**Tag format**: Each property test is tagged with a comment:
```typescript
// Feature: ai-code-review-assistant, Property 1: Diff parse round-trip
```

### Integration Tests

Integration tests verify end-to-end pipeline behavior using recorded VCS API fixtures (no live API calls):
- Full webhook → diff fetch → parse → analyze (mocked OpenAI) → post comments flow for GitHub
- Full webhook → diff fetch → parse → analyze (mocked OpenAI) → post comments flow for GitLab
- Webhook signature rejection (GitHub and GitLab)
- Truncation notice posted when diff exceeds 10,000 lines
- Config error warning comment posted on invalid `.kiro-review.yml`

### Secrets Safety in Tests

Test fixtures never contain real API keys or tokens. All test env vars use clearly fake placeholder values (e.g., `test-token-placeholder`). The `.env.example` is used as the reference for required variables in CI.

### Project Structure

```
src/
  webhooks/
    github.ts          # GitHub webhook route + signature validation
    gitlab.ts          # GitLab webhook route + token validation
    types.ts
  vcs/
    types.ts           # VcsAdapter interface
    github-adapter.ts
    gitlab-adapter.ts
  diff/
    parser.ts          # parse-diff wrapper
    serializer.ts      # serialize(ParsedDiff) → string
    types.ts
  config/
    env.ts             # Zod env schema + validation
    review-config.ts   # .kiro-review.yml loader
    types.ts
  analyzer/
    types.ts           # Analyzer interface + Finding types
    openai-analyzer.ts
    retry.ts           # withRetry utility
  poster/
    poster.ts
    formatter.ts       # Finding → Markdown comment body
    filter.ts          # severity + category + glob filtering
    types.ts
  logger/
    index.ts           # pino instance with redact config
  health/
    index.ts           # GET /health handler
  app.ts               # Express app setup
  server.ts            # Entry point, env validation, server start
tests/
  unit/
  property/
  integration/
.env.example
.gitignore             # includes .env
```
