# Handoff — ข้อมูลการยกเลิก (reservations-cancelled) ก่อน มิ.ย. 2026 หาย · อัปเดต 2026-11-30

> ขอบเขต: **exporter** (PR [#4](https://github.com/Chawengburi/exporter/pull/4), [#5](https://github.com/Chawengburi/exporter/pull/5), [#6](https://github.com/Chawengburi/exporter/pull/6) — merge เข้า `main` ทั้งหมด) และสิ่งที่ฝั่ง `hoteltime-schema` / Ubuntu ต้องทำต่อ
> Environment: ตัวเลข D1 คือ production `chaweng-db` (อ่านโดย `hoteltime-schema` — เครื่อง dev ไม่มีสิทธิ์ production)
> เอกสารนี้แทนฉบับ 2026-11-27: ข้อที่ฉบับนั้นเขียนว่า "ยังค้าง" ส่วนใหญ่ทำแล้ว ดูข้อ 6

## 1. สรุป

- D1 เคยมีการยกเลิกแค่ 737 รายการ (`cancelled_at` ตั้งแต่ 2026-06-01) ทั้งที่ HotelTime มีการยกเลิกตั้งแต่ พ.ค. 2024
- สาเหตุ: ช่อง **Cancelled from - to** ของ `ResDeleteList.aspx` **ไม่รับวันที่เก่ากว่า 6 เดือนปฏิทินนับจากวันที่ค้น** → `* invalid date` + ตารางว่าง · exporter เดิมไม่รู้จักข้อความนี้ จึงนับเป็น "ไม่มีการยกเลิก" ข้ามเงียบ ๆ
- ช่อง **Stay date range** รับวันที่เก่าได้ → ใช้เป็นทางดึงประวัติ (รายงานใหม่ `reservations-cancelled-by-stay`)
- **สถานะตอนนี้:** D1 มี Cancelled **2,563 แถว เก่าสุด 2024-05-20 ไม่มีเดือนว่างตั้งแต่ 2024-05** · เหลืออีก **~24 การจอง** (ยกเลิกเกิน 6 เดือนที่แล้ว พักปี 2027) ที่ยังไม่เข้า D1 — ดูข้อ 6

## 2. หลักฐาน (probe อ่านอย่างเดียว)

| ค้นด้วย | ผล |
|---|---|
| Cancelled from - to, วันเดียว (วัดวันที่ 2026-11-27) | 27/05/2026 ผ่าน (7 แถว) · **26/05/2026 และเก่ากว่าทั้งหมดขึ้น `invalid date`** |
| Stay date range รายเดือน 2024-06 ถึง 2026-05 | 30–327 แถว/เดือน ทุกเดือนมีข้อมูล · คอลัมน์ `Cancelled` ย้อนไป 2024-05-20 |

- ขอบ 6 เดือนวัดได้ **วันเดียว** (27/11) → ยังไม่ยืนยันว่าเลื่อนตามวัน (ดูข้อ 8)
- **ข้อจำกัดของ Stay range (พบ 2026-11-30):** ช่วงที่เป็นอนาคตและกว้างคืนแถวไม่ครบ (ก.พ. 2027 ทั้งเดือนได้ 12 จาก 82 การจอง) · ช่วงสั้นครบ (ค้นรายวันได้ 72 จาก 72 ที่รู้ว่ามี) · อดีตรายเดือนครบ (ม.ค. 2025 รายเดือน = รายวัน 273/273)

## 3. สิ่งที่ merge แล้ว

**PR #4**
1. **`reservations-cancelled-by-stay`** — รายงานสั่งมือเท่านั้น ค้นด้วย Stay date range · หัวคอลัมน์ 21 ตัวเหมือน `reservations-cancelled`
   - ไฟล์: `exporter/src/sites/hoteltime/reports/reservations-cancelled-by-stay.ts` · อยู่ใน `MANUAL_ONLY_REPORTS` ไม่อยู่ใน `REPORTS` → ไม่ถูกดึงใน `--report all`, รอบรายวัน/รอบ 4 ชม., baseline, `exporter status`
   - ใช้ได้กับ `--from/--to/--last-days` เท่านั้น · `--daily/--round/--snapshot-slot/--date/--baseline` ถูกปฏิเสธ · `skipDateCoverageCheck: true`
2. **`assertFormAccepted` ล้มเมื่อเจอ `invalid date`** (`formRejectionReason()` ใน `webforms.ts`) — ค้นด้วยวันที่เก่าเกิน 6 เดือนล้มดัง ๆ แทนรายงาน `ok`
3. recon อ่านอย่างเดียว `exporter/recon/hoteltime-cancelled-history-recon.ts` (และ `hoteltime-partial-cancel-recon.ts`, `hoteltime-stay-filter-recon.ts`, `hoteltime-stay-granularity-recon.ts` จาก PR #5)

**PR #5** — ช่วงตั้งแต่วันนี้เป็นต้นไปซอย **รายวัน** (`ChunkStrategy.dailyFromToday`, `planChunks()` ใน `core/order.ts`) · ก่อนวันนี้ยังรายเดือน · ทดสอบ ก.พ. 2027: 603 แถว / 82 การจอง / ครบ 72 จาก 72

**PR #6** — `exporter status` + Discord แจ้ง **รอบ HotelTime ที่ไม่มีผลเลย** (ข้อ 7.1)

## 4. วิธีใช้คำสั่ง

```bash
# ส่วนที่ยังขาด (อนาคต ซอยรายวันให้เอง) — รันบน Ubuntu หลัง git pull main
exporter export --report reservations-cancelled-by-stay --from 30/11/2026 --to 31/12/2027

# ทดสอบช่วงสั้นก่อน
exporter export --report reservations-cancelled-by-stay --from 01/01/2025 --to 31/01/2025
```

- `--from/--to` = ช่วง **เข้าพัก** ไม่ใช่วันยกเลิก · ผลลง `data/hoteltime/backfill/<วัน_เวลา>/` พร้อม `_manifest.json` / `_run.json`
- reservation ที่พักคร่อมช่วงอยู่ได้หลายไฟล์ — ปลายทาง dedupe ด้วยเลขจอง (Gold ทำอยู่แล้ว)
- รายงานเดิม `reservations-cancelled` **ไม่เปลี่ยน** — รอบรายวันค้นด้วยวันยกเลิกต่อไป
- **ห้ามรันช่วง 12:00 และ 19:00** (รอบ export / pipeline) · ต้องเป็นไฟล์ที่ `takenAt` ใหม่กว่า backfill ของ search/ratecode (กฎ reinstated ใน Gold)
- ขอบเขตการรัน: เขียน D1 production ต้องได้รับอนุมัติ (ทำโดย `hoteltime-schema` / ops)

## 5. ผลต่อ Silver / Gold (ฝั่ง `hoteltime-schema`)

- ingest รับ id `reservations-cancelled-by-stay` เป็นชื่อแทนของ `reservations-cancelled` (`REPORT_ALIAS` ใน `pipeline/ingest.py`) · `verify_coverage.py` ไม่นับไฟล์ by-stay เป็นวันครอบคลุมการยกเลิก · เหตุผลและกติกาอยู่ใน `hoteltime-schema/docs/adr/0008-cancelled-by-stay-and-partial-cancellation.md`
- Gold: หนึ่งแถวต่อ (property, reservation_number) จากไฟล์ cancelled ที่ `taken_at` ใหม่สุด · ไม่ใช้ range ของไฟล์ → ไฟล์ซ้ำข้ามช่วงไม่นับซ้ำ
- การยกเลิกเก่าที่ไม่อยู่ใน search/ratecode เป็นแถว Cancelled ใหม่: มี `cancelled_at` + เหตุผล, `created_date`/`reserved_date` เป็น NULL, ไม่มี stay → query นับการจองตามช่องทางจะมียอดในแถว "ว่าง" มากขึ้น · **เอกสารสรุป Gold ของอีกทีมต้องแก้ตามหลังโหลด**
- **ยกเลิกรายห้อง ≠ ยกเลิกทั้งการจอง:** รายงานยกเลิกเป็นรายห้อง ข้อมูลที่โหลดแล้วพบ 4 จาก 737 ใบ (ยกเลิกบางห้อง ห้องที่เหลือ Check-out จริง) · แก้แล้วด้วยกติกา Gold ข้อ 1 (ยังมีห้อง Check-in/Check-out = ไม่ยกเลิกทั้งใบ) **ไม่เปลี่ยน schema** (ตาราง work `ht_gold_w_checkedin`) · **ยังไม่ทำ `cancelled_at` ระดับห้อง** ซึ่งต้อง `push_gold --rebuild` — ยังไม่ได้รับอนุมัติ
- Oracle A1 (`gold/sql/oracles/a1_daily_revenue.sql`) แก้แล้วและผ่าน (38 วัน ต่าง 0) · ข้ามวันที่ไม่มีไฟล์ MTD ติดกันเป็นคู่ (ไม่ใช่ล้ม)

## 6. สถานะงานและที่ยังค้าง

| # | งาน | ฝั่ง | สถานะ |
|---|---|---|---|
| 1 | ingest alias `reservations-cancelled-by-stay` | hoteltime-schema | ✅ ทำแล้ว |
| 2 | `verify_coverage.py` ไม่นับไฟล์ by-stay | hoteltime-schema | ✅ ทำแล้ว |
| 3 | Gold ยกเลิกบางห้อง (กติกาข้อ 1, ไม่เปลี่ยน schema) | hoteltime-schema | ✅ ทำแล้ว |
| 4 | deploy ขึ้น Ubuntu + โหลดประวัติ 2024–2026 | ops / hoteltime-schema | ✅ ทำแล้ว (D1: 2,563 แถว เก่าสุด 2024-05-20) |
| 5 | โหลดส่วนอนาคต (คำสั่งข้อ 4) แล้วรัน pipeline → เพิ่ม ~24 การจอง (2,623 → 2,647) | ops | ⏳ รอสั่ง (นอก 12:00/19:00, ต้องอนุมัติเขียน D1) |
| 6 | ตรวจขอบ 6 เดือนซ้ำ (30/11 ควรรับได้ถึง 30/05/2026) | ops | ⏳ ข้อ 8 |
| 7 | `cancelled_at` ระดับห้อง + `push_gold --rebuild` | hoteltime-schema | ⏸ ยังไม่อนุมัติ |
| 8 | แจ้งเจ้าของโรงแรม: ประวัติยกเลิกย้อนถึง พ.ค. 2024 แล้ว · snapshot 25, 27, 28 พ.ย. หายถาวร | ผู้ประสานงาน | ⏳ |
| 9 | อัปเดตเอกสารสรุป Gold ของอีกทีม (ยอดแถว "ว่าง" เพิ่ม) | dev อีกทีม | ⏳ |
| 10 | uploader (รอบ 12:00 อัปโหลดโฟลเดอร์ค้างเอง) | — | ⏸ เลื่อน (เจ้าของระบบสั่ง) |
| 11 | CI/CD ของ exporter | — | ⏸ เลื่อน (เจ้าของระบบสั่ง) |

> ข้อห้ามเดิมยังใช้กับข้อ 5: ต้องมี ingest alias ก่อน (มีแล้ว) และรันนอกรอบ 12:00/19:00

## 7. ช่องว่างข้อมูล 25–29 พ.ย. 2026 (เรื่องแยกจากการยกเลิก)

| ช่วง | สิ่งที่เกิด | ผล |
|---|---|---|
| 25–26/11 | HotelTime DNS ล่มบน Ubuntu | snapshot 25/11 หายถาวร · ข้อมูลรายวันเติมย้อนแล้ว |
| 25–28/11 | FoodStory DNS ล่ม | snapshot หายถาวร · ข้อมูลรายวันเติมย้อนแล้ว |
| 27/11 ~12:11 – 29/11 ~08:07 (เวลาไทย) | **รอบ HotelTime ไม่รัน**: 27/11 มีแค่รอบ 08 กับ 12 (ไม่มี 16, 20, 23) · 28/11 ไม่มี `@round-HH` และไม่มีไฟล์ MTD · รอบกลับมา 29/11 08:07 | snapshot ฉบับสิ้นวัน 27/11 และทั้งวัน 28/11 หายถาวร |

- Bronze `daily/2026-11-27` และ `2026-11-28` **ไม่ได้หายหรือถูกแทนที่** (ตรวจจากสำเนา Ubuntu ที่ผู้ใช้ส่งมา) — รอบแค่ไม่รัน · ข้อสรุปเดิมของเอกสารนี้ที่ว่า "โฟลเดอร์ถูกแทนที่" ผิด
- `exporter status` แสดง `snapshot 0/27` สำหรับ 27/11 เพราะกฎ ADR-0014 นับ snapshot ของวัน = ฉบับรอบ 23:00 เท่านั้น (ไม่ใช่ข้อมูลหาย)
- ผลต่อ Gold: oracle A1 ข้าม 27–28/11 (ไม่ใช่ล้ม) · รายได้ Gold ของสองวันนั้นมาจากไฟล์รายวันที่ครบ
- **สาเหตุที่รอบไม่รัน: ยังไม่ยืนยัน** — ผู้ใช้จำได้ว่า ethernet ของ server มีปัญหาช่วงนี้ (สันนิษฐาน) · ตรวจได้จาก `journalctl -k | grep -i "link\|eth"`, `uptime`/`last reboot`, Windmill `/runs` ของ 27/11 บ่ายถึง 29/11 เช้า · **เจ้าของระบบตัดสิน 2026-11-30: ปล่อยไว้ก่อน ไม่เร่งตรวจ**

### 7.1 สิ่งที่ merge แล้ว (PR #6) และสิ่งที่ยังไม่มี

- `exporter status`: รอบที่เปิดใน `HOTELTIME_ROUNDS` พ้นหน้าต่างเวลาแล้วแต่ไม่มีผล `@round-HH` = "รอบไม่มีผล" · ของเมื่อวาน/วันนี้ = ปัญหา, เก่ากว่า = บอกเฉย ๆ (ย้อนถ่ายไม่ได้) · วันที่รอบ 23:00 ขาดแต่รอบอื่นมีผล แสดง "snapshot ฉบับสิ้นวัน (รอบ 23:00) ไม่มี · มีผลรอบ 08, 12" แทน 0/N
- Discord: alert ต่อวัน/รอบ (`round@<site>@<day>@<HH>`) ไม่ส่งซ้ำ · ทดสอบกับข้อมูลจริง: เช้า 29/11 จะแจ้ง 28/11 ครบ 5 รอบ
- **ข้อจำกัด:** Discord ส่งได้เมื่อมีรอบ export รันอยู่เท่านั้น — ถ้าเครื่อง/Windmill/เครือข่ายล่มทั้งหมด **ไม่มีอะไรส่งเลย** (ตัวเฝ้าบนเครื่องเดียวกันไม่ช่วยเพราะส่ง Discord ไม่ได้) · ตัวเฝ้าภายนอก (dead-man's switch: Windmill ping บริการภายนอกหลังจบรอบ) **เลื่อนไว้โดยเจ้าของระบบ**
- ข้อแลกเปลี่ยนที่รู้: เมื่อเพิ่มรอบใหม่ใน `HOTELTIME_ROUNDS` รอบนั้นของวันนี้จะถูกนับว่าขาดจนกว่าจะรันครั้งแรก
- งานฝั่ง exporter ที่ `hoteltime-schema` ขอและยังไม่ได้ทำ: ฟิลด์ความล้มเหลวระดับรอบใน `_run.json` (`kind`: login/dns/network/other), เช็ก DNS ก่อนรัน + retry/backoff, บันทึก `chunks {total, withData, empty}`, `status` ภาษาอังกฤษ — ข้อที่เพิ่ม key ใน `_run.json` ต้องแจ้งชื่อ key ให้ `hoteltime-schema` ก่อน merge

## 8. ตรวจขอบ 6 เดือนซ้ำ (recon อ่านอย่างเดียว บนเครื่องที่มี `.env` ของ HotelTime)

```bash
cd exporter
node recon/hoteltime-cancelled-history-recon.ts /path/out.json 30/05/2026:30/05/2026,29/05/2026:29/05/2026
# แต่ละช่วงรายงาน rows, invalidDate, mandatory — invalidDate=true แปลว่าหน้าไม่รับวันที่นั้น
```

ถ้าขอบเลื่อนตามวัน วันที่ 30/11 ควรรับ 30/05 และปฏิเสธ 29/05 (วัดครั้งแรกเมื่อ 27/11: รับ 27/05, ปฏิเสธ 26/05)

## 9. ตรวจผลใน D1 (SQL — Cloudflare dashboard → D1 → `chaweng-db` → Console ทีละคำสั่ง · SELECT อย่างเดียว)

> คอลัมน์สถานะคือ `status_code` (ไม่ใช่ `status`)

```sql
-- ภาพรวมการยกเลิก (ปัจจุบัน 2,563 เก่าสุด 2024-05-20 · หลังโหลดส่วนอนาคตควรเพิ่มราว 24 การจอง)
SELECT COUNT(*) AS cancelled_rows, MIN(cancelled_at) AS first_cancel, MAX(cancelled_at) AS last_cancel, SUM(cancelled_at IS NULL) AS null_cancelled_at FROM ht_gold_reservation WHERE status_code = 'Cancelled';
```
```sql
-- รายเดือน (ต้องไม่มีเดือนว่างตั้งแต่ 2024-05)
SELECT substr(cancelled_at, 1, 7) AS month, COUNT(*) AS n FROM ht_gold_reservation WHERE status_code = 'Cancelled' GROUP BY 1 ORDER BY 1;
```
```sql
-- เลขจองซ้ำ (ต้องได้ 0 แถว)
SELECT property_id, reservation_number, COUNT(*) AS n FROM ht_gold_reservation GROUP BY 1, 2 HAVING n > 1;
```
```sql
-- เทียบสองนิยามของ "ยกเลิก" (ไม่ควรต่างกันมาก) · นิยามที่ใช้ตรวจ: cancelled_at IS NOT NULL AND reinstated_seen_at IS NULL และ join ด้วย property_id คู่กับเลขจอง
SELECT sum(status_code = 'Cancelled') AS by_status_code, sum(cancelled_at IS NOT NULL AND reinstated_seen_at IS NULL) AS by_cancelled_at FROM ht_gold_reservation;
```
```sql
-- ยกเลิกแต่ยังมี stay (ตัวอย่าง — ใช้ดูยกเลิกรายห้อง; หลังกติกาข้อ 1 การจองที่ยังมีห้อง Check-out ไม่ควรเป็น Cancelled)
SELECT r.reservation_number, r.status_code, r.cancelled_at, count(*) AS stay_rows FROM ht_gold_reservation r JOIN ht_gold_stay s USING (property_id, reservation_number) WHERE r.cancelled_at IS NOT NULL AND r.reinstated_seen_at IS NULL GROUP BY r.property_id, r.reservation_number LIMIT 50;
```
```sql
-- สถานะ build / oracle
SELECT * FROM ht_gold_build LIMIT 3;
```
```sql
SELECT * FROM ht_gold_oracle_result LIMIT 5;
```

เกณฑ์ผ่าน: ไม่มีเดือนว่างระหว่าง 2024-05 ถึงปัจจุบัน · ไม่มีแถวซ้ำ · oracle A1 ผ่าน

## 10. ข้อควรรู้

- ไฟล์ manifest ของ by-stay: `range` คือ **ช่วงเข้าพัก**, `filterColumn` ยังเป็น `Cancelled` (ไม่มีส่วนไหนใน Silver/Gold/oracle อ่านค่านี้)
- รอบรายวันที่ค้นด้วยวันยกเลิกอยู่ในหน้าต่าง 6 เดือนเสมอตราบที่รันต่อเนื่อง · ถ้าหยุดเกิน 6 เดือน ต้องใช้แกน Stay เติม
- การแก้ `invalid date` ทำให้ `reservations-cancelled` ที่ backfill ช่วงเก่าเกิน 6 เดือน **ล้ม** (ตั้งใจ) — ใช้ by-stay แทน
- การยกเลิก 4 รายการช่วงเช้าตรู่ 1 มิ.ย. ถูกเติมโดยการโหลด by-stay · แถวช่วง 21–23 ต.ค. มีที่ระดับ reservation
- ยังไม่มี CI ใน repo (ผู้ใช้เลื่อนไว้) — ทดสอบด้วย `npm test` ใน `exporter/` (747 ผ่าน, 1 ข้าม) และ `tsc --noEmit`
- Ingest ไม่อ่าน `daily/*/_superseded/` — ถ้า rebuild Silver ทั้งหมดจะเสียไฟล์เวอร์ชันกลาง ~270 ไฟล์ที่ Silver ปัจจุบันมี · อย่า rebuild โดยไม่จำเป็น
