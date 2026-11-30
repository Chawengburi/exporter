import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "รายงานภาษีขาย" — #2 ในสเปกต้นทาง, toolbar C, `/th/outputtax`
 *
 * โครงไฟล์ต่างจาก `salebysumdate` มาก — ยืนยันจริง 2026-09-23 (unzip ตรง ๆ, ดู ticket 03
 * §Comments): แถว 0 = ชื่อรายงาน, แถว 1-4 = metadata (เดือนภาษี/ชื่อผู้ประกอบการ/เลขผู้เสียภาษี/
 * ที่อยู่), แถว 5 = header จริง, **แถว 6 เป็นกล่องลอย ๆ ("วัน เดือน ปี"/"เลขที่"/"สำนักงานใหญ่"/
 * "สาขา") ที่ไม่ใช่ข้อมูล** — ใช้คอลัมน์คนละชุดกับทั้ง header และแถวข้อมูลจริง (ยืนยันจาก cell
 * reference จริง) ข้อมูลจริงเริ่มแถว 7 พอดี (ตรงกับ `Showing 1 to 30 of 30` เป๊ะ เมื่อตั้งช่วง
 * 30 วัน) แถวสรุปท้ายใช้คำว่า "รวม" (ไทย) ไม่ใช่ "Total"
 *
 * 🔴 วันที่ในเนื้อไฟล์เป็น**ปีพุทธศักราช** (เช่น "25/08/2569") ต่างจาก `salebysumdate` ที่ใช้
 * ปี ค.ศ. ตรง ๆ — ใครมาต่อ parser วันที่ของรายงานนี้ต้องลบ 543 ก่อน (ยังไม่ได้เขียน parser
 * ในรอบนี้ — แค่บันทึกกับดักไว้)
 *
 * แถวข้อมูลจริงมี 2 แบบปนกัน (ยังไม่ได้แยก logic ในโค้ดนี้ — เก็บดิบไว้ก่อน): ใบกำกับภาษีจริงที่มี
 * ชื่อผู้ซื้อ กับแถวสรุปยอดขายรายวันที่ไม่มีผู้ซื้อเจาะจง (คอลัมน์ "ชื่อผู้ซื้อสินค้า/ผู้รับบริการ"
 * เป็นข้อความคงที่ "รายงานการขายสินค้าหรือการให้บริการประจำวัน" แทน)
 */
export const outputtax: Report = {
  id: 'outputtax',
  label: 'รายงานภาษีขาย', // site-text: the report name on the site
  path: '/th/outputtax',
  // toolbar C → ปุ่มข้อความ "Export Excel" (มี "Export PDF" คู่กันด้วย แต่ไม่ใช้)
  exportButtonText: 'Export Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-23 — คอลัมน์ B และ G ว่างเปล่าในไฟล์จริง (ไม่ได้ใช้)
  expectedColumns: [ // site-text-begin: the column headers of the site's file
    'ใบกำกับภาษี', '', 'POS ID', 'ชื่อผู้ซื้อสินค้า/ผู้รับบริการ',
    'เลขประจำตัวผู้เสียภาษีอากรของผู้ซื้อสินค้า / ผู้รับบริการ', 'ชื่อสถานประกอบการ', '',
    'มูลค่าสินค้าหรือบริการ', 'จำนวนภาษีมูลค่าเพิ่ม', 'ค่าจัดส่ง', 'ยอดปัดเศษ', 'รวมสุทธิ', 'หมายเหตุ',
  ], // site-text-end
  headerRowIndex: 5,
  dataStartRowIndex: 7, // ข้าม row 6 ที่เป็นกล่องลอย ๆ ไม่ใช่ข้อมูล
  totalRowMarkers: ['รวม'], // site-text: how the site labels a total row
  // ไฟล์จริงทุกรอบในคลัง (ตรวจ 2026-10-13) มีชีตที่สอง "Full Tax Invoice" — หัวตารางตรงกับ `fulltaxinvoice.expectedColumns`
  // คือตารางของรายงาน fulltaxinvoice ที่ดึงแยกอยู่แล้ว จึงไม่นับเข้ายอดของ outputtax (เทียบกับ Showing N ของหน้านี้ไม่ได้)
  knownExtraSheets: ['Full Tax Invoice'],
};
