let conflictReports = 0

/** Counts every changed-on-disk / refused-save conflict report, repeats included. */
export function noteEditorConflictReport(): void {
  conflictReports += 1
}

/** A slow disk read compares this before and after to tell whether a newer report overtook it. */
export function editorConflictReportCount(): number {
  return conflictReports
}
