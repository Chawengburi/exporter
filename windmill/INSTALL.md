# windmill — คู่มือติดตั้ง

บันทึกขั้นตอนจริงที่ทำสำเร็จแล้วบนเครื่อง dev (macOS) ตอนทำใบ 01–04 ของ
`.scratch/windmill-trial-pms-export-daily/` — ไม่ใช่แผนสมมติ ทุกคำสั่งรันจริงมาแล้วอย่างน้อยหนึ่ง
รอบ ใช้ไฟล์นี้ตอนย้ายขึ้น**เครื่องกลาง** (โน้ตบุ๊กของบริษัทที่อาจลง Linux OS — คนละเครื่องกับโฮสต์
Hostinger ที่รัน openClaw) หรือติดตั้งซ้ำบนเครื่องอื่น

**สถานะ:** ทดลอง (trial) — ดู [`.scratch/windmill-trial-pms-export-daily/spec.md`](../.scratch/windmill-trial-pms-export-daily/spec.md)
สำหรับขอบเขตและเหตุผลของการตัดสินใจแต่ละข้อ

---

## 0. สิ่งที่ต้องแก้เมื่อย้ายเครื่อง vs สิ่งที่ใช้ได้เลย

**ต้องแก้ก่อนใช้บนเครื่องใหม่:**

| อะไร | อยู่ตรงไหน | แก้ยังไง |
|---|---|---|
| `WM_IMAGE`, `POSTGRES_PASSWORD`, `DATABASE_URL` | `windmill/.env` (ไม่ commit) | copy จาก `.env.example` แล้วตั้งรหัสผ่านใหม่ถ้าเครื่องนั้นไม่ใช่เครื่องส่วนตัว |
| path ของ mount `../exporter` | `windmill/docker-compose.yml` service `windmill_worker_custom` | สมมติว่า `exporter/` เป็น sibling directory ของ `windmill/` ที่ root เดียวกันของ repo — ถ้า clone repo ทั้งก้อนไปที่เดียวกันจะใช้ได้เลย ไม่ต้องแก้ |
| credential ของ HotelTime | `exporter/.env` (ไม่ commit, คนละไฟล์กับ `windmill/.env`) | copy จาก `exporter/.env.example` แล้วใส่ค่าจริง — ดู [`exporter/specs/06`](../exporter/specs/06-spec-credentials-and-session.md) |
| Windmill admin login | ตั้งตอน First Time Setup (§ 3) ไม่ได้ commit ที่ไหน | จำ credential ที่ตั้งไว้เอง — 🔴 ดูหมายเหตุ § 6 เรื่อง `permissioned_as` |
| `permissioned_as` ของ schedule | เก็บใน Postgres ของ Windmill เอง ไม่ใช่ git | ต้องเท่ากับ user ที่ล็อกอินตอนตั้ง schedule จริง (§ 6 อธิบายว่าทำไม) |
| worker group "custom" ต้องฟัง tag `chromium` | เก็บใน Postgres ของ Windmill เอง ไม่ใช่ git | ตั้งใหม่ทุกครั้งที่ขึ้นเครื่องใหม่ (§ 4) — `docker compose up` อย่างเดียวไม่พอ |
| เนื้อหา script `pms_export_daily` | เก็บใน Postgres ของ Windmill เอง ไม่ใช่ git | สร้างใหม่ตาม § 5 (มีเนื้อหาสคริปต์แปะให้ทั้งก้อน) |

**สามแถวที่เก็บใน Postgres ของ Windmill (`permissioned_as`, worker group "custom", script) + รหัส admin:** `node windmill/setup.mjs`
ทำให้ทั้งหมด (ดูทางลัดด้านล่าง) — ไม่ต้องคลิกหน้าเว็บ

