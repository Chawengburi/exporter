import { MANAGEMENT_REPORT } from './management-report.ts';

/** SLA Report → List of Requests: คำขอที่ปิดแล้วและมีเวลา SLA กรองด้วยวันที่สร้าง · ยังไม่เคยมีข้อมูลจริง (ทุกคำขอมี `sla` = 0 ณ 2026-12-23) */
export const SLA = {
  id: 'sla',
  label: 'SLA Report: List of Requests',
  filterColumn: 'Date',
  filterNote: MANAGEMENT_REPORT.filterNote,
} as const;
