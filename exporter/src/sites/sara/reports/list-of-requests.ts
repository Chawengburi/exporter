/** List of Requests ใน Management Report — หัวตารางและความหมายของวันที่จาก recon 2026-12-22 */
export const LIST_OF_REQUESTS = {
  id: 'list-of-requests',
  label: 'List of Requests',
  path: '/app/report/',
  header: [
    'Request Family', 'Department', 'Created On', 'Location', 'Title', 'Description', 'Closed On', 'Resolution Time', 'Due Time',
    'Requestor', 'Owner Name', 'Status', 'Request ID', 'Closing/Onhold Comment',
  ],
  idColumn: 'Request ID',
  filterColumn: 'Created On',
  filterNote: 'filtered by the created date (Thai time, both ends included)',
  /** ไฟล์มีชื่อพนักงาน — ไม่ส่ง uploader จนกว่าเจ้าของตัดสินใจ (spec) */
  neverUpload: true,
} as const;
