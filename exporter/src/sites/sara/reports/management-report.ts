/** สิ่งที่ทุกใบใน Management Report มีร่วมกัน */
export const MANAGEMENT_REPORT = {
  path: '/app/report/',
  filterColumn: 'Created On',
  filterNote: 'filtered by the created date (Thai time, both ends included)',
  /** ไฟล์มีชื่อพนักงาน — ไม่ส่ง uploader จนกว่าเจ้าของตัดสินใจ (spec) */
  neverUpload: true,
} as const;
