/**
 * The one place that writes and checks SQL for the LanceDB filter
 * (docs/tasks/88).
 *
 * SQL reads AND before OR, so a clause with a bare OR cancels the case filter
 * beside it. Brackets around each clause stop that, but only when the clause
 * cannot close them itself: `1=1) OR (case_id = 'B'` can. So a clause is checked
 * first, and then put in brackets.
 */

/** Columns of the chunk table that hold a number. All others hold text. */
const NUMBER_COLUMNS = new Set([
  'page_number', 'chunk_index', 'volume_number', 'start_line', 'end_line', 'readiness_score',
]);

/** Columns to name when a caller's clause fails. */
const FILTER_COLUMNS = [
  'document_id', 'page_number', 'chunk_index', 'case_id', 'case_number', 'filing_id', 'filing_type',
  'document_type', 'volume_number', 'is_exhibit', 'record_status', 'block_type', 'heading_path',
  'speakers', 'start_line', 'end_line', 'readiness_score', 'text',
];

/** A text value as SQL. LanceDB has no backslash escape: a quote is doubled. */
export function sqlText(value: unknown): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Text values as the inside of an `IN (…)`. */
export function sqlTextList(values: readonly unknown[]): string {
  return values.map(sqlText).join(', ');
}

/**
 * A value as SQL for this column, or `null` when a number column gets text.
 * LanceDB refuses `page_number = '3'` and `case_number = 3` alike.
 */
export function sqlValueFor(column: string, value: string): string | null {
  if (!NUMBER_COLUMNS.has(column)) return sqlText(value);
  return /^-?\d+(\.\d+)?$/.test(value) ? value : null;
}

export function invalidFilterError(reason: string): Error {
  const err: any = new Error(
    `A filter clause is not valid: ${reason}. Columns: ${FILTER_COLUMNS.join(', ')}. Put single ` +
    "quotes around text and none around numbers, for example document_id = '<id>' or " +
    'page_number IN (2, 3).',
  );
  err.code = 'INVALID_PARAMS';
  return err;
}

/** Why this clause could change the filter around it, or `null` when it cannot. */
function clauseProblem(clause: string): string | null {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < clause.length; i++) {
    const c = clause[i];
    if (quote) {
      if (c === quote) quote = ''; // a doubled quote closes and opens again
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === ';') return '";" is not allowed';
    else if (clause.startsWith('--', i) || clause.startsWith('/*', i)) return 'a comment is not allowed';
    else if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return 'a ")" has no "(" before it';
  }
  if (quote) return 'a quote is not closed';
  return depth > 0 ? 'a "(" is not closed' : null;
}

/** Check each clause and put it in brackets. Throws `INVALID_PARAMS`. */
export function guardClauses(clauses: unknown): string[] {
  if (!Array.isArray(clauses)) return [];
  return clauses
    .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    .map((c) => {
      const problem = clauseProblem(c);
      if (problem) throw invalidFilterError(problem);
      return `(${c})`;
    });
}

/** LanceDB's own refusal of a caller's clause, as an error the caller can act on. */
export function asFilterError(error: unknown, filter?: Record<string, any>): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (!filter?._rawWhere?.length) return error;
  const unknownColumn = /No field named "?([A-Za-z_][\w.]*)/.exec(message)?.[1];
  if (unknownColumn) return invalidFilterError(`there is no column "${unknownColumn}"`);
  return /filter expression|parsing statement/i.test(message)
    ? invalidFilterError('the database cannot read it')
    : error;
}

/** The scope a caller asked for, to compare with the rows that came back. */
export interface RowScope {
  /** Empty = every case. */
  caseIds: string[];
  documentId?: string;
  pages?: number[];
  recordStatus?: string;
}

/**
 * Drop rows outside the scope. Our bracket check can differ from LanceDB's own
 * parser, so the rows are checked too. Use it on the rows to return, never
 * inside a paged read: a shorter page would look like the end of the table.
 */
export function keepInScope<T extends {
  metadata: { caseId?: string; documentId?: string; pageNumber?: number; recordStatus?: string };
}>(
  rows: T[],
  scope: RowScope,
): { rows: T[]; dropped: number } {
  const inScope = rows.filter(({ metadata: m }) =>
    (scope.caseIds.length === 0 || m.caseId === undefined || scope.caseIds.includes(m.caseId)) &&
    (!scope.documentId || m.documentId === scope.documentId) &&
    (!scope.pages || scope.pages.includes(m.pageNumber ?? NaN)) &&
    ((scope.recordStatus !== 'filed' && scope.recordStatus !== 'draft') ||
      m.recordStatus === scope.recordStatus));
  return { rows: inScope, dropped: rows.length - inScope.length };
}

export function outOfScopeWarning(dropped: number): string {
  return (
    `${dropped} rows were outside the scope you asked for (case, document, page or draft ` +
    'status), and were left out. Check `whereClauses` before you rely on this answer.'
  );
}
