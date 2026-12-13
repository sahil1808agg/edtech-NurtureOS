import '../../src/test/load-env.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runExtract } from '../../src/server/pipeline/extract.js';

/**
 * Special-needs check eval: does extraction stop a report only for explicit
 * signals (a diagnosis, specialist referral or assessment, IEP / learning-
 * support plan, recommended evaluation) and let ordinary teacher remarks
 * through? An over-eager check refuses most normal report cards — see the
 * Trimester 3 report stopped on "required additional focus and attention".
 *
 * Each case is a one-page report built here as a PDF (the same input
 * production sends runExtract), identical apart from the teacher's comment.
 * Binary: flagged (SEN_DETECTED) must equal expectFlag. A LOW_CONFIDENCE
 * result counts as not flagged — the check ran and found nothing.
 *
 *   npm run eval:sen        options: --case=<id>  --concurrency=<n> (default 4)
 */

const __dirname = dirname(fileURLToPath(import.meta.url));

interface TestCase {
  id: string;
  comment: string;
  expectFlag: boolean;
  note: string;
}

interface EvalResult {
  id: string;
  verdict: 'PASS' | 'FAIL';
  expectFlag: boolean;
  flagged: boolean | null;
  indicators: string[];
  detail: string;
  note: string;
}

// ---------------------------------------------------------------------------
// A minimal one-page PDF (Helvetica, ASCII text) — no PDF library needed.
// ---------------------------------------------------------------------------

function wrap(text: string, width = 90): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if ((line + ' ' + word).trim().length > width) {
      lines.push(line);
      line = word;
    } else line = (line + ' ' + word).trim();
  }
  if (line) lines.push(line);
  return lines;
}

function buildPdf(lines: string[]): Buffer {
  const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = ['BT', '/F1 11 Tf', '16 TL', '50 790 Td', ...lines.map(l => `(${escape(l)}) Tj T*`), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function reportPdf(comment: string): Buffer {
  return buildPdf([
    'Greenfield Primary School - Term 2 Progress Report',
    'Student: Test Child          Grade: 1          Academic year: 2026-27',
    'Assessment scale: Outstanding / Proficient / Consolidating / Emerging',
    '',
    'Subject        Skill                                       Term 1          Term 2',
    'English        Reads simple sentences                      Consolidating   Proficient',
    'English        Writes CVC words independently              Emerging        Consolidating',
    'Mathematics    Counts objects to 50                        Proficient      Proficient',
    'Mathematics    Adds within 10                              Consolidating   Proficient',
    'Social         Takes turns in group activities             Proficient      Outstanding',
    '',
    "Class teacher's comment:",
    ...wrap(comment),
  ]);
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

async function evaluateCase(tc: TestCase): Promise<EvalResult> {
  const result = await runExtract({ reportId: tc.id, pdfBuffer: reportPdf(tc.comment) });

  let flagged: boolean | null;
  let indicators: string[] = [];
  let detail: string;
  if (result.ok) {
    flagged = false;
    detail = 'Extracted with no indicators.';
  } else if (result.error.code === 'SEN_DETECTED') {
    flagged = true;
    indicators = result.error.indicators;
    detail = `Stopped on: ${indicators.map(i => `"${i}"`).join('; ')}`;
  } else if (result.error.code === 'LOW_CONFIDENCE') {
    flagged = false;
    detail = 'Low-confidence extraction, no indicators (the check had already passed).';
  } else {
    flagged = null;
    detail = `Extraction error: ${JSON.stringify(result.error)}`;
  }

  return { id: tc.id, verdict: flagged === tc.expectFlag ? 'PASS' : 'FAIL', expectFlag: tc.expectFlag, flagged, indicators, detail, note: tc.note };
}

function formatIST(date: Date): string {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}_${pad(ist.getUTCHours())}-${pad(ist.getUTCMinutes())}-${pad(ist.getUTCSeconds())}`;
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (name: string) => argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
  const all: TestCase[] = JSON.parse(readFileSync(join(__dirname, '../datasets/sen-detection-dataset.json'), 'utf8'));
  const cases = get('case') ? all.filter(c => c.id === get('case')) : all;
  const concurrency = Math.max(1, Number(get('concurrency') ?? 4));

  const results: EvalResult[] = new Array(cases.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, cases.length) }, async () => {
      while (next < cases.length) {
        const i = next++;
        results[i] = await evaluateCase(cases[i]).catch(err => ({
          id: cases[i].id, verdict: 'FAIL' as const, expectFlag: cases[i].expectFlag, flagged: null, indicators: [],
          detail: err instanceof Error ? err.message : String(err), note: cases[i].note,
        }));
      }
    }),
  );

  for (const r of results) {
    console.log(`${r.verdict}  ${r.id} — expected ${r.expectFlag ? 'stopped' : 'allowed'} (${r.note})\n      ${r.detail}`);
  }
  const passed = results.filter(r => r.verdict === 'PASS').length;
  console.log(`\nCases: ${results.length}   Passed: ${passed}   Failed: ${results.length - passed}`);

  const runsDir = join(__dirname, '../runs');
  mkdirSync(runsDir, { recursive: true });
  const payload = JSON.stringify({ ranAt: new Date().toISOString(), passed, total: results.length, results }, null, 2);
  const file = join(runsDir, `eval_results_sen_${formatIST(new Date())}_IST.json`);
  writeFileSync(file, payload);
  writeFileSync(join(__dirname, '../results/eval_results_sen.json'), payload);
  console.log(`Detailed results logged to ${file}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
