/**
 * @jest-environment node
 *
 * Server code must load the pdfjs *legacy* build. The main build calls
 * Promise.try (Node 24+); the Docker image runs Node 22, so the main build
 * failed there while working on newer local Node (task 61, 2026-12-14).
 */
import fs from 'fs';
import path from 'path';

const ROOTS = ['src/lib', 'src/services', 'src/app/api'].map((d) => path.join(process.cwd(), d));
const MAIN_BUILD = /(?:import\(\s*|from\s+|require\(\s*)['"]pdfjs-dist(?:\/build\/pdf(?:\.min)?\.mjs)?['"]/;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== '__mocks__') walk(p, out); }
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('server-side pdfjs import', () => {
  it('uses pdfjs-dist/legacy/build/pdf.mjs, never the main build', () => {
    const offenders = ROOTS.flatMap((r) => walk(r))
      .filter((f) => MAIN_BUILD.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(process.cwd(), f));
    expect(offenders).toEqual([]);
  });
});
