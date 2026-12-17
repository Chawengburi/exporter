// สร้างรายงาน markdown เทียบไฟล์ FoodStory ภาษาไทย vs อังกฤษ จากผลของ foodstory-all-reports-bilingual.ts (ออฟไลน์ ไม่ login)
//   node recon/foodstory-bilingual-report.ts <allDir> <out.md>
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseCsv } from '../src/core/csv.ts';
import { readWorkbook } from '../src/core/xlsx.ts';
import { REPORTS } from '../src/sites/foodstory/reports/index.ts';

const DIR = process.argv[2]!;
const OUT = process.argv[3]!;
type Row = { id: string; lang: 'th' | 'en'; status: string; total?: number; suggested?: string; file?: string; ms: number; note?: string; rangeProblem?: string | null; domHeader?: string[] };
const data = JSON.parse(readFileSync(path.join(DIR, 'results.json'), 'utf8')) as { range: string; results: Row[] };
const by = (id: string, lang: string) => data.results.find((r) => r.id === id && r.lang === lang);
const ids = [...new Set(data.results.filter((r) => r.id !== '_fatal').map((r) => r.id))];
const headerIdx = new Map(REPORTS.map((r) => [r.id, r.headerRowIndex]));
const labelOf = new Map(REPORTS.map((r) => [r.id, r.label]));
labelOf.set('salebychannel', 'ยอดขายแยกตามช่องทางการขาย');

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ⏎ ');
const num = (s: string): number | null => {
  const t = s.replace(/,/g, '').trim();
  return t !== '' && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};
const unwrap = (f: string) => /^="(.*)"$/.exec(f)?.[1] ?? f;

type Sheet = { name: string; rows: string[][] };
function load(file: string): Sheet[] {
  const p = path.join(DIR, file);
  if (file.endsWith('.csv')) return [{ name: '(csv)', rows: parseCsv(readFileSync(p, 'utf8')).map((r) => r.map(unwrap)) }];
  return readWorkbook(p).map((s) => ({ name: s.name, rows: s.rows.map((r) => [...r]) }));
}

type Cmp = {
  id: string; sheetsTh: string[]; sheetsEn: string[]; rowsTh: number; rowsEn: number; colsTh: number; colsEn: number;
  headerPairs: [string, string][]; metaDiffs: [string, string][]; cells: number; same: number; numDiff: number; textDiff: number;
  textPairs: Map<string, Map<string, number>>; numDiffSamples: string[]; orderOnly: boolean; beDates: number; beSample: string;
};

