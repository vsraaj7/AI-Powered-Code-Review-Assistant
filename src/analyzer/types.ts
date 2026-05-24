import type { ParsedDiff } from '../diff/types.js';
import type { ReviewConfig } from '../config/types.js';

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

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};
