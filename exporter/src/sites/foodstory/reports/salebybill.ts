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
  path: '/th/salebybill',
  // toolbar B → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-25/26 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file
    'วันที่ชำระเงิน', 'เวลาที่ชำระเงิน', 'เวลา', 'หมายเลขใบเสร็จ / ID', 'POS ID', 'INV. No',
    'ยอดก่อนลด', 'ส่วนลดสินค้า', 'ส่วนลดบิล', 'ยอดรวม ยอดก่อนลด - ส่วนลดสินค้า', 'ค่าบริการ',
    'ยอดสินค้าไม่มีภาษี', 'ยอดสินค้ามีภาษี', 'ยอดก่อนภาษี ยอดรวม + ค่าบริการ', 'ภาษี',
    'มูลค่า Voucher มูลค่า Voucher มีโอกาสที่จะมากกว่ายอดรวมทั้งบิล ส่วนลดที่ใช้ได้สูงสุดจึงเป็นยอดรวมของบิล',
    'ส่วนลด Voucher', 'ยอดปัดเศษ', 'ค่าจัดส่ง',
    'รวมสุทธิ (ยอดก่อนภาษี + ภาษี +  ยอดปัดเศษ) -  ยอดขายสินค้าไม่มีภาษี', 'ทิป', 'คืนเงิน',
    'ประเภทการสั่ง', 'รหัสถาดเก็บเงิน', 'ประเภทการชำระเงิน', 'วิธีบันทึกรายการชำระ',
    'รหัสชำระเงินแบบกำหนดเอง', 'ช่องทาง', 'โต๊ะ', 'จำนวนลูกค้า', 'ชื่อลูกค้า', 'หมายเหตุ',
    'LINE MAN วันที่ปรับยอด', 'LINE MAN ยอดปรับยอด', 'ประเภทโปรโมชั่น', 'โปรโมชั่นโค้ด',
    'เปิดบิลโดย', 'ปิดบิลโดย', 'สาขา',
  ], // site-text-end
  headerRowIndex: 1,
};
