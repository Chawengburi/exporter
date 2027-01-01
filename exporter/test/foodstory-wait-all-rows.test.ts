import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { waitForAllRows, waitForReady } from '../src/sites/foodstory/interactions.ts';

// หน้าจำลอง: กด Show 5000 แล้วข้อความ "Showing …" ยังค้างค่าเดิมอีกพักใหญ่ก่อนตารางโหลดเสร็จ (เคสจริง 2027-01-01: salebybilldetail ได้ 25 จาก 3,121)
async function withPage(text: string, later: { readonly text: string; readonly afterMs: number } | null, run: (page: Page) => Promise<void>): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="info">${text}</div>`);
    if (later) await page.evaluate((l) => { setTimeout(() => { document.getElementById('info')!.textContent = l.text; }, l.afterMs); }, later);
    await run(page);
  } finally {
    await browser.close();
  }
}

test('🔴 waitForAllRows: ข้อความเก่าค้างนิ่งเกินสองรอบอ่าน — รอจนแสดงครบทุกแถว', async () => {
  await withPage('Showing 1 to 25 of 3,121 entries', { text: 'Showing 1 to 3,121 of 3,121 entries', afterMs: 2_500 }, async (page) => {
    assert.equal((await waitForReady(page)).to, 25); // ตัวเดิมเชื่อค่าค้าง — เหตุของบั๊ก
    assert.deepEqual(await waitForAllRows(page, 5000), { from: 1, to: 3121, total: 3121 });
  });
});

test('waitForAllRows: เกินเพดานแถว — พอเมื่อแสดงเต็มเพดาน · ตารางว่าง — พอทันที', async () => {
  await withPage('Showing 1 to 5,000 of 7,453 entries', null, async (page) => {
    assert.equal((await waitForAllRows(page, 5000, 3_000)).to, 5000);
  });
  await withPage('Showing 0 to 0 of 0 entries', null, async (page) => {
    assert.equal((await waitForAllRows(page, 5000, 3_000)).total, 0);
  });
});

test('waitForAllRows: หมดเวลาแล้วยังไม่ครบ — คืนค่าที่อ่านได้ ให้ด่านนับแถวของไฟล์ตัดสิน', async () => {
  await withPage('Showing 1 to 25 of 3,121 entries', null, async (page) => {
    assert.equal((await waitForAllRows(page, 5000, 1_500)).to, 25);
  });
});

test('waitForAllRows: ไม่มีข้อความ Showing เลย — โยนเหมือน waitForReady', async () => {
  await withPage('loading', null, async (page) => {
    await assert.rejects(waitForAllRows(page, 5000, 1_000), /did not settle within 1 seconds/);
  });
});
