import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ยอดขายตามสินค้า" — #12 ในสเปกต้นทาง, toolbar B, `/th/salebyproduct`
 *
 * มี tab strip (สเปกต้นทาง §6.4: ทั้งหมด · คิดรายได้ · ไม่คิดรายได้) — ยืนยันจริง 2026-09-25/26
 * ว่า default tab คือ "ทั้งหมด" จริง — ใช้ default ตรง ๆ ไม่วนทุก tab (ตามที่ตกลงไว้ ticket 04)
 *
 * โครงไฟล์เหมือน `salebysumdate` (แถว 0 = ชื่อ, แถว 1 = header, แถวสรุป "Total")
 */
export const salebyproduct: Report = {
  id: 'salebyproduct',
  label: 'ยอดขายตามสินค้า', // site-text: the report name on the site
  path: '/en/salebyproduct',
  // toolbar B → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-25/26 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Product Code', 'Product Name', 'Group', 'Category', 'Avg. Cost', 'Avg. Price', 'Sales Volume', 'Gross Sales',
    'Cost Avg. Cost x Sales Volume', 'Discount By Item', 'Discounted Price', 'Gross Margin ยอดรวม - Cost - Discount',
    'Avg. Margin Gross Margin / Sales Volume', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
