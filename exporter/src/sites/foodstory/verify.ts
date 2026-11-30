import type { ShowingInfo } from './interactions.ts';
import type { FoodStorySheet } from './xlsx.ts';

export class VerifyError extends Error {
  override readonly name = 'VerifyError';
}

/**
 * เทียบจำนวนแถวในไฟล์ที่ดาวน์โหลดจริงกับตัวเลขที่หน้าเว็บบอก (`Showing X to Y of Z entries`)
 * ตามสเปกต้นทาง §8.2 — มิสแมตช์ = ข้อมูลถูกตัด สาเหตุที่พบบ่อยที่สุดตามสเปกคือลืมเปลี่ยน
 * `Show N rows` ก่อนกด export (ค่าเริ่มต้น 25 แถว)
 */
export function verifyRowCount(sheet: FoodStorySheet, showing: ShowingInfo): void {
  if (sheet.rows.length !== showing.total) {
    throw new VerifyError(
      `the number of rows in the file (${sheet.rows.length}) does not match what the page says (${showing.total})\n` +
        `  the file may be cut — the most common cause: "Show N rows" was not changed before the export`,
    );
  }
}