**ใช้ได้เลยไม่ต้องแก้:** `docker-compose.yml` ทั้งไฟล์ (นอกจาก path ด้านบน), `Caddyfile`,
`worker-custom/Dockerfile` — ทั้งหมด version-pinned และไม่มีอะไรเฉพาะเครื่องนี้

---

## 1. Prerequisites

- Docker + Docker Compose v2 (ทดสอบกับ Docker Desktop บน macOS) — `docker compose version`
- `exporter` ต้อง `npm install` เสร็จแล้วบน host เดียวกัน (มี `exporter/node_modules/`
  พร้อมใช้) — windmill ไม่ได้ตั้งค่าโปรเจกต์นั้นให้ ดู [`exporter/README.md`](../exporter/README.md)
- `exporter/.env` ต้องมี credential จริงของ HotelTime อยู่แล้ว (ดูตาราง § 0)
- พอร์ต `8000` ว่างบนเครื่อง (หรือแก้ `docker-compose.yml` service `caddy` เป็นพอร์ตอื่น)

## 2. ตั้งค่า `.env`

```bash
cd windmill
cp .env.example .env
```

ค่าเริ่มต้นใช้ได้เลยสำหรับ trial บนเครื่องส่วนตัว (`POSTGRES_PASSWORD=changeme` — Postgres ไม่ถูก
publish ออก host เลย ดู § 7) เปลี่ยนได้ถ้าต้องการ แต่ต้องแก้ทั้ง `POSTGRES_PASSWORD` และ
`DATABASE_URL` ให้ตรงกัน (คอมเมนต์ในไฟล์อธิบายไว้แล้ว)

## ⚡ ทางลัด: ตั้งค่าข้อ 4–6 ด้วยคำสั่งเดียว (2026-10-12)

หลัง `docker compose up -d` (ข้อ 3) รัน **`node windmill/setup.mjs`** แทนการคลิกหน้าเว็บข้อ 4–6 — เปลี่ยนรหัส
`admin@windmill.dev` จาก `changeme` เป็นรหัสสุ่ม (เก็บใน `windmill/.admin-password` สิทธิ์ 600 ไม่อยู่ใน git), ผูก tag `chromium`
ให้ worker "custom", deploy สคริปต์จาก `windmill/scripts/*.sh` เป็น `u/<ผู้ตั้ง>/pms_export_daily` (HotelTime) และ
`u/<ผู้ตั้ง>/foodstory_export_daily` (FoodStory — ต้องมี `TWOCAPTCHA_API_KEY` ใน `exporter/.env`, เพดานเวลา 1 ชม.) พร้อม `..._catchup` ของแต่ละตัว,
ตั้ง schedule 12:00 และ 15:00/18:00 (Asia/Bangkok) ทั้งสอง Site โดย "Permissioned as" เป็นผู้ที่รันเสมอ · รันซ้ำได้ (ไม่มีอะไรเปลี่ยน = ไม่แตะ) · แก้สคริปต์ใน
repo แล้วรันซ้ำ = deploy เวอร์ชันใหม่ · บน Ubuntu `deploy/ubuntu/install.sh` เรียกให้เองหลังเปิด Windmill · ทดสอบด้วย
`bash windmill/test-setup-in-docker.sh` (Windmill ชุดแยก พอร์ต 18000 ลบทิ้งเองหลังจบ) · ข้อ 4–6 ด้านล่างเก็บไว้เป็นทางสำรอง/อธิบายที่มา

## 3. เปิด stack หลัก + ล็อกอินครั้งแรก

```bash
docker compose up -d
docker compose ps   # ต้องเห็น 9 service ขึ้นครบ: db (healthy), windmill_server,
                     # windmill_worker, windmill_worker_custom (+ _fs, _sara), windmill_worker_native,
                     # windmill_extra, caddy
```

