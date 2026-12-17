# syntax=docker/dockerfile:1
# Worker group "custom" — ใบ 02 ของ windmill-trial-pms-export-daily
#
# ต่อจาก image ของ Windmill เอง (ไม่ใช่ image เปล่า) เพราะตัว binary ที่ทำให้ container นี้
# เป็น Windmill worker จริง (ลงทะเบียนกับ Postgres, ดึงงานจากคิว) อยู่ใน image นี้อยู่แล้ว —
# ถ้าเริ่มจาก node เปล่าจะไม่มีตัว worker เลย
#
# Node.js มาพร้อม image อยู่แล้ว (v24.20.0 ที่ตรวจแล้ว) ซึ่ง >= exporter/package.json ที่ต้องการ
# (engines.node >=22.18.0) จึงไม่ต้องติดตั้งซ้ำ/downgrade
#
# ดึงเวอร์ชัน base image จาก ${WM_IMAGE} เดียวกับ service อื่นทั้งหมดใน docker-compose.yml
# (ส่งผ่าน build.args) ไม่เขียนเลขเวอร์ชันซ้ำเป็นค่าคงที่ที่นี่ — กันไม่ให้ worker กลุ่มนี้
# ค้างอยู่เวอร์ชันเก่าเงียบ ๆ ถ้ามีคนอัป WM_IMAGE ใน .env แล้วลืมแก้ไฟล์นี้
ARG WM_IMAGE
FROM ${WM_IMAGE}

# ปักหมุด playwright ให้ตรงกับเวอร์ชันที่ exporter ใช้จริง (resolve จาก ^1.60.0 ใน
# exporter/package.json ได้ 1.63.0 ตอนเขียนไฟล์นี้) ไม่ใช่ latest — เพื่อให้ browser build
# ที่ดาวน์โหลด/cache ไว้ในอิมเมจตอนนี้ตรงกับที่ exporter ต้องการจริงตอนใบ 03 เรียกใช้ node_modules
# ของมันเอง ไม่ต้องดาวน์โหลดซ้ำ ถ้า exporter อัป playwright เวอร์ชัน ต้องแก้เลขนี้ให้ตรงกันด้วย
ARG PLAYWRIGHT_VERSION=1.63.0

# ติดตั้ง playwright แยกไว้ใน /opt/playwright-probe (ไม่ปนกับโค้ดของ exporter เอง ซึ่งจะถูก
# mount เข้ามาต่างหากในใบ 03) มีไว้แค่พิสูจน์ว่า Node + Playwright + Chromium ในอิมเมจนี้ใช้งานได้จริง
#
# เร่งการ build (2026-12-17): BuildKit cache mount ให้ npm / apt เก็บของที่โหลดมาแล้วไว้ข้ามการ build (เปลี่ยน PLAYWRIGHT_VERSION หรือ WM_IMAGE แล้ว build ใหม่
# ไม่ต้องโหลด .deb และแพ็กเกจ npm ซ้ำ) · cache mount ไม่เข้าไปอยู่ใน layer จึงไม่มี apt lists / npm cache ค้างในอิมเมจ (เล็กลง) ·
# `docker-clean` ของ Debian ลบ .deb ทันทีหลังติดตั้ง ซึ่งทำให้ cache ว่างเปล่า จึงต้องปิดก่อน · ลำดับ layer: ARG/FROM → ติดตั้ง ไม่มีไฟล์จากโฟลเดอร์นี้ถูก COPY
# เข้ามาเลย ดังนั้นแก้ไฟล์อื่นในโฟลเดอร์นี้ไม่ทำให้ layer หนักนี้ build ใหม่ (context ถูกจำกัดด้วย .dockerignore)
# OPTIONAL (ลด resource ได้ภายหลัง): ถ้าไม่มีใครรัน Chromium แบบมีหน้าต่างอีกแล้ว (FOODSTORY_HEADLESS=false / เปิดดูปัญหาตอน dev) ใส่ `--only-shell` ท้ายคำสั่ง
# `playwright install` เพื่อติดตั้งเฉพาะ headless shell อิมเมจเล็กลง build เร็วขึ้น · ตอนนี้เก็บ Chromium เต็มไว้ตามที่เจ้าของเลือก (2026-12-17)
# ไม่ใช้ --only-shell: exporter ยังเปิด Chromium แบบมีหน้าต่างได้ (เช่น FOODSTORY_HEADLESS=false) ซึ่งต้องใช้ Chromium เต็ม
RUN --mount=type=cache,target=/root/.npm \
    --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && mkdir -p /opt/playwright-probe \
    && cd /opt/playwright-probe \
    && npm init -y >/dev/null \
    && npm install --no-audit --no-fund --no-save "playwright@${PLAYWRIGHT_VERSION}" \
    && npx playwright install --with-deps chromium
