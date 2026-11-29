// 线上实时后台链路检查（GitHub Actions 手动触发）：打开 2 个线上游戏页面进入战斗，
// 同时订阅公共 MQTT 服务器，确认两名玩家的加密数据实时到达。结束后清掉测试玩家的保留摘要。
const { chromium } = require('playwright'); const mqtt = require('mqtt');
const NS = 'sjdm/gewfa2tu8hu3', SITE = 'https://sil10111.github.io/boss-game/';
const BROKERS = ['wss://broker-cn.emqx.io:8084/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const got = {}, subs = [];
  for (const url of BROKERS) {
    const c = mqtt.connect(url, { connectTimeout: 15000, reconnectPeriod: 3000, clientId: 'ci' + Math.random().toString(36).slice(2, 10) });
    c.on('connect', () => { console.log('subscriber connected', url); c.subscribe(NS + '/#'); });
    c.on('error', e => console.log('subscriber error', url, e.message));
    c.on('message', (t, m) => { const k = url + ' ' + t; let okEnv = false; try { const e = JSON.parse(m.toString()); okEnv = e.v === 1 && e.k && e.i && e.d && !('hp' in e); } catch (x) {} got[k] = got[k] || { n: 0, bad: 0 }; got[k].n++; if (!okEnv && m.length) got[k].bad++; });
    subs.push(c);
  }
  await sleep(4000);
  const browser = await chromium.launch(); const pages = [];
  for (let i = 0; i < 2; i++) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } }); const p = await ctx.newPage();
    p.on('pageerror', e => console.log('pageerror', i, e.message));
    await p.goto(SITE + '?debug=1&bosshp=50000&tmtag=ci-test&v=' + Date.now(), { waitUntil: 'load' }); await sleep(2500);
    for (const id of ['bStart', 'bCharNext', 'bSubNext', 'bMapNext', 'bGo']) { await p.evaluate(x => { const e = document.getElementById(x); e && e.click(); }, id); await sleep(500); }
    pages.push(p);
  }
  for (let s = 0; s < 12; s++) { for (const p of pages) { await p.keyboard.down(s % 2 ? 'KeyA' : 'KeyD'); } await sleep(800); for (const p of pages) { await p.keyboard.up(s % 2 ? 'KeyA' : 'KeyD'); await p.keyboard.press('KeyJ'); } }
  const st = []; for (const p of pages) st.push(await p.evaluate(() => ({ tm: window.Telemetry.status(), ver: window.BUILD_VERSION, mode: window.__game.G.mode })));
  console.log('players', JSON.stringify(st));
  await sleep(3000);
  console.log('received', JSON.stringify(got, null, 1));
  const pids = st.map(s => s.tm.pid); let pass = true;
  for (const pid of pids) { const n = Object.keys(got).filter(k => k.endsWith('/p/' + pid)).reduce((a, k) => a + got[k].n, 0); console.log('pid', pid, 'messages', n); if (n < 8) pass = false; }
  if (Object.values(got).some(g => g.bad)) { console.log('non-encrypted payload seen'); pass = false; }
  // 清理测试玩家的保留摘要（空保留消息 = 删除）
  for (const c of subs) for (const pid of pids) c.publish(NS + '/s/' + pid, '', { retain: true, qos: 1 });
  await sleep(2000); await browser.close(); subs.forEach(c => c.end());
  console.log(pass ? 'LIVE CHECK PASS' : 'LIVE CHECK FAIL'); process.exit(pass ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
