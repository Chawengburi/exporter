import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { addDaysISO, type RunKind } from './order.ts';
import { supersededPath, type SiteId } from './placement.ts';

/**
 * `_manifest.json` ของโฟลเดอร์รอบ — ที่มาของ**ไฟล์ดิบ**ทุกไฟล์ในโฟลเดอร์ (ADR-0007) รูปเดียวกันทุก Site
 *
 * ขาอัปโหลดอ่านไฟล์นี้อย่างเดียวก็ส่งได้ ไม่ต้องเปิดไฟล์ข้อมูล: รายงานไหน ตระกูลอะไร ช่วงวันของข้อมูล / เวลาที่ถ่าย, sha256 ตอนดาวน์โหลด
 * (ไบต์ต้องตรงกันตอนส่ง), จำนวนแถว ชื่อชีต และหน้าเว็บต้นทาง · ออกแบบให้ทุก Site ใช้รูปเดียวกัน — HotelTime ใช้ตั้งแต่ใบ 02 ส่วน FoodStory
 * ยังเขียน `_manifest.json` รูปเดิมของตัวเองจนกว่าจะย้ายมาในใบ 06 (ทั้งสองอยู่คนละโฟลเดอร์ของ Site ไม่ชนกัน)
 */

/** รายงานตามวัน / รายงาน snapshot (ADR-0008 · CONTEXT.md) */
export type ReportFamily = 'per-day' | 'picture';

export type RawFileEntry = {
  /** ชื่อไฟล์ในโฟลเดอร์รอบ — ชื่อเดียวกับที่ส่งต่อ */
  readonly file: string;
  readonly site: SiteId;
  readonly report: string;
  readonly label: string;
  readonly family: ReportFamily;
  readonly runKind: RunKind;
  /** ช่วงวันของข้อมูลที่ไฟล์ครอบ (ISO date) — รายงาน snapshot คือช่วงที่ snapshot นั้นสรุป เช่น ต้นเดือนถึงวันนี้ หรือวันปฏิบัติการ */
  readonly range: { readonly from: string; readonly to: string };
  /** ช่วงที่ขอ — มีเฉพาะเมื่อเว็บให้สั้นกว่าที่ขอ (`range` คือช่วงที่ได้) เช่น SARA ช่วงข้ามปี */
  readonly requestedRange?: { readonly from: string; readonly to: string };
  /** ช่วงวันที่ที่พบจริงในไฟล์ · null = รายงานที่ไม่มีคอลัมน์วันที่ให้วัด */
  readonly actualRange: { readonly from: string; readonly to: string } | null;
  /** เวลาที่ได้ไฟล์มา เวลาไทยแบบ ISO มี offset (`2026-10-13T12:00:05+07:00`) — เวลาที่ถ่ายของรายงาน snapshot */
  readonly takenAt: string;
  /** จำนวนแถวของไฟล์นี้ · ไม่มี = ไม่รู้รายไฟล์ (FoodStory ที่ผ่าเป็นหลายส่วน รู้แค่ยอดรวม) */
  readonly rows?: number;
  /** ทุกชีตตามลำดับแท็บ */
  readonly sheets: readonly string[];
  readonly bytes: number;
  /** sha256 ของไบต์ที่ดาวน์โหลดมา ก่อนแตะอะไรทั้งสิ้น */
  readonly sha256: string;
  /** หน้าเว็บต้นทาง */
  readonly source: string;
  /** ชื่อไฟล์ที่ Site เสนอตอนดาวน์โหลด (หลักฐานที่มา — Site อาจใช้ชื่อเดียวกันข้ามรายงาน) */
  readonly sourceName?: string;
  /** ยังไม่เคยเห็นไฟล์จริงของรายงานนี้มาก่อน จึงไม่ได้ตรวจหัวตาราง — คนอ่านต้องดูหัวตารางเองก่อนใช้ · ไม่มี = ตรวจตามปกติ */
  readonly headerUnconfirmed?: true;
  /** คอลัมน์ที่ใช้กรองวันที่ และคำอธิบายแกนวันที่ของตัวกรอง */
  readonly filterColumn: string;
  readonly filterNote: string;
  /** ระยะที่ baseline รอบนี้ตั้งใจครอบคลุม (เฉพาะ baseline) */
  readonly baselineIntervalDays?: number;
  /** `scrape` = ไฟล์ที่ exporter เขียนเองจากตารางบนหน้าเว็บ (หน้าไม่มีปุ่ม export — ADR-0012) ไม่ใช่ไบต์ที่ Site ให้มา · ไม่มี = ไฟล์ที่ Site ให้ */
  readonly provenance?: 'scrape';
  /** **snapshot ปิดงวด** — snapshot ของงวด (เดือน/ปี) ที่จบแล้วทั้งงวด (ใบ 05) · ไม่มี = ไม่ใช่ */
  readonly periodClose?: true;
  /**
   * รายงานนี้ไม่ส่ง uploader ทุกรอบ (ADR-0015 — รายงานล่วงหน้า) · ค่าคงที่ของรายงาน คัดลอกจาก `Report.neverUpload` ตอนเขียน manifest ·
   * `uploadPolicyFor` และ `selectPendingFiles` อ่านธงนี้ จึงไม่มีกรณีพิเศษต่อรายงานในสคริปต์อัปโหลด
   */
  readonly neverUpload?: true;
  /**
   * ผลส่งเข้า uploader สำเร็จ (รวม `duplicate:true`) — ไม่มี = ยังไม่เคยส่งสำเร็จ ขาอัปโหลดใช้ตัดสินว่าจะข้ามไฟล์นี้
   * ในรอบถัดไปไหม (ticket 01 ของ `exporter-upload-to-uploader`) · ไม่ตรวจกับ server ซ้ำทุกรอบ เพื่อไม่ต้องยิง
   * network สำหรับไฟล์ที่ settled แล้ว
   */
  readonly uploaded?: { readonly at: string; readonly fileId: string };
  /**
   * นโยบายอัปโหลดของไฟล์ที่ได้จาก**รอบดึง** (ADR-0014 · ticket 07 ของ 4h-rounds) — `skip` = ไม่ส่งเลย (snapshot ที่ไม่ใช่ฉบับ 23:00) ·
   * `{ notBefore }` = ถือไว้จนถึงวันนั้น (ไฟล์ของวันนี้ยังไม่ครบ) · ไม่มี = ส่งได้ (รวมไฟล์เก่าก่อนตารางใหม่ — ส่งตามเดิม) · ตั้งโดย `applyUploadPolicy`
   */
  readonly upload?: 'skip' | { readonly notBefore: string };
  /**
   * **ฉบับยังไม่ครบ / ฉบับยืนยัน** (CONTEXT.md · ADR-0017 · ทั้งสอง Site) — เฉพาะ per-day: `false` = ดึงตอนวันของข้อมูลยังไม่จบ (ข้อมูลของวันนี้ ยังเปลี่ยนได้) ·
   * `true` = ดึงหลังวันจบ · snapshot ไม่มีธง (ไม่มีวันให้ปิด) · **ไม่มีธง = ครบ** (manifest ก่อนมีธงนี้) — อ่านผ่าน `isDayComplete` ·
   * pipeline ใช้ธงนี้ไม่ให้ cross-check ของวันที่ยังไม่นิ่งบล็อกข้อมูลสด (ดู `.scratch/exporter-foodstory-rounds/schema-contract.md`)
   */
  readonly dayComplete?: boolean;
};

