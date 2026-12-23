/** Checklist/Inspection Report → List of Defects (ค่าเริ่มต้นของหน้า: เฉพาะข้อที่ตรวจไม่ผ่าน) · ยังไม่เคยมีข้อมูลจริง (ที่พักยังไม่ตั้ง checklist ณ 2026-12-23) */
export const CHECKLIST = {
  id: 'checklist',
  label: 'Checklist/Inspection Report: List of Defects',
  filterColumn: 'closed date (not a column of the file)',
  filterNote: 'filtered by the date the checklist was closed (Thai time, both ends included); the "Date" column is when the task was checked',
} as const;
