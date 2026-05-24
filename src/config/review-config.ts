import { load } from 'js-yaml';
import { ReviewConfig, DEFAULT_CONFIG } from './types.js';

const VALID_TOP_LEVEL_KEYS = new Set(['categories', 'minimumSeverity', 'excludePatterns']);
const VALID_SEVERITY_VALUES = new Set<string>(['critical', 'high', 'medium', 'low']);
const VALID_CATEGORY_KEYS = new Set(['bug', 'security', 'code-smell', 'performance']);

export function loadReviewConfig(rawYaml: string | null): {
  config: ReviewConfig;
  configError: string | null;
} {
  if (rawYaml === null) {
    return { config: DEFAULT_CONFIG, configError: null };
  }

  let parsed: unknown;
  try {
    parsed = load(rawYaml);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { config: DEFAULT_CONFIG, configError: `Invalid YAML: ${message}` };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { config: DEFAULT_CONFIG, configError: 'Config must be a YAML object' };
  }

  const obj = parsed as Record<string, unknown>;

  // Check for unrecognized top-level keys
  const unrecognized = Object.keys(obj).filter((key) => !VALID_TOP_LEVEL_KEYS.has(key));
  if (unrecognized.length > 0) {
    return {
      config: DEFAULT_CONFIG,
      configError: `Unrecognized fields: ${unrecognized.join(', ')}`,
    };
  }

  // Validate `categories` if present
  if ('categories' in obj) {
    const categories = obj['categories'];
    if (typeof categories !== 'object' || categories === null || Array.isArray(categories)) {
      return { config: DEFAULT_CONFIG, configError: 'Config must be a YAML object' };
    }
    const catObj = categories as Record<string, unknown>;
    for (const key of VALID_CATEGORY_KEYS) {
      if (key in catObj && typeof catObj[key] !== 'boolean') {
        return {
          config: DEFAULT_CONFIG,
          configError: `Config must be a YAML object`,
        };
      }
    }
    // Check for unrecognized category keys
    const unrecognizedCatKeys = Object.keys(catObj).filter(
      (key) => !VALID_CATEGORY_KEYS.has(key),
    );
    if (unrecognizedCatKeys.length > 0) {
      return {
        config: DEFAULT_CONFIG,
        configError: `Unrecognized fields: ${unrecognizedCatKeys.join(', ')}`,
      };
    }
  }

  // Validate `minimumSeverity` if present
  if ('minimumSeverity' in obj) {
    const sev = obj['minimumSeverity'];
    if (typeof sev !== 'string' || !VALID_SEVERITY_VALUES.has(sev)) {
      return { config: DEFAULT_CONFIG, configError: 'Config must be a YAML object' };
    }
  }

  // Validate `excludePatterns` if present
  if ('excludePatterns' in obj) {
    const patterns = obj['excludePatterns'];
    if (!Array.isArray(patterns) || patterns.some((p) => typeof p !== 'string')) {
      return { config: DEFAULT_CONFIG, configError: 'Config must be a YAML object' };
    }
  }

  // Merge valid fields with DEFAULT_CONFIG
  const mergedConfig: ReviewConfig = {
    categories: {
      ...DEFAULT_CONFIG.categories,
      ...((obj['categories'] as Partial<ReviewConfig['categories']>) ?? {}),
    },
    minimumSeverity:
      (obj['minimumSeverity'] as ReviewConfig['minimumSeverity']) ??
      DEFAULT_CONFIG.minimumSeverity,
    excludePatterns:
      (obj['excludePatterns'] as string[]) ?? DEFAULT_CONFIG.excludePatterns,
  };

  return { config: mergedConfig, configError: null };
}
