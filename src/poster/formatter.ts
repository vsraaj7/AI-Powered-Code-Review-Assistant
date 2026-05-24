import type { Finding } from '../analyzer/types.js';

/**
 * Formats a Finding as a Markdown comment body.
 *
 * Format:
 * **[{SEVERITY}] {CATEGORY}: {title}**
 *
 * {description}
 *
 * 💡 **Suggested fix:** {remediation}   ← omitted when remediation is null
 */
export function formatFinding(finding: Finding): string {
  const header = `**[${finding.severity.toUpperCase()}] ${finding.category}: ${finding.title}**`;

  const parts: string[] = [header, '', finding.description];

  if (finding.remediation !== null) {
    parts.push('', `💡 **Suggested fix:** ${finding.remediation}`);
  }

  return parts.join('\n');
}
