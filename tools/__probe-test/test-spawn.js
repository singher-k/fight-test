/**
 * 敌人刷新位置：必须落在「当前可视区域之外」
 *
 * 被测方法是真源码抽出来的原文（见 gen-spawn-logic.js），
 * 这里只搭假体 + 断言，不重写任何判定。
 */
const fs = require('fs');
const path = require('path');
const { SpawnLogic, BATTLE } = require('./out/src/SpawnLogic.js');

let pass = 0;
const fails = [];
function eq (name, got, want, tol) {
    const ok = typeof want === 'number' && typeof tol === 'number'
        ? Math.abs(got - want) <= tol
        : got === want;
    if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
    else { fails.push(name); console.log(`  ✗ ${name}  实际 ${got} / 期望 ${want}${tol ? ` ±${tol}` : ''}`); }
}
function ok (name, cond) { eq(name, !!cond, true); }

/** 设备档：可视半宽 / 世界半宽（worldWidthScreens = 2.4，即窄世界 —— 专门用来逼出兜底分支） */
const DEVICES = [
    { name: '全面屏 591×1280', halfW: 295.5 },
    { name: '16:9 720×1280', halfW: 360 },
    { name: '平板 1706×1280', halfW: 853 },
];

function mk (halfW, worldScreens = 2.4, gscale = 0.5) {
    const s = new SpawnLogic();
    s._vp = { halfW };
    s._worldHalf = Math.max(halfW, halfW * worldScreens);
    s._gscale = gscale;
    s._roamDir = 1;
    return s;
}

/** 与 _clampCam 同式：镜头不越出世界 */
function clampCam (s, x) {
    const maxCam = Math.max(0, s._worldHalf - s._vp.halfW);
    return Math.max(-maxCam, Math.min(maxCam, x));
}

const EDGE = BATTLE.spawnEdgeMargin;
const SCREENS = BATTLE.spawnScreens;

console.log(`\n[0] 配置读到的真实值：spawnScreens=${SCREENS} spawnEdgeMargin=${EDGE}`);
ok('spawnScreens 是万分比还原后的倍数（> 1 屏半）', SCREENS > 1);
ok('spawnEdgeMargin 为正（含角色半宽）', EDGE > 100);

console.log('\n[1] 开局：三档设备刷新点都在可视区之外');
for (const d of DEVICES) {
    const s = mk(d.halfW);
    // 与 _startBattle 一致：主角从世界原点出发（不再按世界宽度取比例）
    const heroX = 0;
    const camX = clampCam(s, heroX);
    const r = s._resolveSpawn(heroX, camX, BATTLE.spawnDistance * s._gscale, 200);
    const gap = Math.abs(r.x - camX);
    ok(`${d.name}：刷新点在屏外（${gap.toFixed(0)} > 半宽 ${d.halfW}）`, gap > d.halfW);
    ok(`${d.name}：还留够 ${EDGE}px 边距（敌人整体不露头）`, gap >= d.halfW + EDGE * 0.9);
    ok(`${d.name}：方向朝前（dir=1）`, r.dir === 1);
    ok(`${d.name}：在射程之外`, Math.abs(r.x - heroX) > 200 * s._gscale * 1.3);
}

console.log('\n[2] 连战：主角贴着世界右边界、还要往右刷 → 掉头从左侧刷');
{
    const s = mk(360);
    const heroX = s._worldHalf - 110;
    const camX = clampCam(s, heroX);
    const r = s._resolveSpawn(heroX, camX, BATTLE.spawnDistance * s._gscale, 200);
    const gap = Math.abs(r.x - camX);
    ok('掉头（dir=-1）', r.dir === -1);
    ok(`仍然屏外（${gap.toFixed(0)} > 半宽 360）`, gap > 360);
    ok('没有和主角叠在一起', Math.abs(r.x - heroX) > 300);
}

console.log('\n[3] 镜头已经前瞻到主角前方：敌人仍要整体在屏外（前瞻补偿 + 屏外硬约束兜住）');
{
    const old = BATTLE.spawnScreens;
    BATTLE.spawnScreens = 0.5;            // 压到最小，逼出「前瞻补偿」这一条
    const s = mk(360, 40);
    const heroX = 0;
    const camX = heroX + 180;             // 前瞻 0.5 × 半宽
    const r = s._resolveSpawn(heroX, camX, 0, 0);
    BATTLE.spawnScreens = old;
    const gap = Math.abs(r.x - camX);
    ok(`前置镜头下仍屏外（${gap.toFixed(0)} > 半宽 360）`, gap > 360);
    ok(`留够 ${EDGE}px 边距（${gap.toFixed(0)} ≥ ${(360 + EDGE * 0.9).toFixed(0)}）`, gap >= 360 + EDGE * 0.9);
}

