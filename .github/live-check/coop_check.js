// 线上联机链路检查（GitHub Actions 手动触发）：两台设备（电脑 + 手机）打开线上页面，在公共 MQTT 服务器上
// 用独立测试命名空间（?cooptest=ci-… / ?lbtest=ci-…，不影响正式房间和正式榜）进同一个房间 → 房主改设置 → 开局 →
// Boss 血量 ×2 / 快照同步 / 伤害同步 / 碰撞 → 通关 → 房主上传双人联机榜 → 外部订阅者读到 → 清理。两台服务器各测一次。
const { chromium } = require('playwright'); const mqtt = require('mqtt');
const SITE = process.env.SITE || 'https://sil10111.github.io/boss-game/';
const BROKERS = ['wss://broker-cn.emqx.io:8084/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(p, fn, arg, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await p.evaluate(fn, arg)) return true; } catch (e) {} await sleep(300); } return false; }
(async () => {
  const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] }); let pass = true;
  for (const B of BROKERS) {
    const tag = 'ci-' + Math.random().toString(36).slice(2, 8), code = String(100000 + Math.floor(Math.random() * 899999));
    console.log('== broker', B, 'tag', tag, 'room', code);
    const q = '?tm=0&cooptest=' + tag + '&lbtest=' + tag + '&lbcheat=allow&debug=1&god=1&tmbroker=' + encodeURIComponent(B) + '&v=' + Date.now();
    const mk = async (name, opt) => { const p = await (await browser.newContext(opt)).newPage(); p.on('pageerror', e => console.log('pageerror ' + name, e.message)); await p.goto(SITE + q, { waitUntil: 'load' }); await sleep(3000); return p; };
    const A = await mk('A', { viewport: { width: 1366, height: 768 } });
    const P = await mk('B', { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36' });
    const ver = await A.evaluate(() => window.BUILD_VERSION), has = await A.evaluate(() => !!(window.Coop && document.getElementById('coopBtnT')));
    console.log('version', ver, 'coop', has); if (!has) { pass = false; continue; }
    const r = {};
    const join = async (p, nick) => { await p.evaluate(() => document.getElementById('coopBtnT').click()); await sleep(300); await p.fill('#coopNick', nick); await p.fill('#coopCode', code); await p.evaluate(() => document.getElementById('coopGo').click()); return waitFor(p, () => window.Coop.status().phase === 'lobby', null, 20000); };
    r.joinA = await join(A, 'CI房主'); r.hostA = (await A.evaluate(() => window.Coop.status().isHost));
    r.joinB = await join(P, 'CI队友');
    r.both = await waitFor(A, () => window.Coop.status().members.length === 2, null, 15000) && await waitFor(P, () => window.Coop.status().members.length === 2, null, 15000);
    await A.evaluate(() => window.Coop.setCfg({ map: 'sakura', lvl: 1, nm: 0, md: 'coop' }));
    r.cfg = await waitFor(P, () => { const c = window.Coop.status().cfg; return c && c.map === 'sakura' && c.lvl === 1; }, null, 10000);
    const relayRtt = await P.evaluate(() => window.Coop.status().rtt);
    r.p2p = await waitFor(P, () => window.Coop.status().path === 'p2p', null, 20000);
    await P.evaluate(() => window.Coop.setReady(true)); await sleep(2500);
    const net = { relayRtt, p2pRtt: await P.evaluate(() => window.Coop.status().rtt), brokerRtt: [await A.evaluate(() => window.Coop.status().brt), await P.evaluate(() => window.Coop.status().brt)], peers: await A.evaluate(() => window.Coop.status().peers) };
    const rtt = [await A.evaluate(() => window.Coop.status().rtt), await P.evaluate(() => window.Coop.status().rtt)];
    await A.evaluate(() => window.Coop.start());
    r.fight = await waitFor(P, () => window.__game && window.__game.G.mode === 'fight', null, 15000) && await waitFor(A, () => window.__game.G.mode === 'fight', null, 5000);
    await sleep(4000);
    const base = await A.evaluate(() => window.__game.F.maxHp / 2), hp = [await A.evaluate(() => window.__game.F.maxHp), await P.evaluate(() => window.__game.F.maxHp)];
    r.hpx2 = hp[0] === hp[1] && hp[0] === base * 2;
    const sB = await P.evaluate(() => window.Coop.status()), sA = await A.evaluate(() => window.Coop.status());
    r.snaps = sB.fight && sB.fight.snaps > 20; r.mateSeen = sA.fight && sA.fight.mates[0] && sA.fight.mates[0].seen;
    const h0 = await A.evaluate(() => window.__game.F.mech.hp);
    await P.evaluate(() => window.__game.damageBoss(300)); await sleep(2500);
    const applied = await A.evaluate(() => window.Coop.status().fight.mates[0].dmgApplied), h1 = await A.evaluate(() => window.__game.F.mech.hp);
    r.dmg = applied >= 250 && h0 - h1 >= 250;
    const pa = await A.evaluate(() => ({ x: window.__game.F.P.x, y: window.__game.F.P.y }));
    await P.evaluate(p => { window.__game.F.P.x = p.x + 2; window.__game.F.P.y = p.y; }, pa); await sleep(1500);
    const pb = await P.evaluate(() => ({ x: window.__game.F.P.x, y: window.__game.F.P.y })), pa2 = await A.evaluate(() => ({ x: window.__game.F.P.x, y: window.__game.F.P.y }));
    r.collide = Math.hypot(pa2.x - pb.x, pa2.y - pb.y) >= 26;
    // 通关 + 上传
    const need = await A.evaluate(() => window.LBCore.coopBoardMin('sakura', '1', 2));
    for (let k = 0; k < 300; k++) { const t = await A.evaluate(() => window.__game.F ? window.__game.F.t : 0); if (t >= need + 2) break; await sleep(500); }
    for (let k = 0; k < 80; k++) { const m = await A.evaluate(() => { const g = window.__game; if (g.G.mode === 'result') return 'result'; if (g.F && g.F.endT <= 0 && !g.F.transition) g.skipScene(); return g.G.mode; }); if (m === 'result') break; await sleep(600); }
    r.win = await waitFor(P, () => window.__game.G.mode === 'result' && window.__game.F.win, null, 15000);
    await A.evaluate(() => { const b = document.getElementById('coopUp'); if (b) b.click(); }); await sleep(4000);
    const up = await A.evaluate(() => window.Coop.status().fight && window.Coop.status().fight.uploaded);
    r.upload = !!(up && up.ok);
    const c = mqtt.connect(B, { connectTimeout: 15000, clientId: 'cicp' + Math.random().toString(36).slice(2, 8) }); const got = {};
    c.on('message', (t, m, pk) => { if (pk.retain && m.length) got[t] = m.toString(); });
    await new Promise(res => { c.on('connect', res); setTimeout(res, 15000); });
    c.subscribe('sjdm/lbtest/' + tag + '/c/#'); await sleep(3500);
    const ks = Object.keys(got); r.stored = ks.length === 1 && ks[0].includes('/c/sakura/1/2/') && JSON.parse(got[ks[0]]).n === 'CI房主、CI队友';
    for (const t of ks) c.publish(t, '', { retain: true, qos: 1 });
    await A.evaluate(() => window.Coop.leave()); await P.evaluate(() => window.Coop.leave());
    await sleep(1500); c.end();
    const ok = Object.values(r).every(Boolean); if (!ok) pass = false;
    console.log(B, ok ? 'OK' : 'FAIL', JSON.stringify(r), 'rtt(ms)', JSON.stringify(rtt), 'snapshot bytes', sA.fight && sA.fight.worldBytes, 'boss hp', hp[0], '=', base, '×2', 'net', JSON.stringify(net), 'snaps', sB.fight && sB.fight.snapN, 'viaDC', sB.fight && sB.fight.snapD, 'gap', sB.fight && sB.fight.gapAvg);
    await A.context().close(); await P.context().close();
  }
  // 两台服务器是否互通（不互通 → 同一房间的人必须连同一台）
  { const t = 'sjdm/cooptest/xb-' + Math.random().toString(36).slice(2, 8); const a = mqtt.connect(BROKERS[0], { connectTimeout: 15000 }), b = mqtt.connect(BROKERS[1], { connectTimeout: 15000 }); let got = false;
    await Promise.all([new Promise(res => { a.on('connect', res); setTimeout(res, 15000); }), new Promise(res => { b.on('connect', res); setTimeout(res, 15000); })]);
    b.on('message', () => { got = true; }); b.subscribe(t); await sleep(1500); for (let i = 0; i < 5; i++) { a.publish(t, 'x'); await sleep(400); } await sleep(3000);
    console.log('cross-broker (cn → global) delivery:', got ? 'SHARED' : 'NOT shared'); a.end(); b.end(); }
  await browser.close();
  console.log(pass ? 'COOP LIVE CHECK PASS' : 'COOP LIVE CHECK FAIL'); process.exit(pass ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