🔴 **`windmill_worker_custom` ขึ้นเองตั้งแต่ก้าวนี้แล้ว** ไม่ต้องรอ § 4 — เพราะมันไม่มี
`replicas: 0`/`profiles` กันไว้เหมือน `windmill_indexer` คำสั่งเดียวกันนี้จะ build image ของมัน
(ตาม `worker-custom/Dockerfile`) และเริ่ม container ให้เลย (อาจใช้เวลานานกว่าตัวอื่นรอบแรก
เพราะต้องดาวน์โหลด Chromium) § 4 มีไว้แค่ขั้นตอน UI ที่ยังไม่เกิดขึ้นอัตโนมัติ (ผูก tag
`chromium`) ไม่ใช่การ build/start ซ้ำ

เปิด `http://localhost:8000` — หน้า login จะ prefill credential เริ่มต้น
`admin@windmill.dev` / `changeme` ให้เอง กด "Log in" แล้วจะเจอหน้า **First Time Setup** — กด
**"Skip"** (trial นี้ไม่ต้องตั้งค่า instance-level ใด ๆ) จากนั้นเลือก workspace **"Admins"**

🔴 **เปลี่ยน credential เริ่มต้นทันทีถ้าเครื่องนี้ไม่ใช่เครื่องส่วนตัวคนเดียว** — ดู § 6 ด้วยว่า
การเปลี่ยน/ลบ user ภายหลังจะกระทบ schedule ที่ตั้งไว้แล้วยังไง

## 4. ผูก tag `chromium` ให้ custom worker

`windmill_worker_custom` ควรขึ้นมาแล้วตั้งแต่ § 3 (ถ้ายังไม่ขึ้นหรือแก้ Dockerfile ใหม่ ค่อยสั่ง
`docker compose up -d --build windmill_worker_custom` เพื่อ build/start ซ้ำ) — ส่วนที่เหลือของ
ขั้นนี้เป็นขั้นตอน **UI ล้วน ๆ ที่ต้องทำผ่านมือทุกครั้งที่ขึ้นเครื่องใหม่ ไม่มีทางทำให้อัตโนมัติ
ผ่าน docker compose ได้เลย:**

1. เข้า `http://localhost:8000/workers?workspace=admins`
2. คลิก tab **"custom"** (จะโผล่มาเองหลัง container ขึ้นแล้ว)
3. กด **"Create config"**
4. ที่ "Tags to listen to" กด **"Select items"** แล้วเลือก **`chromium`** (เป็น tag สำเร็จรูป
   ที่ Windmill เตรียมไว้สำหรับ worker ที่มี browser ติดมาด้วย ไม่ต้องพิมพ์เอง)
5. กด **"Apply changes"** — ต้องเห็น toast "Configuration set" และกลุ่ม "custom" แสดง
   `Tags: chromium`

ทดสอบว่า Node + Playwright + Chromium ใช้งานได้จริงในตัว worker นี้ (ไม่ต้องพึ่ง exporter):
สร้าง script ใหม่ ภาษา Bash ตั้ง tag เป็น `chromium` แล้ววาง

```bash
#!/bin/bash
set -euo pipefail
echo "node version:"
node --version
echo "chromium launch test:"
node -e "
const { chromium } = require('/opt/playwright-probe/node_modules/playwright');
(async () => {
  const browser = await chromium.launch();
  console.log('chromium launched, version:', browser.version());
  await browser.close();
})();
"
```

กด Test — ควรเห็น `node version: v24.20.0` (หรือใหม่กว่า ดู engines.node ของ
`exporter/package.json`) และ `chromium launched, version: ...` ใน log ภายในไม่ถึง 1 วินาที
(ไม่มีการดาวน์โหลดซ้ำ เพราะ browser ถูก bake ไว้ในอิมเมจตอน build แล้ว)

## 5. Deploy script ที่เรียก exporter จริง

Mount ของ `exporter` เข้ามาอยู่ใน `docker-compose.yml` แล้ว (service `windmill_worker_custom`)
— ตรวจสอบก่อนว่า worker มองเห็นไฟล์จริง:

