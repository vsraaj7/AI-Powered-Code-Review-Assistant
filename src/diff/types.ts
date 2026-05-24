export type ChangeType = 'add' | 'del' | 'normal';

export interface DiffLine {
  type: ChangeType;
  content: string;       // line content without the leading +/-/ 
  lineNumber: number;    // line number in the new file (0 for deletions)
  oldLineNumber: number; // line number in the old file (0 for additions)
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
