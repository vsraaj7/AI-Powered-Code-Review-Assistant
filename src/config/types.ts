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