```bash
docker compose exec -T windmill_worker_custom sh -c "
cd /workspace/exporter &&
test -f .env && echo '.env: OK' || echo '.env: MISSING' &&
test -d node_modules && echo 'node_modules: OK' || echo 'node_modules: MISSING — รัน npm install ใน exporter/ บน host ก่อน'
"
```

สร้าง script ใหม่ในหน้า Windmill: ภาษา **Bash**, tag **`chromium`**, path
`u/<your-username>/pms_export_daily` (ปรับ owner ตาม user จริงของเครื่องนั้น) เนื้อหา:

> ชื่อ path `pms_export_daily` คงชื่อเดิมไว้โดยตั้งใจหลัง rename `pms-export` → `exporter`
> (2026-09-28) — แก้แค่เนื้อหาบรรทัด `cd` ไม่เปลี่ยน path เพราะ schedule ผูกกับ path นี้ ถ้าเปลี่ยน
> ต้องสร้าง schedule ใหม่และเสี่ยงกับดัก "Permissioned as" ใน § 6

```bash
#!/bin/bash
set -euo pipefail
cd /workspace/exporter
node src/index.ts export --report all --daily --json
```

ผลของแต่ละวันลงคลังผลลัพธ์ `exporter/data/hoteltime/daily/<YYYY-MM>/<YYYY-MM-DD>/` บน host ตรง ๆ
(ADR-0005 — mount `data/` แบบ `:rw` ใน docker-compose) · **เดิมสคริปต์มีขั้น `cp -r downloads/.` ไป
`downloads-archive/<วันที่>/` ท้ายสคริปต์ — เลิกแล้ว 2026-10-07** เพราะก๊อปไฟล์ที่ไม่เปลี่ยนซ้ำทุกวัน (337MB
ใน 15 วัน) และไม่รันเลยถ้ามีใบล้มแม้ใบเดียว ถ้าสคริปต์บน Windmill ของเครื่องไหนยังมีสองบรรทัดนั้น ต้องลบออก
**ก่อน** recreate worker ด้วย mount ชุดใหม่ ไม่งั้น `cp` จะเขียนลง mount ที่เป็น `:ro` แล้ว job ล้ม

การเรียก `exporter` เป็น black-box ไม่มีการแปลงผลลัพธ์ — exit code ที่ตัดสินสถานะ job ของ Windmill มาจาก
`node src/index.ts export ...` โดยตรง: `0` = ผ่านหมด, `2` = ผ่านบางใบ (ไฟล์ของใบที่ผ่านอยู่ครบในโฟลเดอร์
ของวันนั้น ดูใบที่ล้มใน `_summary.txt`), `1` = ไม่ได้อะไรเลยหรือตั้งค่าผิด · 2 กับ 1 ทำให้ job ขึ้นล้ม
โดยตั้งใจ เพื่อให้มีคนเห็น

กด **Deploy** (ไม่ใช่แค่ Test) เพื่อให้มี deployed path ถาวรให้ schedule (§ 6) ชี้ไปหาได้

## 6. ตั้ง schedule

เข้า `/schedules` → **New schedule** → เลือก script จาก § 5 → ตั้ง cron ตามที่ต้องการ (ตัวอย่างที่
ใช้จริง: `0 0 12 * * *` = เที่ยงวันทุกวัน, timezone `Asia/Bangkok`) → **Save**

