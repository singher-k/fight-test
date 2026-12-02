/**
 * 镜头前瞻 + 动画原速校正的行为验证
 *
 * 被测方法是从真源码抽出来的原文（见 gen-cam-speed-logic.js），
 * 这里只提供最小 this 与 Fighter 假体，不重写任何判定。
 */
const { CamLogic, SpeedLogic } = require('./out/src/CamSpeedLogic.js');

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

const HALF = 375;

function mkCam (heroX, foeX, heroDir) {
    const c = new CamLogic();
    c._vp = { halfW: HALF };
    c._worldHalf = 900;
    c._left = { alive: true, x: heroX, moveDir: heroDir };
    c._right = { alive: true, x: foeX };
    c._camX = heroX;          // 进场即对齐主角（与 _startBattle 一致）
    c._camTargetX = heroX;
    return c;
}
function run (c, frames) {
    for (let i = 0; i < frames; i += 1) c._updateCamera(1 / 60);
    return { heroPx: c._left.x - c._camX, foePx: c._right.x - c._camX };
}

console.log('\n[1] 开局：主角居中会让敌人出屏，前瞻后双方都要在屏内');
{
    const c = mkCam(-495, -45, 1);
    const before = { heroPx: 0, foePx: 450 };
    eq('改动前敌人确实出屏（距中心 450 > 半屏 375）', before.foePx > HALF, true);

    const r = run(c, 120);
    eq('主角落在屏幕左半区（< 0）', r.heroPx < 0, true);
    eq('主角落在左半区中间附近', r.heroPx, -HALF / 2, 45);
    ok('敌人完整在屏内（留出边距）', Math.abs(r.foePx) <= HALF - 100);
}

console.log('\n[2] 前瞻恒定：间距 300 也全额前瞻（旧版会衰减到 0.636）');
{
    // 恒定额 0.5×375 = 187.5；敌人投影 300-187.5=112.5 < edge 225，「敌人保护」不介入
    const right = run(mkCam(0, 300, 1), 120);
    eq('向右走 → 主角在左半区', right.heroPx < -60, true);
    eq('向右走 → 主角落在左半区中间', right.heroPx, -HALF / 2, 25);
    ok('敌人仍在屏内', Math.abs(right.foePx) <= HALF - 100);

    const left = run(mkCam(0, -300, -1), 120);
    eq('向左走 → 主角在右半区', left.heroPx > 60, true);
    eq('向左走 → 主角落在右半区中间', left.heroPx, HALF / 2, 25);
}

console.log('\n[2b] 跨度超过一屏：取中点对称裁切，主角不许贴边');
{
    const r = run(mkCam(0, 600, 1), 120);
    eq('主角仍在左半区', r.heroPx < 0, true);
    ok('主角没有贴到屏幕边（|px| < 320）', Math.abs(r.heroPx) < 320);
    ok('镜头没有把主角挤出画面', Math.abs(r.heroPx) < HALF);
}

console.log('\n[3] 贴身战斗：镜头不许回中（旧版在此滑回中心，对手被挤出画面）');
{
    const r = run(mkCam(0, 100, 1), 120);
    eq('贴身时主角仍在左半区中间', r.heroPx, -HALF / 2, 25);
    ok('贴身时敌人也在屏内', Math.abs(r.foePx) < HALF - 100);

    // 被绕背：站桩（moveDir=0）时前瞻方向跟「敌人所在侧」走，而不是沿用旧方向
    const back = run(mkCam(0, -100, 0), 120);
    eq('敌人绕到左侧 → 主角落在右半区中间', back.heroPx, HALF / 2, 25);
    ok('绕背后敌人仍在屏内', Math.abs(back.foePx) < HALF - 100);
}

console.log('\n[3b] 技能调试沙盒：镜头锁两人中点，不叠加前瞻（标定画面不许漂）');
{
    const c = mkCam(0, 120, 0);
    c._probeSandbox = true;
    const r = run(c, 120);
    eq('镜头正对两人中点', (r.heroPx + r.foePx) / 2, 0, 6);
    eq('主角落在中点左侧半个间距处', r.heroPx, -60, 8);
    ok('木桩也在屏内', Math.abs(r.foePx) < HALF - 100);

    // 关掉沙盒后必须恢复前瞻（不能把调试构图带到战斗中）
    const c2 = mkCam(0, 120, 0);
    c2._probeSandbox = false;
    const r2 = run(c2, 120);
    eq('退出调试后主角回到半区中间', r2.heroPx, -HALF / 2, 25);
}