/** ธงของไฟล์ per-day ณ วัน `today` (เวลาไทย) — วันของข้อมูลถึงวันนี้ยังไม่ครบ · picture ไม่มีธง (undefined) · เวลาตัดวันของทั้งสอง Site ตอนนี้ = เที่ยงคืนไทย (FoodStory วัดแล้ว 2026-12-17; HotelTime ใช้กติกาเดียวกับนโยบายอัปโหลดเดิม) */
export function dayCompleteFor(entry: RawFileEntry, today: string): boolean | undefined {
  if (entry.family !== 'per-day') return undefined;
  return entry.range.to < today;
}

/** อ่านธง: ไม่มี = ครบ (ย้อนหลังเข้ากันได้กับ manifest เก่า) */
export function isDayComplete(entry: Pick<RawFileEntry, 'dayComplete'>): boolean {
  return entry.dayComplete !== false;
}

/**
 * ไฟล์ที่ถูกย้ายไป `_superseded/` เพราะผลใหม่ได้ชื่อเดียวกันแต่ไบต์ต่างกัน — ไฟล์ที่ export มาไม่ถูกลบหรือทับเลย (ADR-0005)
 * · `was` = รายการเดิมของไฟล์นั้น (null = ไม่มีใน manifest เช่น รอบก่อนตายก่อนเขียน manifest)
 */
export type SupersededEntry = {
  readonly file: string;
  readonly supersededAt: string;
  readonly was: RawFileEntry | null;
};

export type RawManifest = {
  readonly version: 1;
  /** ไฟล์ปัจจุบันในโฟลเดอร์รอบ — ชุดที่ขาอัปโหลดส่ง */
  readonly files: readonly RawFileEntry[];
  readonly superseded?: readonly SupersededEntry[];
};