🔴 **กับดักที่เจอจริง — schedule เงียบ ๆ ไม่ deploy สำเร็จ (404 โดยไม่บอกเหตุผลใน UI):**
ฟิลด์ **"Permissioned as"** ของ schedule ผูกกับ user ที่ล็อกอินตอนสร้าง/แก้ schedule ครั้งล่าสุด
ถ้า user คนนั้นถูกลบ/เปลี่ยนภายหลัง (เช่น สร้าง admin account ใหม่ทับของเดิม) **ทุกการแก้
schedule นั้นในอนาคตจะ fail ด้วย `404`** โดย error ใน browser console/UI ไม่บอกสาเหตุ ต้องเช็ค
`docker compose logs windmill_server` หา log บรรทัด `Not found: user <ชื่อ> not found in
workspace <ชื่อ>` ถึงจะรู้ — และที่ร้ายกว่านั้นคือ **schedule ที่ permissioned_as ชี้ไปหา user
ที่หายไปแล้ว จะรันไม่สำเร็จเองด้วย** ไม่ใช่แค่ตอนแก้ไข

วิธีแก้เมื่อเจอ: เปิด edit schedule → คลิก dropdown "Permissioned as" → เลือก user ปัจจุบันที่
ล็อกอินอยู่ (จะมีป้าย "(me)" กำกับ) → Save ใหม่

**ยืนยันว่า deploy สำเร็จจริง อย่าเชื่อแค่หน้า UI** เพราะเคยเจอเคสที่ UI ค้างสถานะ "unsaved
changes" ทั้งที่กด Save ไปแล้วหลายรอบ — เช็คตรงจาก Postgres ของ Windmill เองให้ชัวร์:

```bash
docker compose exec -T db psql -U postgres -d windmill -c \
  "SELECT path, schedule, enabled, edited_by, permissioned_as FROM schedule WHERE path = '<schedule path>';"
# ตัวอย่างจริงจาก trial นี้: path = 'u/admin/pms_export_daily'
```

### ทดสอบเส้นทางล้มเหลว (ทำก่อนปล่อยจริงเสมอ)

1. สำรอง `.env` ของ `exporter`: `cp exporter/.env /tmp/exporter-env-backup`
2. แก้ credential ผิดชั่วคราว เช่น `sed -i.bak 's/^HOTELTIME_PASSWORD=.*/HOTELTIME_PASSWORD=wrong-for-test/' exporter/.env`
3. เข้าหน้า script ที่ deploy แล้ว (ไม่ใช่หน้า schedule) กด **"Run"** จริง (ไม่ใช่ "Test" ซึ่งเป็น
   preview run) — ควรเห็นผล `ok:false` พร้อม `LoginError` ต่อรายงาน และหน้า run แสดง
   **"Failed after ..."**
4. คืนค่า `.env` กลับทันที: `cp /tmp/exporter-env-backup exporter/.env` แล้วยืนยันด้วย
   `cmp exporter/.env /tmp/exporter-env-backup` (**อย่าใช้ `diff`** — มันพิมพ์รหัสผ่านจริง
   ออกมาเป็น plaintext ให้เห็น `cmp` บอกแค่ว่าไฟล์เหมือน/ต่างกันพอ)
5. ลบไฟล์ backup: `rm -f /tmp/exporter-env-backup`

### รอบเก็บตก 15:00 / 18:00 (เพิ่ม 2026-10-07)

รายงาน snapshot (arrivals, departures, in-house-guests, housekeeping ฯลฯ) ถ้าล้มตอนเที่ยงแล้วไม่ถ่ายซ้ำในวันเดียวกัน
จะหายถาวร (ADR-0003) จึงมีรอบเก็บตก — **คำสั่งเดียวกับรอบเที่ยง** (ADR-0008, 2026-10-14): ทุกรอบทำเฉพาะที่ยังไม่สำเร็จ
(รายงานตามวันของเมื่อวาน + วันที่ขาดตั้งแต่วันเริ่มใช้งาน ครั้งละ 3 วัน และรายงาน snapshot ของวันนี้) — ถ้าไม่มีงานค้างจะจบทันทีโดยไม่เปิด
เบราว์เซอร์ (exit 0) · ถ้าเครื่องหลับตอนเที่ยง รอบนี้ก็ทำงานของรอบเที่ยงให้เอง

