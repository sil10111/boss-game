// 线上排行榜链路检查（GitHub Actions 手动触发）：在独立测试命名空间（?lbtest=ci-…，不影响正式榜）里，
// 用线上游戏页面上传一条成绩 → 公共 MQTT 服务器上能读到保留消息 → 另一台设备打开排行榜能看到 → 清理。两台服务器各测一次。
const { chromium } = require('playwright'); const mqtt = require('mqtt');
const SITE = 'https://sil10111.github.io/boss-game/';
const BROKERS = ['wss://broker-cn.emqx.io:8084/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch(); let pass = true;
  for (const B of BROKERS) {
    const tag = 'ci-' + Math.random().toString(36).slice(2, 8), NS = 'sjdm/lbtest/' + tag;
    console.log('== broker', B, 'ns', NS);
    const q = '?tm=0&lbtest=' + tag + '&tmbroker=' + encodeURIComponent(B) + '&v=' + Date.now();
    const p1 = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
    p1.on('pageerror', e => console.log('pageerror p1', e.message));
    await p1.goto(SITE + q, { waitUntil: 'load' }); await sleep(3000);
    const ver = await p1.evaluate(() => window.BUILD_VERSION);
    const has = await p1.evaluate(() => !!(window.Leaderboard && window.Leaderboard._submit && document.getElementById('lbBtnT')));
    console.log('version', ver, 'leaderboard', has); if (!has) { pass = false; continue; }
    await p1.evaluate(() => window.Leaderboard._submit({ map: 'sakura', dk: '5', char: 'blade', cn: '绯刃·燕', sub: 'blink', sn: '闪现', ms: 123450, hits: 1, grazes: 2 }, 'CI测试'));
    let st; for (let i = 0; i < 30; i++) { await sleep(1000); st = await p1.evaluate(() => window.Leaderboard.status()); if (st.acks >= 1) break; }
    console.log('p1 status', JSON.stringify(st)); const acked = st.acks >= 1;
    // 外部订阅者读保留消息
    const c = mqtt.connect(B, { connectTimeout: 15000, clientId: 'cilb' + Math.random().toString(36).slice(2, 8) }); const got = {};
    c.on('message', (t, m, pk) => { if (pk.retain && m.length) got[t] = m.toString(); });
    await new Promise(r => { c.on('connect', r); setTimeout(r, 15000); });
    c.subscribe(NS + '/b/#'); await sleep(3000);
    const stored = Object.keys(got).length === 1 && JSON.parse(Object.values(got)[0]).n === 'CI测试';
    console.log('retained', JSON.stringify(got));
    // 第二台设备（手机）看榜
    const p2 = await (await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36' })).newPage();
    await p2.goto(SITE + q, { waitUntil: 'load' }); await sleep(3000);
    await p2.evaluate(() => window.Leaderboard.open('sakura', '5'));
    let rows = []; for (let i = 0; i < 20; i++) { await sleep(1000); rows = await p2.evaluate(() => [...document.querySelectorAll('#lbList tbody tr')].map(r => r.innerText.replace(/\s+/g, ' '))); if (rows.length) break; }
    const status = await p2.evaluate(() => document.getElementById('lbSt').innerText);
    console.log('p2 rows', JSON.stringify(rows), 'status', status);
    const seen = rows.length === 1 && rows[0].includes('CI测试') && rows[0].includes('02:03.45');
    for (const t of Object.keys(got)) c.publish(t, '', { retain: true, qos: 1 });
    await sleep(1500); c.end();
    const r = acked && stored && seen; if (!r) pass = false;
    console.log(B, r ? 'OK' : 'FAIL', { acked, stored, seen });
  }
  await browser.close();
  console.log(pass ? 'LB LIVE CHECK PASS' : 'LB LIVE CHECK FAIL'); process.exit(pass ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
