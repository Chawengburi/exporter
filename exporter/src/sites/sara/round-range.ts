import { addDays, utcDate, type DateRange } from '../../core/order.ts';
import type { RoundHour } from '../../core/run-planner.ts';

const DAYTIME_DAYS_BACK = 7;
const NIGHT_DAYS_BACK = 60;

/**
 * ช่วงวันที่สร้างของรายงานย้อนหลังในรอบหนึ่ง (spec "แผนรอบ") — ดึงซ้ำทุกรอบเพราะใบเก่าถูกปิดภายหลัง ·
 * กลางวัน: วันนี้ − 7 ถึงวันนี้ (8 วันตามปฏิทิน) · รอบ 23: ตั้งแต่ 1 ม.ค. หรือวันนี้ − 60 แล้วแต่วันไหนเก่ากว่า (ต้นปีจึงยังเห็นใบของปลายปีก่อน)
 */
export function rangeForRound(today: Date, round: RoundHour): DateRange {
  if (round !== '23') return { from: addDays(today, -DAYTIME_DAYS_BACK), to: today };
  const newYear = utcDate(today.getUTCFullYear(), 1, 1);
  const daysBack = addDays(today, -NIGHT_DAYS_BACK);
  return { from: daysBack.getTime() < newYear.getTime() ? daysBack : newYear, to: today };
}