export const RAW_MANIFEST = '_manifest.json';

/**
 * รวม manifest เดิมของโฟลเดอร์กับไฟล์ของรอบนี้ — เก็บรายการเดิมเฉพาะไฟล์ที่ยังอยู่ในโฟลเดอร์และไม่ถูกไฟล์ชื่อเดียวกันของรอบนี้แทน
 * (ไฟล์ของรายงานตามวันที่ถูกแทนหายจากดิสก์ไปแล้ว รายการของมันจึงหลุดเอง · snapshot ฉบับก่อนยังอยู่ รายการจึงอยู่ต่อ) · เรียงตามรายงานแล้วชื่อไฟล์
 */
export function mergeRawManifest(
  previous: readonly RawFileEntry[],
  added: readonly RawFileEntry[],
  filesInFolder: ReadonlySet<string>,
): RawFileEntry[] {
  const prevByFile = new Map(previous.map((e) => [e.file, e]));
  // ไบต์เดียวกันทุก byte (ดึงซ้ำ — publishRawFiles ทิ้งไฟล์ที่พักไว้ ไฟล์เดิมยังอยู่) = รายการเดิมต้องอยู่ต่อทั้งรายการ
  // รวม `uploaded` และ `takenAt` เดิม ไม่งั้นไฟล์ที่ส่งแล้วจะกลับเป็น "ยังไม่ส่ง" แล้วถูกส่งซ้ำ
  const unchanged = (e: RawFileEntry): RawFileEntry | undefined => {
    const old = prevByFile.get(e.file);
    return old !== undefined && old.sha256 === e.sha256 ? old : undefined;
  };
  const kept = added.map((e) => unchanged(e) ?? e);
  const replaced = new Set(added.map((e) => e.file));
  return [...previous.filter((e) => filesInFolder.has(e.file) && !replaced.has(e.file)), ...kept].sort(
    (a, b) => a.report.localeCompare(b.report) || a.file.localeCompare(b.file),
  );
}

/**
 * บรรทัดสรุป "per-day เปลี่ยนจากรอบก่อน" (ticket 09 ของ 4h-rounds) — จาก `superseded` ของ manifest (ไบต์ต่าง = ฉบับเก่าถูกแทน) ที่เกิดตั้งแต่ `since` ·
 * นับเฉพาะ per-day ที่มี `was` · วันเดียวกันถูกแทนหลายครั้งนับครั้งเดียว · มีแต่ชื่อรายงานกับจำนวนวัน ไม่มีเนื้อหาไฟล์ · ไม่มีการเปลี่ยน = null
 */
export function perDayChangedNote(manifests: readonly RawManifest[], since: Date): string | null {
  const days = new Map<string, Set<string>>();
  for (const m of manifests) {
    for (const s of m.superseded ?? []) {
      if (s.was === null || s.was.family !== 'per-day' || new Date(s.supersededAt).getTime() < since.getTime()) continue;
      const set = days.get(s.was.report) ?? new Set<string>();
      set.add(s.was.range.from);
      days.set(s.was.report, set);
    }
  }
  if (days.size === 0) return null;
  const parts = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([report, set]) => `${report} ${set.size} ${set.size === 1 ? 'day' : 'days'}`);
  return `per-day files changed since the earlier round: ${parts.join(', ')}`;
}

export async function readRawManifest(folder: string): Promise<RawManifest | null> {
  try {
    return JSON.parse(await readFile(path.join(folder, RAW_MANIFEST), 'utf8')) as RawManifest;
  } catch {
    return null;
  }
}

/**
 * บันทึกผลของรายงานหนึ่งลง `_manifest.json` ทันทีหลังวางไฟล์ — เขียนต่อรายงาน ไม่รอจบทั้งรอบ ให้ manifest ไปพร้อมกับไฟล์ของมัน
 * (รอบที่ตายกลางทางไม่ทิ้งไฟล์ใหม่ที่ไม่มีรายการ หรือรายการ sha256 เก่าของไฟล์ที่ถูกแทนแล้ว)
 */
export async function recordPublished(
  folder: string,
  added: readonly RawFileEntry[],
  moved: readonly { readonly from: string; readonly to: string }[],
  filesInFolder: ReadonlySet<string>,
  movedAt: string,
): Promise<void> {
  const previous = await readRawManifest(folder);
  const was = new Map((previous?.files ?? []).map((e) => [e.file, e]));
  await writeRawManifest(folder, {
    version: 1,
    files: mergeRawManifest(previous?.files ?? [], added, filesInFolder),
    superseded: [
      ...(previous?.superseded ?? []),
      ...moved.map((m): SupersededEntry => ({ file: m.to, supersededAt: movedAt, was: was.get(m.from) ?? null })),
    ],
  });
}

