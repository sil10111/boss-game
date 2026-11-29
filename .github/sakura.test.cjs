// Local only: node --test .github/sakura.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
const gameFile = 'code/game.js';
const modules = new Set([
  'art/sprites.js', 'code/balance.js', 'code/patterns.js', 'code/boss_mechanics.js',
  'code/balance_new.js', 'art/sprites_new.js', 'art/sprites_bell.js', 'code/character_new.js',
  'code/character_bell.js', 'code/character_sakura.js', 'code/patterns_new.js', 'code/mechanics_new.js',
  'code/stages_new.js', gameFile
]);
const ctx = vm.createContext({
  console, location: { search: '?tm=0' }, addEventListener() {},
  document: { readyState: 'loading', addEventListener() {} }
});
ctx.window = ctx;
let loaded = 0;
for (const [i, [, attrs, source]] of scripts.entries()) {
  const filename = /data-src="([^"]+)"/.exec(attrs)?.[1] || `inline-${i}.js`;
  new vm.Script(source, { filename }); // Parse every bundled script; don't boot the DOM, audio or telemetry.
  if (!modules.has(filename)) continue;
  let code = source;
  if (filename === gameFile) {
    const boot = "if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);";
    assert.ok(code.includes(boot), 'game script entry point has changed');
    code = code.replace(boot, 'window.testGame = { G, IN, newFight, get F() { return F; }, NC_API, updateFight };\n' + boot);
  }
  vm.runInContext(code, ctx, { filename });
  loaded++;
}
assert.equal(loaded, modules.size);
const game = ctx.testGame;
const api = game.NC_API;
const coords = ({ x, y }) => [x, y];

function fight(char = 'sakura', map = 'sakura') {
  game.G.charId = char;
  game.G.mapId = map;
  game.newFight();
  game.G.mode = 'fight';
  return game.F;
}
function cast() {
  game.IN.skillQ = true;
  game.updateFight(0);
}

test('Sakura appears in the roster and has its own balance and sprite data', () => {
  assert.equal(ctx.CHARACTERS.filter(c => c.id === 'sakura').length, 1);
  assert.equal(ctx.getCharacter('sakura').name, '高·桂琪');
  assert.equal(ctx.getSpriteMeta('character', '高·桂琪').bullet, 'sakura');
  assert.ok(ctx.getCharacterList().includes('sakura'));
  const f = fight();
  assert.equal(f.P.maxHp, 9);
  assert.equal(f.C.speed, 315);
  assert.equal(f.P.skillMax, 12);
});

test('Upstream Bell and Sakura are separately selectable with their own hooks', () => {
  const roster = Array.from(ctx.CHARACTERS, c => c.id);
  assert.equal(roster.filter(id => id === 'bell').length, 1);
  assert.ok(roster.indexOf('bell') < roster.indexOf('sakura'));
  const bell = fight('bell');
  assert.equal(bell.C.name, '梵钟·铎');
  assert.equal(bell.P.skillMax, 9);
  const hp = bell.P.hp;
  bell.EB.push({ x: bell.P.x, y: bell.P.y, vx: 0, vy: 0, hitActive: true, radius: 6 });
  game.updateFight(0);
  assert.equal(bell.P.hp, hp, 'Bell still absorbs contact damage with armor');
  assert.equal(bell.P._bell.armor, 66);
  assert.equal(api.activeDecoy(), null);
});

test('Veil redirects Boss patterns and homing, then restores live targeting', () => {
  const f = fight();
  const start = coords(f.P);
  assert.deepEqual(coords(api.enemyTarget()), start);
  let aim;
  const spawn = ctx.spawnPattern;
  ctx.spawnPattern = (name, boss, target) => { aim = coords(target); };
  f.timeline = { phases: { 1: { loop: 20, slots: [{ pattern: 'test', at: 0, duration: 10 }] } } };
  try {
    cast();
    assert.equal(f.P.skillCd, 12);
    assert.equal(f.P.invuln, 0);
    assert.equal(f.P.decoy.until, f.t + 2.5);
    assert.ok(f.PB.some(b => b.type === 'sakura'), 'cast does not prevent normal fire');

    f.P.x += 200;
    const homing = { x: start[0], y: start[1] - 200, vx: 0, vy: 100, life: 5, homingTime: 3, hitActive: true };
    f.EB.push(homing);
    game.updateFight(0.1);
    assert.deepEqual(aim, start);
    assert.ok(Math.abs(homing.vx) < 1e-8, 'homing stays pointed at the decoy');
    assert.notDeepEqual(coords(api.playerProxy()), start);

    const original = f.P.decoy;
    cast();
    assert.equal(f.P.decoy, original, 'cooldown prevents re-casting');
    f.t = original.until - 0.01;
    game.updateFight(0.02);
    assert.equal(api.activeDecoy(), null);
    assert.deepEqual(aim, coords(f.P));
    assert.ok(homing.vx > 0, 'homing reacquires the moving player');
  } finally {
    ctx.spawnPattern = spawn;
  }
});

