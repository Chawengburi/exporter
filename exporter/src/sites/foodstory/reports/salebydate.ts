import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ยอดขายตามรอบการขาย" — #5 ในสเปกต้นทาง, toolbar B, `/th/salebydate`
 *
 * โครงไฟล์เหมือน `salebysumdate` เป๊ะ (แถว 0 = ชื่อ, แถว 1 = header, แถวสรุปท้าย "Total" อังกฤษ)
 * ไม่มีแถวลอย ๆ แบบ `outputtax`/`fulltaxinvoice` — ยืนยันจริง 2026-09-25/26
 */
export const salebydate: Report = {
  id: 'salebydate',
  label: 'ยอดขายตามรอบการขาย', // site-text: the report name on the site
  path: '/en/salebydate',
  // toolbar B → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-25/26 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Date', 'Cash Drawer Code', 'Summary Price', 'Discount By Item', 'Subtotal Bill Discount',
    'Subtotal Summary Price - Discount By Item', 'Service charge', 'Before Vat Subtotal + Service charge', 'VAT',
    'Non-VAT amount',
    'Voucher Amount มูลค่า Voucher มีโอกาสที่จะมากกว่ายอดรวมทั้งบิล ส่วนลดที่ใช้ได้สูงสุดจึงเป็นยอดรวมของบิล',
    'Voucher Discount', 'Rouding amount', 'Delivery Fee',
    'Total (Before Vat + VAT +  Rouding amount) -  Non-VAT amount', 'Tips', 'Refund', 'LINE MAN Adjustment Amount',
    'Total Bills', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
