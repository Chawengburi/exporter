import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ยอดขายตามตัวเลือก" — #18 ในสเปกต้นทาง, toolbar A, `/th/salebyoption`
 * โครงไฟล์เหมือน `salebysumdate` (แถว 0 = ชื่อ, แถว 1 = header, แถวสรุป "Total")
 */
export const salebyoption: Report = {
  id: 'salebyoption',
  label: 'ยอดขายตามตัวเลือก', // site-text: the report name on the site
  path: '/en/salebyoption',
  // toolbar A → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-25/26 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Product Name', 'Option Group Name', 'Option Name', 'Sales Volume', 'Price', 'Avg. Cost', 'Sales Price',
    'Option Price', 'Margin', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