console.log('\n[4] 静止保持方向，不来回抖');
{
    const c = mkCam(0, 600, 1);
    run(c, 120);
    c._left.moveDir = 0;                  // 停下来了
    const a = c._camX;
    run(c, 30);
    const b = c._camX;
    ok('静止后镜头不再移动', Math.abs(a - b) < 1);
    eq('静止后方向保持向右', c._camLookDir, 1);
}

console.log('\n[5] 世界边界：镜头不越界、不出 NaN');
{
    const c = mkCam(-780, -300, -1);
    const r = run(c, 120);
    ok('镜头被钳在世界内', Math.abs(c._camX) <= 525 + 0.001);
    ok('主角坐标仍是有限值', Number.isFinite(r.heroPx));
    ok('敌人坐标仍是有限值', Number.isFinite(r.foePx));
}

console.log('\n[6] 敌人超远（> 一屏）：仍不产生 NaN，且尽量把敌人往屏内拉');
{
    const c = mkCam(0, 1200, 1);
    const r = run(c, 120);
    ok('无 NaN', Number.isFinite(c._camX));
    ok('镜头朝敌人一侧推', c._camX > 0);
    ok('主角仍在画面内', Math.abs(r.heroPx) < HALF);
}

console.log('\n[7] 原速校正：配置时长比骨架短 → 抬到原长，倍速归 1');
{
    const s = new SpeedLogic();
    s.rawOf = { attack: 1.1667 };
    s._pendingName = 'attack';
    s._pendingTarget = 0.65;             // 旧常量
    s._endAt = 0.65;
    s._hitRatios = [0.45];
    s._hitAts = [0.65 * 0.45];

    s._syncNativeDuration();
    eq('逻辑时长抬到骨架原长', s._endAt, 1.1667, 1e-6);
    eq('倍速归 1（不再加速）', s._computeTimeScale(), 1, 1e-6);
    eq('打击点按同一比例后移', s._hitAts[0], 1.1667 * 0.45, 1e-6);
}

console.log('\n[8] 原速校正：配置比骨架长 → 保持变慢，不改');
{
    const s = new SpeedLogic();
    s.rawOf = { skill: 1.0 };
    s._pendingName = 'skill';
    s._pendingTarget = 2.0;
    s._endAt = 2.0;
    s._hitRatios = [0.5];
    s._hitAts = [1.0];

    s._syncNativeDuration();
    eq('逻辑时长保持 2.0', s._endAt, 2.0, 1e-6);
    eq('倍速 0.5（撑长）', s._computeTimeScale(), 0.5, 1e-6);
    eq('打击时刻不变', s._hitAts[0], 1.0, 1e-6);
}

console.log('\n[9] 原速校正：循环动作（idle / walk）不介入');
{
    const loop = new SpeedLogic();
    loop.rawOf = { idle: 2 };
    loop._pendingName = 'idle';
    loop._pendingTarget = 0;
    loop._endAt = -1;
    loop._syncNativeDuration();
    eq('循环动作 endAt 保持 -1', loop._endAt, -1);
    eq('循环动作倍速 1', loop._computeTimeScale(), 1);
}

console.log('\n[9b] 开关关闭时回到旧行为（按配置时长压缩）');
{
    // BATTLE 是生成的模块常量，这里拷一份把 animNativeSpeed 改成 false 再 require
    const fs = require('fs');
    const path = require('path');
    const srcPath = path.join(__dirname, 'out', 'src', 'CamSpeedLogic.js');
    const legacyPath = path.join(__dirname, 'out', 'src', '__legacy.js');
    fs.writeFileSync(
        legacyPath,
        fs.readFileSync(srcPath, 'utf8').replace('animNativeSpeed: true', 'animNativeSpeed: false'),
        'utf8',
    );
    const { SpeedLogic: Legacy } = require(legacyPath);

    const s = new Legacy();
    s.rawOf = { attack: 2 };
    s._pendingName = 'attack';
    s._pendingTarget = 0.65;
    s._endAt = 0.65;
    s._hitRatios = [0.5];
    s._hitAts = [0.325];
    s._syncNativeDuration();
    eq('开关关闭时 endAt 不变', s._endAt, 0.65, 1e-6);
    eq('开关关闭时仍加速（2/0.65）', s._computeTimeScale(), 2 / 0.65, 1e-6);
}

