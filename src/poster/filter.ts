import { type Finding, SEVERITY_ORDER } from '../analyzer/types.js';
import type { ReviewConfig } from '../config/types.js';
import micromatch from 'micromatch';

/**
 * Filters findings based on the review configuration:
 * 1. Removes findings whose category is disabled in config.categories
 * 2. Removes findings below the configured minimumSeverity threshold
 * 3. Removes findings whose filePath matches any of the configured excludePatterns
 */
export function filterFindings(findings: Finding[], config: ReviewConfig): Finding[] {
  return findings.filter((finding) => {
    // 1. Filter by category — skip if the category is explicitly disabled
    if (config.categories[finding.category] === false) {
      return false;
    }

    // 2. Filter by minimum severity — skip if below the threshold
    if (SEVERITY_ORDER[finding.severity] < SEVERITY_ORDER[config.minimumSeverity]) {
      return false;
    }

    // 3. Filter by exclude patterns — skip if filePath matches any glob pattern
    if (
      config.excludePatterns.length > 0 &&
      micromatch.isMatch(finding.filePath, config.excludePatterns)
    ) {
      return false;
    }

    return true;
  });
}
