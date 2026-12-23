/**
 * ตารางสรุป 6 ใบของ Management Report (exporter-sara ใบ 07) — หัวตาราง ชื่อไฟล์ และความหมายของยอดวัดจากเว็บจริง 2026-12-23 (ช่วง 1–15 ธ.ค., 28 มิ.ย., 30 มิ.ย. และทั้งปี)
 */
export type SummaryTable = {
  readonly id: string;
  readonly label: string;
  /** หัวข้อของตารางบนหน้า · ใบที่ใช้ตารางร่วมกันคือชื่อตัวเลือกในตัวสลับ */
  readonly title: string;
  /** ตารางเดียวที่สลับระหว่าง Request Titles กับ Work Families */
  readonly switched?: true;
  readonly header: readonly string[];
  /** คอลัมน์ที่ผลรวมต้องเท่ากับจำนวนคำขอแบบ `of` ในช่วงนั้น */
  readonly count: { readonly column: string; readonly of: 'all' | 'closed' | 'withWorkFamily' };
  /** ชื่อไฟล์ที่เว็บเสนอ */
  readonly sourceName: string;
};

const FULL = ['Total', 'Closed', 'Resolution\ntime', 'Resolution\nrate'] as const;
const ALL = { column: 'Total', of: 'all' } as const;

export const SUMMARY_TABLES: readonly SummaryTable[] = [
  { id: 'request-families', label: 'Request Families', title: 'Request Families', header: ['Request Family', ...FULL], count: ALL, sourceName: 'Request_Families.xlsx' },
  { id: 'requestors', label: 'Requestors', title: 'Top 10 Requestors', header: ['Requestor\nName', 'Total'], count: ALL, sourceName: 'Top_Requestors.xlsx' },
  // ใบนี้ไม่มีคอลัมน์ Total — นับเฉพาะงานที่ปิดแล้ว
  { id: 'owners', label: 'Owners', title: 'Top 10 Owners', header: ['Owner\nName', 'Closed', 'Resolution\ntime'], count: { column: 'Closed', of: 'closed' }, sourceName: 'Top_Owners.xlsx' },
  { id: 'locations', label: 'Locations', title: 'Top 100 Locations', header: ['Request\nLocation', ...FULL], count: ALL, sourceName: 'Top_Locations.xlsx' },
  { id: 'request-titles', label: 'Request Titles', title: 'Top 100 Requests', switched: true, header: ['Request\nTitles', ...FULL], count: ALL, sourceName: 'Top_Request_Titles.xlsx' },
  // งานส่วนใหญ่ไม่มี Work Family (245 จาก 2,458) จึงเทียบกับงานที่มี ไม่ใช่ยอดบนหน้า
  { id: 'work-families', label: 'Work Families', title: 'Top 10 Work Families', switched: true, header: ['Work\nFamily', ...FULL], count: { column: 'Total', of: 'withWorkFamily' }, sourceName: 'Top_Work_Families.xlsx' },
];
