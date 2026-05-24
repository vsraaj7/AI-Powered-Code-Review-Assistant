import type { ParsedDiff, DiffFile, DiffLine } from './types.js';

/**
 * Reconstructs a unified diff string from a structured ParsedDiff representation.
 *
 * The output is a valid unified diff that, when parsed again with parseDiffString,
 * yields a structurally equivalent ParsedDiff (same files, same line counts, same
 * change types for each line).
 *
 * For simplicity, all lines in a file are emitted as a single hunk.
 */
export function serialize(parsed: ParsedDiff): string {
  const parts: string[] = [];

  for (const file of parsed.files) {
    parts.push(serializeFile(file));
  }

  return parts.join('');
}

function serializeFile(file: DiffFile): string {
  const lines: string[] = [];

  // File headers
  lines.push(`--- a/${file.path}\n`);
  lines.push(`+++ b/${file.path}\n`);

  if (file.lines.length === 0) {
    // Empty file: emit a single empty hunk
    lines.push(`@@ -0,0 +0,0 @@\n`);
    return lines.join('');
  }

  // Calculate hunk header values treating all lines as a single hunk
  const hunkHeader = buildHunkHeader(file.lines);
  lines.push(hunkHeader);

  // Emit each line with the appropriate prefix
  for (const line of file.lines) {
    const prefix = linePrefix(line);
    lines.push(`${prefix}${line.content}\n`);
  }

  return lines.join('');
}

/**
 * Builds the @@ -oldStart,oldCount +newStart,newCount @@ hunk header
 * for a set of lines treated as a single hunk.
 */
function buildHunkHeader(lines: DiffLine[]): string {
  // oldCount: del + normal lines
  const oldCount = lines.filter(l => l.type === 'del' || l.type === 'normal').length;
  // newCount: add + normal lines
  const newCount = lines.filter(l => l.type === 'add' || l.type === 'normal').length;

  // oldStart: first oldLineNumber among del/normal lines; use 1 if all are additions
  const oldStartLine = lines.find(l => l.type === 'del' || l.type === 'normal');
  const oldStart = oldStartLine ? oldStartLine.oldLineNumber : 1;

  // newStart: first lineNumber among add/normal lines; use 1 if all are deletions
  const newStartLine = lines.find(l => l.type === 'add' || l.type === 'normal');
  const newStart = newStartLine ? newStartLine.lineNumber : 1;

  return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`;
}

/**
 * Returns the unified diff prefix character for a given line type.
 */
function linePrefix(line: DiffLine): string {
  switch (line.type) {
    case 'add':    return '+';
    case 'del':    return '-';
    case 'normal': return ' ';
  }
}
