import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "การสั่งกลุ่มตัวเลือกตามวัน" — #27 ในสเปกต้นทาง, toolbar A, `/th/option_by_date`
 * โครงไฟล์เหมือน `salebysumdate` (แถว 0 = ชื่อ, แถว 1 = header, แถวสรุป "Total")
 */
export const optionByDate: Report = {
  id: 'option_by_date',
  label: 'การสั่งกลุ่มตัวเลือกตามวัน', // site-text: the report name on the site
  path: '/en/option_by_date',
  // toolbar A → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-27 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Date', 'Group', 'Category', 'Product Name', 'Option Name', 'Sales Volume', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
