import type { ChildContext } from './chat-orchestrator.js';
import type { ReportForAgent } from '../db/findings.js';
import { FINDING_AREA_LABEL, isFindingArea } from '../../lib/finding-areas.js';
import { renderPromptTemplate } from './load-template.js';

/**
 * The report agent: answers a parent's questions about their child's latest
 * school report and changes its findings when asked. Grounded on the whole
 * report (db/findings.ts getReportForAgent): the findings the parent sees,
 * each with the teacher's quote that backs it; excluded findings, so they
 * can be restored; the teacher's comments; the grades as printed, by subject
 * and term; and the report's id for a re-analysis. A finding that the
 * teacher's comments contradict, or that the parent marked "doesn't match",
 * is left out, as it is everywhere the parent looks. `statusNote` covers the
 * "not there yet" case (chat/report-status.ts).
 *
 * Wording lives in templates/chat-report-agent.md, not here — open that
 * file to review or edit what's actually sent to the model. See
 * docs/specs/08-orchestrator-chat.md.
 */

function buildStatusBlock(statusNote: string | null): string {
  if (!statusNote) return '';
  return `\nSTATUS NOTE — there is nothing to ground a reports/findings answer on yet: ${statusNote}\nSay this plainly rather than guessing or inventing findings.\n`;
}

const area = (a: string | null) => (a && isFindingArea(a) ? FINDING_AREA_LABEL[a] : 'Other');
const kind = (k: 'strength' | 'growth') => (k === 'strength' ? 'Strength' : 'Still developing');
const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Cap on grade rows, so a very long report doesn't crowd out the rest of the prompt. */
const MAX_GRADE_ROWS = 200;

function buildReportBlock(report: ReportForAgent | null): string {
  if (!report) return '(no report analysed yet)';

  const findings = report.active.length
    ? report.active.map(f => `- [${f.id}] ${kind(f.kind)} · ${area(f.area)}: ${f.statement}${f.quote ? `\n    Teacher: "${f.quote}"` : ''}`).join('\n')
    : '(none)';
  const excluded = report.excluded.length
    ? report.excluded.map(f => `- [${f.id}] ${kind(f.kind)} · ${area(f.area)}: ${f.statement}`).join('\n')
    : '(none)';
  const comments = report.comments.length ? report.comments.map(c => `- [${c.subject ?? 'General'}] ${c.text}`).join('\n') : '(none)';

  const bySubject = new Map<string, string[]>();
  for (const g of report.grades.slice(0, MAX_GRADE_ROWS)) {
    const terms = g.terms.map(t => `${t.label ?? `term ${t.term}`}: ${t.value ?? '—'}`).join(', ');
    bySubject.set(g.subject, [...(bySubject.get(g.subject) ?? []), `  - ${g.label} — ${terms}`]);
  }
  const grades = bySubject.size ? [...bySubject].map(([s, rows]) => `${s}\n${rows.join('\n')}`).join('\n') : '(none)';
  const more = report.grades.length > MAX_GRADE_ROWS ? `\n(${report.grades.length - MAX_GRADE_ROWS} more rows not shown)` : '';

  return [
    `Report analysed ${day(report.analysedAt)}${report.termLabel ? ` (${report.termLabel})` : ''}. Report id for request_report_reanalysis: ${report.reportId}`,
    '',
    'FINDINGS (what the parent sees):',
    findings,
    '',
    'EXCLUDED FINDINGS (hidden from the parent; can be restored):',
    excluded,
    '',
    "TEACHER'S COMMENTS:",
    comments,
    '',
    'GRADES (as printed, by subject; the later term is the more recent):',
    grades + more,
  ].join('\n');
}

export function buildReportAgentSystemPrompt(ctx: ChildContext, statusNote: string | null, report: ReportForAgent | null): string {
  return renderPromptTemplate('chat-report-agent', {
    childName: ctx.childName,
    aboutChild: ctx.aboutChild,
    statusBlock: buildStatusBlock(statusNote),
    report: buildReportBlock(report),
  });
}
