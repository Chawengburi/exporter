// กัน recon login ถี่ — FoodStory ตอบ 429 "Too many attempts" ถ้า login ถี่ (ยืนยันจริง 2026-11-25 หลัง ~10 รอบในวันเดียว)
// ใช้: `assertLoginAllowed()` ก่อน login ทุกครั้งในสคริปต์ recon · ข้ามได้ด้วย FORCE_LOGIN=1 (ต้องตั้งใจ)
// ไฟล์ stamp อยู่ใน .auth/ (gitignore) — นับเฉพาะสคริปต์ที่เรียก guard นี้ ไม่รวมงานรายวันจริง
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/sites/foodstory/config.ts';

const STAMP = path.join(PROJECT_ROOT, '.auth', 'foodstory-last-recon-login.txt');
const MIN_GAP_MS = 15 * 60_000;

export function assertLoginAllowed(): void {
  if (process.env.FORCE_LOGIN !== '1' && existsSync(STAMP)) {
    const last = Number(readFileSync(STAMP, 'utf8'));
    const waitMs = last + MIN_GAP_MS - Date.now();
    if (Number.isFinite(last) && waitMs > 0) {
      console.error(`หยุด: login จาก recon ครั้งล่าสุดเมื่อ ${Math.round((Date.now() - last) / 60_000)} นาทีที่แล้ว — รออีก ~${Math.ceil(waitMs / 60_000)} นาที (หรือตั้ง FORCE_LOGIN=1 ถ้าตั้งใจ)`);
      process.exit(2);
    }
  }
  mkdirSync(path.dirname(STAMP), { recursive: true });
  writeFileSync(STAMP, String(Date.now()));
}
