import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ยอดขายตามการชำระเงิน" — #11 ในสเปกต้นทาง, toolbar A, `/th/pay`
 * โครงไฟล์เหมือน `salebysumdate` (แถว 0 = ชื่อ, แถว 1 = header, แถวสรุป "Total")
 */
export const pay: Report = {
  id: 'pay',
  label: 'ยอดขายตามการชำระเงิน', // site-text: the report name on the site
  path: '/en/pay',
  // toolbar A → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-25/26 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Payment Type', 'Transaction entry method', 'Custom Payment Ref.', 'Summary Price',
    'Discount Discount By Item + Subtotal Bill Discount', 'Subtotal Summary Price - Discount By Item',
    'Service charge', 'Before Vat Subtotal + Service charge', 'VAT', 'Non-VAT amount',
    'Voucher Amount มูลค่า Voucher มีโอกาสที่จะมากกว่ายอดรวมทั้งบิล ส่วนลดที่ใช้ได้สูงสุดจึงเป็นยอดรวมของบิล',
    'Voucher Discount', 'Rouding amount', 'Total (Before Vat + VAT +  Rouding amount) -  Non-VAT amount', 'Tips',
    'Refund', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
