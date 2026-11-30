import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Guard: the exporter speaks English. No source line may carry Thai in CODE (messages, labels, errors); Thai is allowed in comments, and in code only where it
// is the TEXT OF ANOTHER SYSTEM that has to match exactly (a button label on FoodStory's site, a column header of its files) or the LEGACY wording of old data
// that must still be recognised. Those places say so on the line: `site-text` / `legacy-text` (a trailing comment or an inline /* */), or sit between
// `site-text-begin` and `site-text-end`. Translating such a line would break the matching it exists for.

const THAI = /[฀-๿]/;
const MARK = /site-text|legacy-text/;

/** The part of each line that is code: comments and the Thai inside them removed, strings kept. Handles // and block comments, ' " ` strings and nested ${...} templates. */
export function findThaiInCode(source: string): { line: number; text: string }[] {
  const found: { line: number; text: string }[] = [];
  type Mode = 'code' | 'single' | 'double' | 'template' | 'block';
  const stack: Mode[] = ['code'];
  let region = false; // between site-text-begin and site-text-end
  const lines = source.split('\n');
  lines.forEach((raw, idx) => {
    if (raw.includes('site-text-begin')) region = true;
    let code = '';
    let i = 0;
    while (i < raw.length) {
      const mode = stack[stack.length - 1]!;
      const c = raw[i]!;
      const n = raw[i + 1];
      if (mode === 'block') {
        if (c === '*' && n === '/') { stack.pop(); i += 2; } else i++;
      } else if (mode === 'single' || mode === 'double') {
        code += c;
        if (c === '\\') { code += n ?? ''; i += 2; continue; }
        if ((mode === 'single' && c === "'") || (mode === 'double' && c === '"')) stack.pop();
        i++;
      } else if (mode === 'template') {
        code += c;
        if (c === '\\') { code += n ?? ''; i += 2; continue; }
        if (c === '`') stack.pop();
        else if (c === '$' && n === '{') { code += '{'; stack.push('code'); i += 2; continue; }
        i++;
      } else {
        // code
        if (c === '/' && n === '/') break; // the rest of the line is a comment
        if (c === '/' && n === '*') { stack.push('block'); i += 2; continue; }
        if (c === "'") stack.push('single');
        else if (c === '"') stack.push('double');
        else if (c === '`') stack.push('template');
        else if (c === '}' && stack.length > 1 && stack[stack.length - 2] === 'template') { stack.pop(); code += c; i++; continue; }
        code += c;
        i++;
      }
    }
    // a ' or " string cannot run over the end of a line, so a stray quote (in a regex, say) must not corrupt the lines after it; only templates and block comments can
    while (stack[stack.length - 1] === 'single' || stack[stack.length - 1] === 'double') stack.pop();
    if (THAI.test(code) && !region && !MARK.test(raw)) found.push({ line: idx + 1, text: raw.trim().slice(0, 140) });
    if (raw.includes('site-text-end')) region = false;
  });
  return found;
}

test('the scanner: Thai in code is found; Thai in comments is not', () => {
  const src = [
    "const a = 'ภาษาไทย';", // 1 code
    "const b = 1; // ภาษาไทยในคอมเมนต์", // 2 trailing comment
    '// ทั้งบรรทัดเป็นคอมเมนต์', // 3
    '/** JSDoc ภาษาไทย',
    ' * ต่อเนื่อง',
    ' */',
    'const c = `x ${cond ? `ไทย` : "ok"} y`;', // 7 nested template, Thai in code
    "const d = 'https://example.com/' + 'ok'; // url in a string is not a comment",
    "const e = 'https://example.com/ไทย';", // 9 Thai after `//` inside a string is still code
    "const f = 1; /* ไทย */ const g = 2;", // 10 inline block comment
  ].join('\n');
  assert.deepEqual(findThaiInCode(src).map((x) => x.line), [1, 7, 9]);
});

test('the scanner: site-text and legacy-text mark Thai that must stay; begin/end covers a block', () => {
  const src = [
    "const label = 'การจองโต๊ะ'; // site-text: the sidebar link",
    "click({ name: 'ตกลง' /* site-text: a button */ });",
    "const old = 'ล้มทั้งรอบ'; // legacy-text: written by older runs",
    "const cols = [ // site-text-begin: column headers",
    "  'วันที่', 'ยอดรวม',",
    "]; // site-text-end",
    "const bad = 'ไทย';", // 7
  ].join('\n');
  assert.deepEqual(findThaiInCode(src).map((x) => x.line), [7]);
});

test('English only: no Thai in the code of src/ (only comments, site-text and legacy-text may carry Thai)', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.ts')) files.push(full);
    }
  };
  walk(root);
  const violations = files.flatMap((f) => findThaiInCode(readFileSync(f, 'utf8')).map((v) => `${path.relative(root, f)}:${v.line}: ${v.text}`));
  assert.deepEqual(violations, [], `Thai found in code — translate it, or mark it site-text / legacy-text if it is another system's text:\n${violations.join('\n')}`);
});