function compare(id: string, th: Sheet[], en: Sheet[]): Cmp {
  const c: Cmp = { id, sheetsTh: th.map((s) => s.name), sheetsEn: en.map((s) => s.name), rowsTh: 0, rowsEn: 0, colsTh: 0, colsEn: 0,
    headerPairs: [], metaDiffs: [], cells: 0, same: 0, numDiff: 0, textDiff: 0, textPairs: new Map(), numDiffSamples: [], orderOnly: false, beDates: 0, beSample: '' };
  const h = headerIdx.get(id) ?? 0;
  const sigs = (rows: string[][]) => rows.map((r) => r.map((x) => (num(x) !== null ? String(num(x)) : '_')).join(',')).sort();
  let allNumDiffAreOrder = true;
  for (let si = 0; si < Math.max(th.length, en.length); si++) {
    const a = th[si]?.rows ?? [], b = en[si]?.rows ?? [];
    if (si === 0) { c.rowsTh = Math.max(0, a.length - h - 1); c.rowsEn = Math.max(0, b.length - h - 1); c.colsTh = a[h]?.length ?? 0; c.colsEn = b[h]?.length ?? 0; }
    const cols = Math.max(a[h]?.length ?? 0, b[h]?.length ?? 0);
    if (si === 0) {
      for (let r = 0; r < h; r++) for (let k = 0; k < Math.max(a[r]?.length ?? 0, b[r]?.length ?? 0); k++) {
        const x = a[r]?.[k] ?? '', y = b[r]?.[k] ?? ''; if (x !== y && (x || y)) c.metaDiffs.push([x, y]);
      }
      for (let k = 0; k < cols; k++) c.headerPairs.push([a[h]?.[k] ?? '', b[h]?.[k] ?? '']);
    }
    // จับคู่แถว: ตามตำแหน่ง ยกเว้นลำดับแถวต่างกันแต่ชุดตัวเลขเท่ากัน → เรียงตามลายเซ็นตัวเลขก่อน (กันคู่ข้อความผิดจากลำดับแถว)
    const da = a.slice(h + 1), db = b.slice(h + 1);
    const sig = (r: string[]) => r.map((x) => (num(x) !== null ? String(num(x)) : '_')).join(',');
    const positionalSame = da.length === db.length && da.every((r, i) => sig(r) === sig(db[i]!));
    let pa = da, pb = db;
    if (!positionalSame && da.length === db.length && JSON.stringify(da.map(sig).sort()) === JSON.stringify(db.map(sig).sort())) {
      const order = (rows: string[][]) => rows.map((r, i) => ({ r, i, k: sig(r) })).sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : x.i - y.i)).map((x) => x.r);
      pa = order(da); pb = order(db);
      allNumDiffAreOrder = allNumDiffAreOrder && true;
      c.orderOnly = true;
    }
    const BE = /(\d{1,2}\/\d{1,2}\/)(25\d{2})/;
    for (let r = 0; r < Math.min(pa.length, pb.length); r++) {
      for (let k = 0; k < Math.max(pa[r]?.length ?? 0, pb[r]?.length ?? 0); k++) {
        const x = pa[r]?.[k] ?? '', y = pb[r]?.[k] ?? '';
        c.cells++;
        if (x === y) { c.same++; continue; }
        const nx = num(x), ny = num(y);
        const bx = BE.exec(x), by = BE.exec(y);
        if (bx && !by && y === x.replace(BE, (_m, d: string, yr: string) => `${d}${Number(yr) - 543}`)) {
          c.beDates++; if (!c.beSample) c.beSample = `${x} → ${y}`; continue;
        }
        if (nx !== null && ny !== null) {
          if (nx === ny) { c.same++; continue; }
          c.numDiff++;
          if (c.numDiffSamples.length < 3) c.numDiffSamples.push(`r${r}c${k}: ${x} ≠ ${y}`);
        } else {
          c.textDiff++;
          const m = c.textPairs.get(x) ?? new Map<string, number>();
          m.set(y, (m.get(y) ?? 0) + 1); c.textPairs.set(x, m);
        }
      }
    }
  }
  return c;
}

const cmps: Cmp[] = [];
const notCompared: string[] = [];
for (const id of ids) {
  const t = by(id, 'th'), e = by(id, 'en');
  if (t?.file && e?.file) {
    try { cmps.push(compare(id, load(t.file), load(e.file))); } catch (err) { notCompared.push(`${id}: อ่านไฟล์ไม่ได้ — ${String(err).slice(0, 100)}`); }
  } else notCompared.push(`${id}: th=${t?.status ?? '-'}${t?.total !== undefined ? `(${t.total})` : ''} en=${e?.status ?? '-'}${e?.total !== undefined ? `(${e.total})` : ''}${t?.note || e?.note ? ` — ${t?.note ?? ''} ${e?.note ?? ''}` : ''}`);
}