test('Veil leaves real collisions, close spawn protection and graze energy in place', () => {
  const f = fight();
  cast();
  const old = coords(f.P);
  f.P.x += 200;
  const hp = f.P.hp;
  const add = (x, y) => f.EB.push({ x, y, vx: 0, vy: 0, hitActive: true, radius: 6 });
  add(...old);
  game.updateFight(0);
  assert.equal(f.P.hp, hp, 'hitting the decoy is not hitting the player');

  const nearby = ctx.pushBullet(f.EB, { x: f.P.x + 15, y: f.P.y, vx: 0, vy: 0 }, api.enemyTarget());
  assert.equal(nearby.isTelegraph, true, 'spawn protection measures distance to the real player');
  f.EB.length = 0;
  const energy = f.P.energy;
  add(f.P.x + 18, f.P.y);
  game.updateFight(0);
  assert.ok(Math.abs(f.P.energy - energy - 1.2) < 1e-8);
  add(f.P.x, f.P.y);
  game.updateFight(0);
  assert.equal(f.P.hp, hp - 1, 'the cloaked body still takes damage');
});

test('Gate pursuers chase the decoy but check contact against the player', () => {
  const f = fight('sakura', 'venom');
  assert.equal(f.bossId, 'extra1');
  const mech = f.mech;
  assert.equal(ctx.mechApplyBossDamage(mech, mech.maxHp).startedGate, true);
  const [egg] = mech.entities;
  Object.assign(egg, { brood: true, x: 590, y: 600 });
  f.P.x = 420; f.P.y = 600;
  cast();
  f.P.x = 800;
  mech.mode = 'gate'; mech.timer = mech.timerMax;
  game.updateFight(0.1);
  assert.ok(egg.x < 590, 'egg moves toward the left-hand decoy, not the player on the right');
  const hp = f.P.hp;
  f.P.x = egg.x;
  game.updateFight(0);
  assert.equal(f.P.hp, hp - 1);
});

test('Lava warnings target the decoy, but standing in the lava still hurts', () => {
  const f = fight('sakura', 'lava');
  f.P.x = 350; f.P.y = 600;
  cast();
  f.P.x = 800;
  f._stage.er.cd = 0;
  game.updateFight(0);
  const [eruption] = f._stage.er.list;
  assert.ok(Math.abs(eruption.x - 350) <= 30 && Math.abs(eruption.y - 600) <= 30);
  const hp = f.P.hp;
  eruption.t = eruption.warn;
  f.P.x = eruption.x; f.P.y = eruption.y;
  game.updateFight(0);
  assert.equal(f.P.hp, hp - 1);
});

test('Ultimate consumes energy and launches eight petals without granting immunity', () => {
  const f = fight();
  f.P.energy = 100;
  game.IN.ultQ = true;
  game.updateFight(0);
  assert.equal(f.P.energy, 0);
  assert.equal(f.P.invuln, 0);
  let launched = f.PB.filter(b => b.type === 'sakura_ult');
  let damage = launched.reduce((sum, b) => sum + b.dmg, 0);
  let total = launched.length;
  for (let i = 0; i < 24; i++) {
    f.PB.length = 0;
    game.updateFight(0.05);
    launched = f.PB.filter(b => b.type === 'sakura_ult');
    total += launched.length;
    damage += launched.reduce((sum, b) => sum + b.dmg, 0);
  }
  assert.equal(total, 8);
  assert.equal(damage, 160);
  assert.equal(f.P.ult, null);
});

test('Retries and other characters start with normal targeting', () => {
  fight();
  cast();
  assert.ok(api.activeDecoy());
  fight();
  assert.equal(api.activeDecoy(), null);
  const other = fight('blade');
  cast();
  assert.equal(other.P.act.kind, 'blade');
  assert.equal(api.activeDecoy(), null);
  assert.equal(api.enemyTarget(), api.playerProxy());
});
