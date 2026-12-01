import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ผู้จัดจำหน่าย" — #35 ในสเปกต้นทาง, toolbar A, `/th/inventory/supplier`
 *
 * 🔴 ไม่มีตัวกรองวันที่จริง (`.carlendar-force` มี class `hide`) — เหมือนทั้งกลุ่มของ ticket นี้
 * ไม่มี concept เทียบเท่า `dailyOnly` — เหตุผลเต็มดู `costbyproduct.ts` (ticket 06)
 *
 * ยืนยันจริง 2026-09-27: ว่างเปล่า (0 แถวข้อมูล) ในบัญชีทดสอบนี้ — ยังไม่มีข้อมูลผู้จัดจำหน่าย
 * ตั้งค่าไว้ ดาวน์โหลดได้ header-only file จริง ไม่ error โครงไฟล์เหมือน `salebysumdate`
 */
export const inventorySupplier: Report = {
  id: 'supplier',
  label: 'ผู้จัดจำหน่าย', // site-text: the report name on the site
  path: '/en/inventory/supplier',
  // toolbar A → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-27 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Supplier', 'Name', 'Unit', 'Cost/Unit', 'Qty.', 'Net Cost', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
