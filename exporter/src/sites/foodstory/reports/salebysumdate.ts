import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ยอดขายรวมตามวัน" — #6 ในสเปกต้นทาง, toolbar B, `/th/salebysumdate`
 *
 * รายงานนำร่องของ ticket 02 — พิสูจน์ว่า primitives ของ interactions.ts ใช้งานได้จริงทั้งชุด
 * ไม่ใช่แค่ประกอบท่อไว้เฉย ๆ โครงสร้างไฟล์และ header ยืนยันจริงจากการดาวน์โหลด 2026-09-23
 * (ดู test/foodstory-xlsx.test.ts — unzip ตรง ๆ ยืนยัน 17 คอลัมน์ ไม่ใช่ 3 คอลัมน์แบบที่เดาไว้
 * ตอนแรกจากการอ่านผ่าน readSheet() เดิมที่ยังมีบั๊ก — ดู ticket 02 §Comments)
 */
export const salebysumdate: Report = {
  id: 'salebysumdate',
  label: 'ยอดขายรวมตามวัน', // site-text: the report name on the site
  path: '/en/salebysumdate',
  // toolbar B → ปุ่มข้อความ "Excel" (ต่างจาก toolbar C/D ที่เป็น "Export Excel")
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-23 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Date', 'Summary Price', 'Discount By Item', 'Subtotal Bill Discount',
    'Subtotal Summary Price - Discount By Item', 'Service charge', 'Before Vat Subtotal + Service charge', 'VAT',
    'Voucher Amount มูลค่า Voucher มีโอกาสที่จะมากกว่ายอดรวมทั้งบิล ส่วนลดที่ใช้ได้สูงสุดจึงเป็นยอดรวมของบิล',
    'Voucher Discount', 'Rouding amount', 'Delivery Fee',
    'Total (Before Vat + VAT +  Rouding amount) -  Non-VAT amount', 'Tips', 'Refund', 'Total Bills', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