console.log('\n[4] 配置随动：调大 spawnScreens，刷得更远');
{
    const far = (screens) => {
        const old = BATTLE.spawnScreens;
        BATTLE.spawnScreens = screens;
        const s = mk(360, 40);            // 世界足够宽，排除边界压缩干扰
        const r = s._resolveSpawn(0, 0, 0, 0);
        BATTLE.spawnScreens = old;
        return r.x;
    };
    const a = far(1.7);
    const b = far(3.0);
    ok(`1.7 屏 → ${a.toFixed(0)}px`, a > 360);
    ok(`3.0 屏 → ${b.toFixed(0)}px，比 1.7 屏更远`, b > a + 300);
}

console.log('\n[4b] 调小 spawnScreens：确实刷得更近，但仍被兜底顶在屏外');
{
    const at = (screens) => {
        const old = BATTLE.spawnScreens;
        BATTLE.spawnScreens = screens;
        const s = mk(360, 40);           // 世界足够宽，排除边界压缩干扰
        const r = s._resolveSpawn(0, 0, 0, 0);
        BATTLE.spawnScreens = old;
        return r.x;
    };
    const near = at(0.5);
    const dflt = at(SCREENS);
    ok(`0.5 屏 → ${near.toFixed(0)}px，比默认 ${dflt.toFixed(0)}px 更近`, near < dflt - 100);
    ok('调小之后仍然在屏外（兜底生效）', near >= 360);
}

console.log('\n[5] 射程保护：主角射程特别远时，不能一开局就在射程内');{
    const s = mk(360, 40);
    const r = s._resolveSpawn(0, 0, 0, 3000);   // 3000 × gscale(0.5) × 1.35
    ok(`距离 ${r.x.toFixed(0)} ≥ 射程×1.35（2025）`, r.x >= 2025 - 1);
}

console.log('\n[6] 反向证明：把 spawnEdgeMargin 归零，敌人中心就压在屏幕边缘上');
{
    const old = BATTLE.spawnEdgeMargin;
    const oldS = BATTLE.spawnScreens;
    BATTLE.spawnEdgeMargin = 0;
    BATTLE.spawnScreens = 0.2;
    const s = mk(360, 40);
    const r = s._resolveSpawn(0, 0, 0, 0);
    const gap = Math.abs(r.x - 0);
    eq(`无留白时敌人中心正好落在可视边缘（gap=${gap.toFixed(0)}）`, gap, 360, 1);
    ok('此时「整体在屏外」不成立 —— 边距参数确实在起作用', !(gap > 360 + 1));
    BATTLE.spawnEdgeMargin = old;
    BATTLE.spawnScreens = oldS;
}

console.log('\n[7] 静态约束：两处刷新都走 _resolveSpawn，没有回退到旧的固定距离算法');
{
    const src = fs.readFileSync(
        path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'BattleManager.ts'),
        'utf8',
    );
    const calls = (src.match(/_resolveSpawn\(/g) || []).length;
    eq('_resolveSpawn 有 2 处调用（开局 + 连战）', calls, 2);
    ok('不再有旧变量 spawnDist', !/spawnDist\b/.test(src));
    ok('两处都按实际间距算索敌距离', (src.match(/_aggroDist = Math\.abs\(/g) || []).length === 2);
    // 前瞻补偿与屏外硬约束是双重保险，删任何一个都会让「敌人露半截」复现
    ok('保留镜头前瞻补偿', /const lookahead = Math\.max\(0, \(camX - anchorX\) \* dir\)/.test(src));
    ok('保留屏外硬约束（推到刚好出屏）', /camX \+ side \* \(halfW \+ edge\)/.test(src));
}

console.log(`\nPASS / FAIL = ${pass} / ${fails.length}`);
if (fails.length) {
    console.log('失败项：');
    for (const f of fails) console.log(`  - ${f}`);
    process.exit(1);
}