console.log('\n[9c] 地面 / 刻度跟着镜头（否则走到哪都能看见地面尽头）');
{
    const c = mkCam(0, 300, 1);
    for (let i = 0; i < 90; i += 1) c._updateCamera(1 / 60);
    const gx = c.groundTrace[c.groundTrace.length - 1];
    eq('地面节点 x = 镜头位置（钉在屏幕中心）', Math.abs(gx - c._camX), 0, 1e-6);
    const tx = c.tickTrace[c.tickTrace.length - 1];
    ok('刻度对齐到 480 的整数倍（世界里静止，不随镜头滑动）', Math.abs(tx % 480) < 1e-6);
    eq('刻度节点相对屏幕的偏移不超过 480（绘制范围可覆盖）', Math.abs(tx - c._camX) <= 480, true);
}

console.log('\n[10] 技能命中时刻的绝对秒（真配置抽样）');
{
    // zhaoyun attack_2：旧 duration 1.5s、at=1200ms → 比例 0.8，骨架 2.1667s
    const s = new SpeedLogic();
    s.rawOf = { attack_2: 2.1667 };
    s._pendingName = 'attack_2';
    s._pendingTarget = 1.5;
    s._endAt = 1.5;
    s._hitRatios = [1200 / 1500];
    s._hitAts = [1.5 * 0.8];
    s._syncNativeDuration();
    eq('仍未加速', s._computeTimeScale(), 1, 1e-6);
    eq('命中落在动作 80% 处（视觉位置不变）', s._hitAts[0] / s._endAt, 0.8, 1e-6);
    eq('命中绝对时刻按拉伸比延后', s._hitAts[0], 2.1667 * 0.8, 1e-6);
}

console.log('\n[11] 配置表一致性：skill.duration 必须是骨架原长，at 必须落在时长内');
{
    const fs = require('fs');
    const path = require('path');
    const CFG = path.join(__dirname, '..', '..', 'assets', 'resources', 'config');
    const SPINE = path.join(__dirname, '..', '..', 'assets', 'spine');
    const skills = JSON.parse(fs.readFileSync(path.join(CFG, 'skill.json'), 'utf8')).rows;
    const hits = JSON.parse(fs.readFileSync(path.join(CFG, 'hit.json'), 'utf8')).rows;

    // 骨架原长：json 骨架直接解析；.skel 用 anim.json 里同名的普攻时长做可信来源
    const raw = {};
    for (const id of fs.readdirSync(SPINE)) {
        const p = path.join(SPINE, id, `${id}.json`);
        if (!fs.existsSync(p)) continue;
        const j = JSON.parse(fs.readFileSync(p, 'utf8'));
        for (const [name, a] of Object.entries(j.animations || {})) {
            let m = 0;
            const stack = [a];
            while (stack.length) {
                const o = stack.pop();
                if (Array.isArray(o)) stack.push(...o);
                else if (o && typeof o === 'object') {
                    for (const [k, v] of Object.entries(o)) {
                        if (k === 'time' && typeof v === 'number') m = Math.max(m, v);
                        else if (v && typeof v === 'object') stack.push(v);
                    }
                }
            }
            raw[`${id}|${name}`] = Math.round(m * 1000);
        }
    }
    for (const r of JSON.parse(fs.readFileSync(path.join(CFG, 'anim.json'), 'utf8')).rows) {
        // 只有骨架解析不到（.skel）时才用 anim.json 的时长：它按 10ms 取整
        if (r.kind === 'attack' && r.anim && !raw[`${r.charId}|${r.anim}`]) {
            raw[`${r.charId}|${r.anim}`] = r.duration;
        }
    }

    const mismatch = [];
    for (const s of skills) {
        const k = `${s.charId}|${s.anim}`;
        const expect = raw[k];
        if (!expect) continue;                       // .skel 且 anim.json 里没有 → 无法核对
        if (Math.abs(s.duration - expect) > 2) mismatch.push(`${k}: 表 ${s.duration} / 骨架 ${expect}`);
    }
    eq('全部可核对的技能时长都等于骨架原长', mismatch.length, 0);
    if (mismatch.length) console.log('     ' + mismatch.slice(0, 5).join('\n     '));

    const dur = new Map(skills.map((s) => [`${s.charId}#${s.slot}`, s.duration]));
    const over = hits.filter((h) => {
        const d = dur.get(`${h.charId}#${h.slot}`);
        return h.at != null && d && h.at > d;
    });
    eq('没有超出演出时长的打击时刻', over.length, 0);
}

console.log(`\n===== ${pass} PASS / ${fails.length} FAIL =====`);
if (fails.length) process.exitCode = 1;