> 🔴 **script เก็บตกที่ตั้งก่อน 2026-10-14 มี `--retry-failed`** — flag นี้เลิกใช้แล้ว ใส่มา = job ล้มทันที (`--retry-failed เลิกใช้แล้ว`)
> ทุกรอบ 15:00/18:00 · เช็ค: `docker compose exec -T db psql -U postgres -d windmill -At -c "SELECT DISTINCT ON (path) path, content FROM script
> WHERE path LIKE '%pms_export%' ORDER BY path, created_at DESC;"` · แก้: เปิด script ในหน้าเว็บ ลบ `--retry-failed` ออก (ให้ตรงกับ
> `windmill/scripts/pms_export_daily_catchup.sh`) แล้วกด **Deploy** · เครื่องที่ตั้งด้วย `node windmill/setup.mjs` รัน setup ซ้ำก็ได้

1. สร้าง script ใหม่ (Bash, tag `chromium`) path `u/<your-username>/pms_export_daily_catchup`:

   ```bash
   #!/bin/bash
   set -euo pipefail
   cd /workspace/exporter
   node src/index.ts export --report all --daily --json
   ```

2. กด **Deploy** แล้วตั้ง schedule ให้ script นี้: cron `0 0 15,18 * * *` timezone `Asia/Bangkok`
   (ระวังกับดัก "Permissioned as" ด้านบน — สร้าง/แก้ด้วย user ที่ยังอยู่จริงใน workspace)
3. ตรวจว่า schedule ใช้งานได้จริง (UI ไม่บอกเหตุผลเวลา deploy schedule ไม่สำเร็จ — ดูกับดักด้านบน):

   ```bash
   docker compose exec -T db psql -U postgres -d windmill -c \
     "SELECT path, schedule, timezone, enabled FROM schedule WHERE script_path LIKE '%pms_export_daily_catchup';"
   ```

4. กด **Run** script เก็บตกเองหนึ่งครั้งหลังรอบเที่ยงที่ผ่านหมด — ต้องจบเร็ว (ไม่กี่วินาที ไม่เปิดเบราว์เซอร์) และผล
   JSON เป็น `"code": "nothing_to_do"`

**งานของ Site เดียวกันไม่รันซ้อนกัน แต่คนละ Site รันพร้อมกันได้ (2026-12-17):** มี Chromium worker สามตัว (ตัวที่สามคือ `windmill_worker_custom_sara` ของ SARA, tag `chromium-sara` ว่างจนกว่าจะเปิด SARA) — `windmill_worker_custom` (group `custom`, tag `chromium`) รับงาน HotelTime
และ pipeline ของ HotelTime, `windmill_worker_custom_fs` (group `custom_fs`, tag `chromium-foodstory`) รับงาน FoodStory และ pipeline ของ FoodStory · ตัวละ 1 replica จึงทำทีละ job ต่อ Site
(ไม่เขียน `_run.json` ของวันเดียวกันพร้อมกัน, pipeline ไม่ชน lock) · `node windmill/setup.mjs` ผูก tag ให้ทุก group และตั้ง tag ของสคริปต์ตาม Site
⚠️ ห้ามเพิ่ม replica ของตัวใดตัวหนึ่งโดยไม่จำกัด concurrency ของสคริปต์ก่อน · ใช้ RAM ได้สูงสุด 2 GB ต่อตัว (เครื่อง Ubuntu มี ~24 GB ว่าง) · หลัง `git pull` ต้อง `docker compose up -d` ให้ worker ขึ้นครบทุกตัว แล้วรัน `node windmill/setup.mjs`

### เปิดรอบอัตโนมัติของ SARA (exporter-sara)

ค่าเริ่มต้นคือ**ปิด**: `docker compose up -d` เปิด worker `windmill_worker_custom_sara` ไว้เฉย ๆ และ `setup.mjs` ผูก tag `chromium-sara` ให้ แต่ไม่สร้างสคริปต์หรือ schedule ของ SARA

