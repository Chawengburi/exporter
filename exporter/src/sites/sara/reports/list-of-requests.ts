import { MANAGEMENT_REPORT } from './management-report.ts';

/** List of Requests ใน Management Report — หัวตารางและความหมายของวันที่จาก recon 2026-12-22 */
export const LIST_OF_REQUESTS = {
  id: 'list-of-requests',
  label: 'List of Requests',
  ...MANAGEMENT_REPORT,
  header: [
    'Request Family', 'Department', 'Created On', 'Location', 'Title', 'Description', 'Closed On', 'Resolution Time', 'Due Time',
    'Requestor', 'Owner Name', 'Status', 'Request ID', 'Closing/Onhold Comment',
  ],
  idColumn: 'Request ID',
} as const;
