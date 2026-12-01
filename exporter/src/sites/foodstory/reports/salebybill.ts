import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ยอดขายตามบิล" — #8 ในสเปกต้นทาง, toolbar B, `/th/salebybill`
 *
 * มี tab strip (สเปกต้นทาง §6.4: ทั้งหมด · บิลที่คิดรายได้ · บิลที่ไม่คิดรายได้ · บิลที่ทำลาย ·
 * บิลที่คืนเงิน) — ยืนยันจริง 2026-09-25/26 ว่า default tab ที่โหลดมาคือ "ทั้งหมด" จริง
 * (`class="active"`, `aria-selected` ตรงกัน) ไม่ใช่ tab อื่นโดยบังเอิญ — โค้ดนี้ไม่ได้แตะ tab
 * strip เลย ใช้ default ตรง ๆ ตามที่ตกลงไว้ (ticket 04: เอาแค่ tab แรก ไม่วนทุก tab)
 *
 * โครงไฟล์เหมือน `salebysumdate`/`salebydate` (แถว 0 = ชื่อ, แถว 1 = header, แถวสรุป "Total")
 */
export const salebybill: Report = {
  id: 'salebybill',
  label: 'ยอดขายตามบิล', // site-text: the report name on the site
  path: '/en/salebybill',
  // toolbar B → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-25/26 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Payment Date', 'Payment Time', 'Time', 'Receipt Number', 'POS ID', 'INV. No', 'Summary Price',
    'Discount By Item', 'Subtotal Bill Discount', 'Subtotal Summary Price - Discount By Item', 'Service charge',
    'Non VAT', 'Ex. VAT', 'Before Vat Subtotal + Service charge', 'VAT',
    'Voucher Amount มูลค่า Voucher มีโอกาสที่จะมากกว่ายอดรวมทั้งบิล ส่วนลดที่ใช้ได้สูงสุดจึงเป็นยอดรวมของบิล',
    'Voucher Discount', 'Rouding amount', 'Delivery Fee',
    'Total (Before Vat + VAT +  Rouding amount) -  Non-VAT amount', 'Tips', 'Refund', 'Order Type', 'Drawer ID',
    'Payment Type', 'Transaction entry method', 'Custom Payment Ref.', 'Channel', 'Table', 'Seat Amount',
    'Customer Name', 'Remark', 'LINE MAN Adjustment Date', 'LINE MAN Adjustment Amount', 'Promotion Type',
    'Promotion Code', 'Bill open by', 'Bill close by', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