/**
 * บันทึกว่าไฟล์หนึ่งถูกส่งเข้า uploader สำเร็จแล้ว (หรือได้ `duplicate:true` กลับมา) — เรียกทันทีหลังส่งแต่ละไฟล์
 * ไม่รอจบทั้งรอบอัปโหลด (เหมือน `recordPublished` ของขา export) เพื่อให้รันคำสั่งอัปโหลดซ้ำไม่ส่งไฟล์ที่สำเร็จแล้วซ้ำ
 * (ticket 01 ของ `exporter-upload-to-uploader`)
 */
export async function recordUploaded(folder: string, file: string, result: { readonly at: string; readonly fileId: string }): Promise<void> {
  const manifest = await readRawManifest(folder);
  if (manifest === null) throw new Error(`no ${RAW_MANIFEST} in folder ${folder} — the upload result cannot be recorded`);
  await writeRawManifest(folder, { ...manifest, files: manifest.files.map((e) => (e.file === file ? { ...e, uploaded: result } : e)) });
}

/**
 * นโยบายอัปโหลดของไฟล์หนึ่งจากรอบดึง ณ วัน `today` (เวลาไทย) — snapshot: เฉพาะฉบับของรอบ 23 ส่ง (ถือไว้ถึงวันถัดไป ขาอัปโหลดรันรอบ 12:00 ของวันถัดไป) ฉบับรอบอื่น `skip` (ตัดสินจากหมายเลขรอบ) ·
 * snapshot ปิดงวดไม่ติดธง (ส่งตามเดิม รวมค้างโฟลเดอร์เก่า) · per-day: วันของข้อมูลถึงวันนี้ยังไม่ครบ ถือไว้ถึงวันถัดไปของข้อมูล · ของเมื่อวานหรือเก่ากว่า ส่งได้ (undefined)
 */
export function uploadPolicyFor(entry: RawFileEntry, today: string, round: string): RawFileEntry['upload'] {
  if (entry.neverUpload === true) return 'skip'; // ธงระดับรายงาน (ADR-0015) ชนะทุกกติกาของรอบ รวมรอบ 23
  if (entry.periodClose === true) return undefined;
  // snapshot ตัดสินด้วย**หมายเลขรอบ** ไม่ใช่ชั่วโมงของเวลาถ่าย — รอบ 23 ที่ช้าจน snapshot ท้ายรอบถ่ายหลังเที่ยงคืนยังเป็นฉบับของวัน `today` (โฟลเดอร์วันเริ่มรอบ)
  if (entry.family === 'picture') return round === '23' ? { notBefore: addDaysISO(today, 1) } : 'skip';
  const day = entry.range.to;
  return day >= today ? { notBefore: addDaysISO(day, 1) } : undefined;
}

/** ใส่นโยบายอัปโหลดลงรายการตั้งแต่ตอนวางไฟล์ (ก่อน `recordPublished`) — รอบที่ตายกลางโฟลเดอร์ไม่ทิ้งไฟล์ที่ไม่มีธงให้ขาอัปโหลดส่งผิด (ไม่มีธง = ส่งได้) */
export function stampUploadPolicy(entry: RawFileEntry, today: string, round: string): RawFileEntry {
  const policy = uploadPolicyFor(entry, today, round);
  const complete = dayCompleteFor(entry, today);
  const withFlag = complete === undefined ? entry : { ...entry, dayComplete: complete };
  return policy === undefined ? withFlag : { ...withFlag, upload: policy };
}

/**
 * การรันมือ (`--from/--to/--last-days`, ไม่ใช่รอบดึง) — ไฟล์ per-day ที่ครอบคลุมวันนี้ (หรืออนาคต) ยังไม่ครบ: ติด `dayComplete: false` และถือการอัปโหลดไว้ถึงวันถัดจากวันสุดท้ายของช่วง
 * (กติกาเดียวกับไฟล์ของวันนี้ในรอบดึง) · ไฟล์ของวันที่ครบแล้วและ snapshot ไม่เปลี่ยนเลย (ยังส่งได้ทันทีเหมือนเดิม)
 */
export function stampManualDayState(entry: RawFileEntry, today: string): RawFileEntry {
  if (entry.family !== 'per-day' || entry.range.to < today) return entry;
  return { ...entry, dayComplete: false, upload: { notBefore: addDaysISO(entry.range.to, 1) } };
}

