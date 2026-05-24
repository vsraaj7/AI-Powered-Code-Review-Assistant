import parseDiff from 'parse-diff';
import type { DiffFile, DiffLine, ParsedDiff, ChangeType } from './types.js';

const MAX_CHANGED_LINES = 10_000;

export function parseDiffString(rawDiff: string): ParsedDiff {
  const rawFiles = parseDiff(rawDiff);

  const files: DiffFile[] = [];
  let totalChangedLines = 0;
  let truncated = false;

  for (const rawFile of rawFiles) {
    // Determine the file path: use `to` unless it's /dev/null (deletion), then use `from`
    const path =
      rawFile.to && rawFile.to !== '/dev/null'
        ? rawFile.to
        : (rawFile.from ?? '');

    // Detect binary files: parse-diff doesn't expose isBinary directly,
    // but we can detect it by checking if the raw diff content contains "Binary files"
    const isBinary = rawDiff.includes(`Binary files`) && isBinaryFile(rawDiff, rawFile.from, rawFile.to);

    // Exclude binary files from analysis
    if (isBinary) {
      continue;
    }

    const lines: DiffLine[] = [];

    for (const chunk of rawFile.chunks) {
      for (const change of chunk.changes) {
        const type: ChangeType = change.type;

        // Strip the leading +, -, or space character from content
        const content = change.content.slice(1);

        let lineNumber: number;
        let oldLineNumber: number;

        if (change.type === 'add') {
          lineNumber = change.ln;
          oldLineNumber = 0;
        } else if (change.type === 'del') {
          lineNumber = 0;
          oldLineNumber = change.ln;
        } else {
          // normal
          lineNumber = change.ln2;
          oldLineNumber = change.ln1;
        }

        // Check truncation limit before adding changed lines
        if (change.type === 'add' || change.type === 'del') {
          if (totalChangedLines >= MAX_CHANGED_LINES) {
            truncated = true;
            break;
          }
          totalChangedLines++;
        }

        lines.push({ type, content, lineNumber, oldLineNumber });
      }

      // Break out of chunks loop if truncated
      if (truncated) {
        break;
      }
    }

    files.push({ path, isBinary: false, lines });

    // Break out of files loop if truncated
    if (truncated) {
      break;
    }
  }

  return { files, totalChangedLines, truncated };
}

/**
 * Checks whether a specific file in the raw diff is binary.
 * Looks for "Binary files <from> and <to> differ" pattern.
 */
function isBinaryFile(
  rawDiff: string,
  from: string | undefined,
  to: string | undefined
): boolean {
  const lines = rawDiff.split('\n');
  for (const line of lines) {
    if (!line.startsWith('Binary files')) continue;
    // Match patterns like:
    //   Binary files a/path and b/path differ
    //   Binary files /dev/null and b/path differ
    if (from && line.includes(from)) return true;
    if (to && line.includes(to)) return true;
  }
  return false;
}
