import { CONTROL_DISMISS_INTERSTITIAL, CONTROL_EXCEL_BUTTON, CONTROL_SHOW_N_ROWS } from '../interactions.ts';
import type { Report } from './_types.ts';

/**
 * "ส่วนผสมตัวเลือก" — #24 ในสเปกต้นทาง, toolbar A, `/th/ingredientaddon`
 * ไม่มี concept เทียบเท่า `dailyOnly` — ดูเหตุผลเต็มใน `costbyproduct.ts`
 * โครงไฟล์เหมือน `salebysumdate` (แถว 0 = ชื่อ, แถว 1 = header, แถวสรุป "Total")
 */
export const ingredientaddon: Report = {
  id: 'ingredientaddon',
  label: 'ส่วนผสมตัวเลือก', // site-text: the report name on the site
  path: '/en/ingredientaddon',
  // toolbar A → ปุ่มข้อความ "Excel"
  exportButtonText: 'Excel',
  allowedControls: [CONTROL_DISMISS_INTERSTITIAL, CONTROL_SHOW_N_ROWS, CONTROL_EXCEL_BUTTON],
  // ยืนยันจากไฟล์จริง 2026-09-26 (unzip ตรง ๆ) — ต่างจากนี้แปลว่ารายงานเปลี่ยนโครง ต้องสำรวจใหม่
  expectedColumns: [ // site-text-begin: the column headers of the site's file (English UI — FOODSTORY default language)
    'Category', 'Product Name', 'Product Code', 'Price', 'Option', 'Add-On', 'Inventory Name', 'Inventory Code',
    'Inventory Tag', 'Price Per Unit', 'Ingredient Unit', 'Ingredient Unit Usage', 'Usage', 'Usage Unit',
    'Ingredient Cost', 'Conversion Value', 'Branch',
  ], // site-text-end
  headerRowIndex: 1,
};
