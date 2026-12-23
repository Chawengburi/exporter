# อัปเดตเครื่อง Ubuntu — เปิดรอบอัตโนมัติของ SARA (เป้าหมาย: เริ่มนับ 28 ธ.ค. 2026)

เครื่องนี้ = เครื่อง production เครื่องเดียว ถ้าอะไรไม่ตรงกับ "ควรเห็น" ให้**หยุด**แล้วส่งรูปหน้าจอให้ผู้พัฒนา (ห้ามส่งไฟล์ข้อมูล, `.env`, `.admin-password`, token) · ไฟล์ของ SARA มีชื่อพนักงาน อย่าถ่ายรูปเนื้อหาในไฟล์

ทำวันที่ **27 ธ.ค.** นอกช่วงที่รอบกำลังรัน: หลีกเลี่ยงนาที :00–:59 ของชั่วโมง 04 08 12 16 20 23 (รอบ, retry และ pipeline) ยกเว้นขั้นที่ 3 ที่ต้องอยู่ในช่วงรอบ
· เลื่อนวัน: บอกผู้พัฒนาก่อน เพราะวันที่ในสวิตช์ต้องเป็น**วันถัดจากวันที่ทำขั้นที่ 4**

## ขั้นที่ 1 — อัปเดตโดยยังไม่เปิด SARA

```bash
cd ~/chawengburi-exporter && git rev-parse --short HEAD   # จดเลขนี้ไว้
git pull && bash deploy/ubuntu/install.sh
```

ควรเห็น: `SARA is switched off … no SARA job is registered` และ `the worker group "custom_sara" now listens on the tag chromium-sara` · ไม่มีบรรทัด `Switched off the schedule of …`

## ขั้นที่ 2 — ใส่รหัส SARA (เจ้าของทำเอง)

```bash
nano ~/chawengburi-exporter/exporter/.env
```

เพิ่มสองบรรทัด `SARA_USERNAME=...` และ `SARA_PASSWORD=...` แล้วบันทึก (Ctrl+O, Enter, Ctrl+X)

## ขั้นที่ 3 — ลองหนึ่งรอบใน worker ของ SARA

ทำในช่วง 12:00–13:59, 16:00–17:59 หรือ 20:00–21:59 · ดึงข้อมูลอย่างเดียว ไม่แก้อะไรในเว็บ

```bash
cd ~/chawengburi-exporter/windmill
sed 's/@SARA_ROUND_HOURS@/04 08 12 16 20 23/' scripts/sara_export_round.sh | docker compose exec -T windmill_worker_custom_sara bash; echo "exit ${PIPESTATUS[1]}"
ls -l ~/chawengburi-exporter/exporter/data/sara/daily/2026-12/$(TZ=Asia/Bangkok date +%F)/
```

ผ่านเมื่อครบทุกข้อ:
- `exit 0`, `"code": "exported"` และ `list-of-requests@round-…` มี `"status": "ok"`
- ไฟล์ `sara__….csv` เป็นของผู้ใช้เครื่องนี้ ไม่ใช่ `root`

`round_window_passed` หรือ `nothing_to_do` ได้ `exit 0` เหมือนกัน แต่แปลว่า**ยังไม่ได้ดึง** · ถ้า login ไม่ผ่าน: ตรวจขั้นที่ 2 แล้วลองใหม่ใน**รอบถัดไป** (รอบเดิมจะไม่ login ซ้ำ)

🔴 ไม่ผ่าน = หยุดตรงนี้ ยังไม่มีอะไรของ SARA รันเอง และ Site อื่นไม่กระทบ

## ขั้นที่ 4 — เปิด

1. แจ้งผู้พัฒนาว่าขั้นที่ 3 ผ่าน → ผู้พัฒนา push commit ที่เปิดสวิตช์
2. บนเครื่อง:

   ```bash
   cd ~/chawengburi-exporter && git pull && bash deploy/ubuntu/install.sh
   ```

ควรเห็น: `Created the script … sara_export_round` และ `Set the schedule of … sara_export_round…` 12 บรรทัด · บรรทัดสรุปมี `SARA: 04:00, 08:00, 12:00, 16:00, 20:00, 23:00` · ไม่มี `Switched off the schedule of …`

3. http://localhost:8000/workers: กลุ่ม `custom_sara` มี `Tags: chromium-sara`
4. http://localhost:8000/schedules: `sara_export_round` เปิดอยู่ 12 ตัว · ของ HotelTime และ FoodStory ยังอยู่ครบและเปิดเหมือนเดิม

## ขั้นที่ 5 — เฝ้า 6 รอบแรก

รอบเริ่มเองทันทีหลังขั้นที่ 4 · หลังแต่ละรอบดูหน้า http://localhost:8000/runs (งาน `sara_export_round` สีเขียว ปกติไม่ถึงหนึ่งนาที) และรัน `exporter status`

| รอบ | ผล | หมายเหตุ |
|---|---|---|
| 04 | | รอบทดลอง ล้มแล้วไม่นับเป็นปัญหา |
| 08 | | |
| 12 | | |
| 16 | | |
| 20 | | |
| 23 | | ต้องได้ List of Requests + ตารางสรุป 6 ใบ (Checklist และ SLA ขึ้นว่า "ว่าง" หลังอัปเดตใบ 08) มีสรุป SARA ใน Discord และจบก่อนเที่ยงคืน |

วัด RAM ตอนทุก Site รันพร้อมกัน: รันคำสั่งนี้ก่อนต้นรอบราวหนึ่งนาที (ใช้เวลา 5 นาที) แล้วจดเลข · ก่อนเปิด SARA เหลือราว 20 GiB

```bash
for i in $(seq 60); do free -m | awk '/^Mem/ {print $7}'; sleep 5; done | sort -n | head -1   # RAM ว่างต่ำสุด หน่วย MiB
```

## หยุดหรือถอยกลับ

- **เร็วที่สุด:** หน้า http://localhost:8000/schedules ปิดทั้ง 12 ตัวของ `sara_export_round` · setup ครั้งถัดไปไม่เปิดคืน · ยืนยันว่า schedule ของ HotelTime และ FoodStory ยังเปิด และรอบถัดไปของทั้งสองรันตามปกติ
- **ปิดถาวร:** ผู้พัฒนาตั้งสวิตช์กลับเป็น `null` แล้ว `git pull && bash deploy/ubuntu/install.sh` · ถ้าปิดแค่ในหน้าเว็บ `exporter status` จะฟ้องว่ารอบ SARA ขาด
- ไฟล์ที่ดึงแล้วไม่หาย