// ── เขียน markdown ──
const L: string[] = [];
const w = (s = '') => L.push(s);
const okBoth = cmps.length;
const failed = data.results.filter((r) => r.status === 'failed' && r.id !== '_fatal');
w('# FoodStory — เทียบ export ภาษาไทย (`/th/`) กับภาษาอังกฤษ (`/en/`)');
w();
w(`- วันที่ทดสอบ: 2026-11-25 · ช่วงข้อมูลที่ตั้งใน session: **${data.range}** · branch: Chaweng Buri Resort`);
w('- วิธี: login ด้วย 2captcha ครั้งเดียว แล้วเปิดหน้ารายงานเดียวกันทั้ง `/th/<report>` และ `/en/<report>` → Show N rows (ตัวเลือกสูงสุด) → Excel/ไอคอนดาวน์โหลด · เก็บไฟล์ดิบ + `suggestedFilename` ที่เว็บเสนอ');
w('- ไม่ผ่านด่านตรวจ `expectedColumns` ของ exporter (ไฟล์อังกฤษมี header ต่างจาก spec) — เทียบตำแหน่งเซลล์ต่อเซลล์แทน');
w('- ไม่ครอบคลุม: `reservation-report` (คนละ host `manage.foodstory.co`), `subtaxinvoice`/`salebyproductmonthly` (.xls เก่า exporter อ่านไม่ได้), `crm/question`, `goods-received` — ข้ามตามที่ exporter ข้ามอยู่แล้ว');
w();
w('## สรุป');
w();
w(`| รายการ | จำนวน |`); w('|---|---|');
w(`| รายงานที่ทดสอบ | ${ids.length} |`);
w(`| ได้ไฟล์ครบทั้งสองภาษาและเทียบได้ | ${okBoth} |`);
w(`| จำนวนแถว (ข้อมูล) ตรงกัน | ${cmps.filter((c) => c.rowsTh === c.rowsEn).length} / ${okBoth} |`);
w(`| จำนวนคอลัมน์ตรงกัน | ${cmps.filter((c) => c.colsTh === c.colsEn).length} / ${okBoth} |`);
w(`| ตัวเลขทุกเซลล์ตรงกัน (ไม่นับข้อความ) | ${cmps.filter((c) => c.numDiff === 0).length} / ${okBoth} |`);
w(`| วันที่ต่างปี (พ.ศ. ↔ ค.ศ.) | ${cmps.filter((c) => c.beDates > 0).length} / ${okBoth} (${cmps.filter((c) => c.beDates > 0).map((c) => c.id).join(', ') || '-'}) |`);
w(`| ข้อความในข้อมูลถูกแปลตามภาษา (มีเซลล์ข้อความต่างกัน) | ${cmps.filter((c) => c.textDiff > 0).length} / ${okBoth} |`);
w(`| ชื่อไฟล์ที่เว็บเสนอ ตรงกันทั้งสองภาษา | ${cmps.filter((c) => by(c.id, 'th')?.suggested === by(c.id, 'en')?.suggested).length} / ${okBoth} |`);
w(`| ชื่อชีตตรงกัน | ${cmps.filter((c) => JSON.stringify(c.sheetsTh) === JSON.stringify(c.sheetsEn)).length} / ${okBoth} |`);
w(`| ไม่ได้เทียบ (ว่าง / เกินเพดาน / ล้ม) | ${notCompared.length} |`);
w();
w('## 1. ผลเทียบรายรายงาน');
w();
w('`แถว` = แถวข้อมูลหลัง header (รวมแถวสรุปท้ายตารางถ้ามี) · `เลขต่าง` = เซลล์ตัวเลขที่ค่าไม่เท่ากัน · `ข้อความต่าง` = เซลล์ข้อความที่ต่าง (คาดว่าเป็นการแปล)');
w();
w('| report | แถว th/en | คอลัมน์ th/en | เซลล์เท่ากัน | เลขต่าง | ข้อความต่าง | หมายเหตุ |'); w('|---|---|---|---|---|---|---|');
for (const c of cmps) {
  const notes: string[] = [];
  if (c.rowsTh !== c.rowsEn) notes.push('⚠️ จำนวนแถวต่าง');
  if (c.colsTh !== c.colsEn) notes.push('⚠️ จำนวนคอลัมน์ต่าง');
  if (c.orderOnly) notes.push('**ลำดับแถวต่าง** (ชุดตัวเลขเท่ากัน — จัดคู่ตามค่าก่อนเทียบ)');
  if (c.numDiff > 0) notes.push(`⚠️ เลขต่างจริง ${c.numDiffSamples.join('; ')}`);
  if (c.beDates > 0) notes.push(`📅 **ปี พ.ศ. ในฉบับไทย ↔ ค.ศ. ในฉบับอังกฤษ ×${c.beDates}** (เช่น ${c.beSample})`);
  if (c.metaDiffs.length) notes.push(`แถวหัวไฟล์ต่าง ${c.metaDiffs.length} ช่อง`);
  w(`| \`${c.id}\` | ${c.rowsTh}/${c.rowsEn} | ${c.colsTh}/${c.colsEn} | ${c.same}/${c.cells} | ${c.numDiff} | ${c.textDiff} | ${esc(notes.join(' · ')) || '✅'} |`);
}
w();
w('### ไม่ได้เทียบ');
w();
if (notCompared.length) for (const n of notCompared) w(`- ${esc(n)}`); else w('- (ไม่มี)');
w();
w('## 2. ชื่อไฟล์');
w();
w('ชื่อที่เว็บเสนอตอนดาวน์โหลด (`suggestedFilename`) เทียบ th/en · **exporter ไม่ใช้ชื่อนี้** — มันเปลี่ยนเป็น `foodstory__<ช่วงข้อมูล>__<group>__<id>.xlsx` ซึ่งอิง id ของรายงาน จึง**เหมือนกันทั้งสองภาษาโดยโครงสร้าง**');
w();
w('| report | th | en | ตรงกัน | ชื่อชีต th | ชื่อชีต en | ชีตตรง |'); w('|---|---|---|---|---|---|---|');
for (const id of ids) {
  const t = by(id, 'th'), e = by(id, 'en');
  const c = cmps.find((x) => x.id === id);
  if (!t?.suggested && !e?.suggested) continue;
  w(`| \`${id}\` | ${esc(t?.suggested ?? '—')} | ${esc(e?.suggested ?? '—')} | ${t?.suggested === e?.suggested ? '✅' : '❌'} | ${esc(c?.sheetsTh.join(', ') ?? '—')} | ${esc(c?.sheetsEn.join(', ') ?? '—')} | ${c ? (JSON.stringify(c.sheetsTh) === JSON.stringify(c.sheetsEn) ? '✅' : '❌') : '—'} |`);
}
w();
w('## 3. Mapping ชื่อคอลัมน์ ไทย → อังกฤษ (รวมทุกรายงาน)');
w();
w('จับคู่ตามตำแหน่งคอลัมน์ในแถว header ของแต่ละรายงาน · คอลัมน์ที่ชื่อไทยเดียวกันแต่ได้ชื่ออังกฤษหลายแบบแสดงเป็นหลายแถว (ขึ้นกับรายงาน)');
w();
const global = new Map<string, Map<string, string[]>>();
for (const c of cmps) for (const [t, e] of c.headerPairs) {
  if (!t && !e) continue;
  const m = global.get(t) ?? new Map<string, string[]>(); const l = m.get(e) ?? []; l.push(c.id); m.set(e, l); global.set(t, m);
}
w('| ไทย | อังกฤษ | ใช้ใน (จำนวนรายงาน) |'); w('|---|---|---|');
for (const [t, m] of [...global.entries()].sort((x, y) => x[0].localeCompare(y[0], 'th'))) {
  for (const [e, rs] of m) w(`| ${esc(t) || '_(ว่าง)_'} | ${esc(e) || '_(ว่าง)_'} | ${rs.length} |`);
}
w();
w('## 4. Mapping ชื่อคอลัมน์รายรายงาน');
w();
for (const c of cmps) {
  w(`### \`${c.id}\` — ${labelOf.get(c.id) ?? ''}`);
  w();
  w(`ชีต: ${c.sheetsTh.map(esc).join(', ')} ↔ ${c.sheetsEn.map(esc).join(', ')} · header อยู่แถว ${(headerIdx.get(c.id) ?? 0)} (0-indexed)`);
  w();
  w('| # | ไทย | อังกฤษ |'); w('|---|---|---|');
  c.headerPairs.forEach(([t, e], i) => w(`| ${i} | ${esc(t)} | ${esc(e)}${t === e ? ' _(เหมือนกัน)_' : ''} |`));
  if (c.metaDiffs.length) { w(); w('แถวหัวไฟล์ที่ต่างกัน (ก่อน header):'); w(); for (const [t, e] of c.metaDiffs.slice(0, 12)) w(`- ${esc(t)} ↔ ${esc(e)}`); }
  if (c.textPairs.size) {
    w(); w('ค่าข้อความในข้อมูลที่ต่างกัน (ตัวอย่าง ไทย → อังกฤษ):'); w();
    let n = 0;
    for (const [t, m] of c.textPairs) { if (n++ >= 12) break; w(`- ${esc(t) || '_(ว่าง)_'} → ${[...m.entries()].map(([e, k]) => `${esc(e) || '_(ว่าง)_'}${k > 1 ? ` ×${k}` : ''}`).join(' / ')}`); }
  }
  w();
}