1. อัปเดตโปรแกรมทั้งที่สวิตช์ยังปิด: `git pull && bash deploy/ubuntu/install.sh` (เปิด worker ใหม่และรัน `setup.mjs` ให้ · worker ใช้ image เดิม ไม่ต้อง build) ·
   เครื่องที่ไม่ใช้ตัวติดตั้ง: `git pull`, `npm ci` ใน `exporter/`, `docker compose up -d` ใน `windmill/` แล้ว `node setup.mjs`
2. ใส่ `SARA_USERNAME` และ `SARA_PASSWORD` ใน `exporter/.env` บนเครื่องนั้น (เจ้าของใส่เอง ไม่ส่งผ่านแชตหรือ git)
3. ลองสคริปต์รอบตัวจริง**ใน worker ของ SARA** ภายใน 2 ชั่วโมงหลังต้นรอบ (เช่น 12:00–13:59 หรือ 16:00–17:59)

   ```bash
   cd windmill
   sed 's/@SARA_ROUND_HOURS@/04 08 12 16 20 23/' scripts/sara_export_round.sh | docker compose exec -T windmill_worker_custom_sara bash; echo "exit ${PIPESTATUS[1]}"
   ```

   ผ่าน = `exit 0` **และ**ผลมี `"code": "exported"` กับ `list-of-requests` ที่ `"status": "ok"` · `round_window_passed` หรือ `nothing_to_do` ก็ได้ exit 0 แต่แปลว่า**ยังไม่ได้ดึง** ·
   ไฟล์ใหม่ใน `exporter/data/sara/` ต้องเป็นของผู้ใช้เครื่อง ไม่ใช่ root
4. ผู้พัฒนาเปิดสวิตช์ใน repo เป็น commit แยก: `saraScheduledFrom` ใน `exporter/src/core/rounds.json` จาก `null` เป็น**วันถัดจากวันที่จะทำข้อ 5** เช่นทำวันที่ 27 ใส่ `"2026-12-28"`
   (รอบเริ่มทันทีที่รัน setup ไม่รอวันนั้น · วันที่นี้บอก `exporter status` ว่านับรอบที่ขาดตั้งแต่วันไหน ถ้าใส่วันเดียวกัน status จะฟ้องรอบที่ผ่านไปก่อนเปิดว่าขาด)
5. บนเครื่อง: `git pull && bash deploy/ubuntu/install.sh` อีกครั้ง
6. ตรวจ: หน้า `/workers` มีกลุ่ม `custom_sara` ที่ `Tags: chromium-sara` · หน้า `/schedules` มี `sara_export_round` 12 ตัวเปิดอยู่ (6 รอบ + retry :30) และของ HotelTime / FoodStory ยังอยู่ครบ
7. หลังรอบแรก: `node exporter/src/index.ts status` ต้องมีส่วน SARA ที่ผ่าน

ถ้ารอบถูกตัดที่เพดาน 10 นาที (ปกติใช้ราว 20 วินาที) ไฟล์ที่ดึงได้แล้วยังอยู่ แต่ไม่มีผลใน `_run.json` และไม่มีข้อความ Discord ของรอบนั้น · retry :30 จะดึงใหม่ทั้งชุด · ดู log ในหน้า `/runs`

**หยุดชั่วคราว:** ปิด schedule ในหน้า `/schedules` (setup ไม่เปิดคืน) · **ปิดถาวร:** ตั้งสวิตช์กลับเป็น `null` แล้วรัน setup — schedule ของ SARA ถูกปิด ไม่ลบ ·
เปิดใหม่หลังจากนั้นต้องเปิด schedule เองในหน้าเว็บ (หรือ `node setup.mjs --enable-all` ซึ่งเปิด**ทุก** schedule ที่ถูกปิดไว้ รวมของ Site อื่น)

### pipeline ของ SARA (repo `sara-schema`)