/**
 * ตั้ง/ล้างนโยบายอัปโหลดของไฟล์ที่รอบดึงนี้แตะ (ชื่อไฟล์ใน `files`) — รายการที่ส่งแล้ว (`uploaded`) ไม่แตะ · รายการที่นโยบายเป็น undefined ถูกล้างธงเดิม
 * (ไฟล์ per-day ของเมื่อวานที่ดึงซ้ำรอบ 08/12 หลุดจากการถือไว้) · ไบต์เดิมที่ ticket 01 เก็บรายการเดิมไว้ก็ได้นโยบายตามวันนี้เช่นกัน
 */
export async function applyUploadPolicy(folder: string, touched: readonly string[], today: string, round: string): Promise<void> {
  if (touched.length === 0) return;
  const manifest = await readRawManifest(folder);
  if (manifest === null) return;
  const set = new Set(touched);
  let changed = false;
  const files = manifest.files.map((e) => {
    if (!set.has(e.file) || e.uploaded !== undefined) return e;
    const { upload: old, ...rest } = e;
    const policy = uploadPolicyFor(e, today, round);
    const complete = dayCompleteFor(e, today);
    if (JSON.stringify(old) === JSON.stringify(policy) && (e.dayComplete === complete || (e.dayComplete === undefined && complete !== false))) return e; // ไม่เปลี่ยน (ไม่มีธง = ครบ จึงไม่ต้องเขียนธง true ลงรายการเก่า)
    changed = true;
    const { dayComplete: _oldFlag, ...rest2 } = rest;
    const withFlag = complete === undefined ? rest2 : { ...rest2, dayComplete: complete };
    return policy === undefined ? withFlag : { ...withFlag, upload: policy };
  });
  // ไม่เขียนซ้ำเมื่อไม่มีอะไรเปลี่ยน — ลดช่วงอ่านแก้เขียนที่ทับ `uploaded` ที่ขาอัปโหลดเพิ่งบันทึก
  if (changed) await writeRawManifest(folder, { ...manifest, files });
}

/** เขียนไฟล์ชั่วคราวแล้ว rename ทับ — manifest เดิมไม่หายถ้าเขียนไม่สำเร็จ */
async function writeRawManifest(folder: string, manifest: RawManifest): Promise<string> {
  const target = path.join(folder, RAW_MANIFEST);
  await writeFile(`${target}.partial`, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(`${target}.partial`, target);
  return target;
}

/**
 * วางไฟล์ดิบลงโฟลเดอร์รอบด้วยชื่อ ISO (ADR-0007) หลังผ่านทุกด่านแล้ว — **ไม่ลบ ไม่ทับไฟล์ที่ export มาเลย** (ADR-0005):
 * ชื่อซ้ำกับไฟล์ที่มีอยู่และไบต์ต่างกัน → ไฟล์เดิมย้ายไป `_superseded/` ก่อน · ไบต์เหมือนกันทุก byte → เก็บชุดเดียว (ไม่ได้ข้อมูลหายแม้ byte เดียว)
 * · ไฟล์ชื่ออื่นของรายงานเดียวกัน (เช่น snapshot ฉบับก่อน หรือช่วงวันอื่น) ไม่ถูกแตะ · rename จากที่พักในโฟลเดอร์เดียวกัน (ระบบไฟล์เดียวกัน ไม่คัดลอก)
 * · คืนรายการไฟล์ที่ถูกย้าย ให้ผู้เรียกบันทึกลง manifest
 */
export async function publishRawFiles(
  outDir: string,
  files: readonly { readonly staged: string; readonly entry: RawFileEntry }[],
  movedAt: Date,
): Promise<{ from: string; to: string }[]> {
  const moved: { from: string; to: string }[] = [];
  // FoodStory พักไฟล์นอกโฟลเดอร์รอบ (`_downloads/`) — โฟลเดอร์วันของข้อมูลอาจยังไม่มี (HotelTime พักในโฟลเดอร์รอบเลยไม่เคยเจอ)
  if (files.length > 0) await mkdir(outDir, { recursive: true });
  for (const f of files) {
    const target = path.join(outDir, f.entry.file);
    const existing = await readFile(target).catch(() => null);
    if (existing !== null) {
      if (createHash('sha256').update(existing).digest('hex') === f.entry.sha256) {
        await rm(f.staged);
        continue;
      }
      const to = supersededPath(movedAt, f.entry.file);
      await mkdir(path.join(outDir, path.dirname(to)), { recursive: true });
      await rename(target, path.join(outDir, to));
      moved.push({ from: f.entry.file, to });
    }
    await rename(f.staged, target);
  }
  return moved;
}