// รายงานที่ไม่มีไฟล์ให้เทียบ (ว่างแม้ขยายช่วง) แต่อ่านหัวตารางจากหน้าเว็บได้ — mapping จาก DOM (ไม่ใช่ไฟล์ xlsx)
const domOnly = ids.filter((id) => !cmps.some((c) => c.id === id)).filter((id) => by(id, 'th')?.domHeader?.length && by(id, 'en')?.domHeader?.length);
if (domOnly.length) {
  w('## 7. Mapping หัวตารางของรายงานที่ว่าง (อ่านจากหน้าเว็บ ไม่ใช่ไฟล์)');
  w();
  w('รายงานเหล่านี้ไม่มีข้อมูลในช่วงที่ทดสอบ (เว็บไม่สร้างไฟล์เมื่อว่าง) จึงเทียบจาก `<thead>` บนหน้าเว็บ — **หัวไฟล์ xlsx จริงอาจต่างจากหัวตารางบนหน้า** (เช่นคอลัมน์ที่ซ่อน/คำอธิบายเพิ่ม) ควรยืนยันอีกครั้งเมื่อมีข้อมูลจริง');
  w();
  for (const id of domOnly) {
    const a = by(id, 'th')!.domHeader!, b = by(id, 'en')!.domHeader!;
    w(`### \`${id}\` — ${labelOf.get(id) ?? ''}`); w();
    w(`จำนวนคอลัมน์ th/en: ${a.length}/${b.length}${a.length !== b.length ? ' ⚠️ ไม่เท่ากัน' : ''}`); w();
    w('| # | ไทย | อังกฤษ |'); w('|---|---|---|');
    for (let i = 0; i < Math.max(a.length, b.length); i++) w(`| ${i} | ${esc(a[i] ?? '')} | ${esc(b[i] ?? '')} |`);
    w();
  }
}
if (failed.length) {
  w('## 5. ที่ล้มระหว่างทดสอบ'); w();
  for (const f of failed) w(`- \`${f.id}\` (${f.lang}): ${esc(f.note ?? '')}`);
  w();
}
const rp = data.results.filter((r) => r.rangeProblem);
if (rp.length) { w('## 6. ช่วงวันที่ของ session ไม่ตรงบนบางหน้า'); w(); for (const r of rp) w(`- \`${r.id}\` (${r.lang}): ${esc(r.rangeProblem ?? '')}`); w(); }
writeFileSync(OUT, L.join('\n') + '\n');
console.log(`wrote ${OUT} — compared ${okBoth}, notCompared ${notCompared.length}, failed ${failed.length}`);