job `sara_pipeline_daily` รัน Bronze → Silver → Gold → D1 (`sara_gold_*`) ที่ :20 และ :50 หลังทุกรอบ SARA บน worker `windmill_worker_custom_sara` จึงไม่รันซ้อนกับการ export ·
`setup.mjs` ลงทะเบียนเมื่อมี `sara-pipeline/.env` **และ**เปิดรอบ SARA อยู่ (ปิดสวิตช์ SARA แล้ว schedule ของ pipeline ถูกปิดตาม)

1. ติดตั้งชุดของ pipeline ตาม `AGENT.md` ที่อยู่ในชุด (ติดตั้ง → ซ้อม → รันจริงครั้งแรก) · การขึ้น `chaweng-db` ต้องมีคำอนุมัติเป็นลายลักษณ์อักษรจาก system owner ก่อน
   เพราะ Gold มีชื่อพนักงานและข้อความอิสระ
2. `git pull && bash deploy/ubuntu/install.sh` (worker ได้ mount ใหม่และ `setup.mjs` ลงทะเบียน job) · `node setup.mjs` อย่างเดียวไม่พอเมื่อ mount เปลี่ยน
3. ตรวจ: หน้า `/schedules` มี `sara_pipeline_daily` 12 ตัว

`.env` ยังไม่ใส่ `SARA_D1_DATABASE` = job แดงทุกรอบโดยไม่แตะ D1 (ตั้งใจ) · ⚠️ job ที่ล้มก่อนถึง `run_daily.py` (ไม่มี `.env`, ชื่อ D1 ว่าง, Python เก่า, crash)
**ไม่ส่ง Discord** เห็นได้ที่หน้า `/runs` เท่านั้น · pipeline ที่ค้างถือ worker ของ SARA ได้นานสุด 1 ชั่วโมง รอบ export :30 จะรอคิว · log ของรอบล่าสุดดูที่หน้า `/runs`, สถานะที่ `sara-pipeline-state/last-run.json`

## 7. ความปลอดภัยที่ตั้งใจไว้ (ตรวจซ้ำได้)

- ไม่มี service ไหนของ Windmill เปิดออก LAN เลย — มีแค่ `caddy` ตัวเดียวที่ publish port สู่ host
  และ bind ที่ `127.0.0.1:8000` เท่านั้น ตรวจได้ด้วย `docker port <container>` หรือ
  `lsof -nP -iTCP:8000 -sTCP:LISTEN`
- mount ของ `exporter` เข้า `windmill_worker_custom` แบ่งเป็น `:ro` สำหรับตัวโปรเจกต์ (`src/`,
  `.env`, `node_modules`) และ `:rw` เฉพาะ `downloads/` กับ `recon/captures/` ที่ exporter
  เขียนจริง (`sites/hoteltime/config.ts` — `downloadDir`/`captureDir`) — ตรวจได้ด้วย
  `docker compose exec windmill_worker_custom sh -c "touch /workspace/exporter/src/.t 2>&1"`
  ต้องได้ `Read-only file system` (ทดสอบยืนยันจริงแล้ว)
- ใช้ Windmill Community Edition เท่านั้น (`WM_IMAGE` ไม่มี `-ee`) — Error/success handler และ
  Critical alerts เป็น EE feature ที่ปิดใช้งานอยู่โดยธรรมชาติ ไม่ต้องปิดเอง

## 8. ทำลายทิ้ง (เมื่อเลิกใช้ trial)

```bash
docker compose down          # เก็บ volume ไว้ (ข้อมูล script/schedule ยังอยู่ถ้ากลับมาใหม่)
docker compose down -v       # ลบ volume ด้วย — เสีย config ที่ตั้งไว้ใน UI ทั้งหมด (§ 4-6)
                              # ต้องทำซ้ำใหม่ทั้งหมดถ้าจะใช้ต่อ
```
