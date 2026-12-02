/**
 * 扫射判定：命中时刻由几何相交决定，而不是动画时间轴上的某个点
 *
 * 被测方法是真源码抽出来的原文（见 gen-sweep-logic.js），
 * 这里只搭假体 + 断言，不重写任何判定。
 */
const fs = require('fs');
const path = require('path');
const { SweepLogic, WindowLogic, FlushLogic, HIT_DEFAULT_WIDTH } = require('./out/src/SweepLogic.js');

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

const DT = 1 / 60;

function mkFighter (x, opts = {}) {
    return {
        x,
        facing: opts.facing === undefined ? 1 : opts.facing,
        state: opts.state === undefined ? 'skill' : opts.state,
        actionTime: 0,
        node: { isValid: opts.nodeValid !== false },
        alive: opts.alive !== false,
        win: opts.win === undefined ? { begin: 0.2, end: 1.2 } : opts.win,
        range: opts.range === undefined ? 400 : opts.range,
        hitWindowOf () { return this.win; },
        rangeOf () { return this.range; },
    };
}

function mkDef (over = {}) {
    return {
        name: '射线',
        hits: [{
            kind: 'sweep',
            at: Number.NaN,
            begin: Number.NaN,
            end: Number.NaN,
            length: 400,
            width: 0,
            targetPolicy: 'once',
            interval: 0,
            effects: [],
            shake: 0,
            ...over,
        }],
    };
}

/** 跑一遍区间：从 0 推到 end + 一帧，返回命中记录 */
function run (s, caster, target, def, stopAt) {
    s._left = caster;
    s._right = target;
    s._registerSweeps(caster, def);
    const end = stopAt === undefined ? caster.win.end + DT : stopAt;
    for (let t = 0; t <= end + 1e-9; t += DT) {
        caster.actionTime = t;
        s._tickSweeps(DT);
    }
    return s.hits;
}

console.log('\n[1] 距离决定命中时刻：近的先被扫到、远的后被扫到');
{
    const def = mkDef();
    const near = mkFighter(150);
    const s1 = new SweepLogic(); s1._gscale = 1;
    const c1 = mkFighter(0);
    run(s1, c1, near, def);
    // 命中条件：dx ≤ front + half，half = 80/2 = 40 → front ≥ 110
    // p = 110/400 = 0.275 → t = 0.2 + 0.275 = 0.475
    ok('近（150px）命中一次', s1.hits.length === 1);
    eq('近目标命中时刻 ≈ 0.475s', s1.hits[0].t, 0.475, 0.02);

    const far = mkFighter(330);
    const s2 = new SweepLogic(); s2._gscale = 1;
    const c2 = mkFighter(0);
    run(s2, c2, far, def);
    // front ≥ 290 → p = 0.725 → t ≈ 0.925
    ok('远（330px）也命中一次', s2.hits.length === 1);
    eq('远目标命中时刻 ≈ 0.925s', s2.hits[0].t, 0.925, 0.02);

    ok('远的命中严格晚于近的', s2.hits[0].t > s1.hits[0].t + 0.3);
}

console.log('\n[2] 敌人跑出射程 → 全程不命中，并留下落空日志');
{
    const s = new SweepLogic(); s._gscale = 1;
    const c = mkFighter(0);
    run(s, c, mkFighter(520), mkDef());
    eq('射程 400 打不到 520', s.hits.length, 0);
    ok('日志里有「扫射落空」', s.logs.some((l) => l.includes('扫射落空')));
}

console.log('\n[3] once：一次区间内同一目标只结算一次（否则会按帧数打几十次）');
{
    const s = new SweepLogic(); s._gscale = 1;
    const c = mkFighter(0);
    run(s, c, mkFighter(100), mkDef());
    eq('1 秒区间内只命中 1 次', s.hits.length, 1);
}

console.log('\n[4] repeat：持续灼烧按 interval 节流');
{
    const s = new SweepLogic(); s._gscale = 1;
    const c = mkFighter(0);
    run(s, c, mkFighter(100), mkDef({ targetPolicy: 'repeat', interval: 0.2 }));
    // 首次 ≈0.35s，之后每 0.2s 一跳，到 1.2s 结束 → 约 5 次
    ok(`命中 ${s.hits.length} 次（期望 4~6）`, s.hits.length >= 4 && s.hits.length <= 6);
    let minGap = Infinity;
    for (let i = 1; i < s.hits.length; i += 1) {
        minGap = Math.min(minGap, s.hits[i].t - s.hits[i - 1].t);
    }
    ok(`相邻两次间隔 ≥ 0.2s（实测 ${minGap.toFixed(3)}）`, minGap >= 0.2 - 1e-6);
}

console.log('\n[5] 背后的目标不判定');
{
    const s = new SweepLogic(); s._gscale = 1;
    const c = mkFighter(0);
    run(s, c, mkFighter(-120), mkDef());
    eq('身后 120px 不命中', s.hits.length, 0);

    const s2 = new SweepLogic(); s2._gscale = 1;
    const c2 = mkFighter(0, { facing: -1 });
    run(s2, c2, mkFighter(-120), mkDef());
    eq('转身后同一位置就命中', s2.hits.length, 1);
}

console.log('\n[6] 区间开始前不判定；动作被打断后立即作废');
{
    const s = new SweepLogic(); s._gscale = 1;
    const c = mkFighter(0);
    s._left = c; s._right = mkFighter(100);
    s._registerSweeps(c, mkDef());
    for (let t = 0; t < 0.2; t += DT) { c.actionTime = t; s._tickSweeps(DT); }
    eq('区间（0.2s 起）之前一次都没打', s.hits.length, 0);

    // 跑到快命中时打断
    for (let t = 0.2; t < 0.34; t += DT) { c.actionTime = t; s._tickSweeps(DT); }
    eq('打断前仍未命中（射线还没推到）', s.hits.length, 0);
    c.state = 'hurt';
    for (let t = 0.34; t < 1.3; t += DT) { c.actionTime = t; s._tickSweeps(DT); }
    eq('打断后不再命中', s.hits.length, 0);
    eq('被打断的区间已从表里摘掉', s._sweeps.length, 0);
}

console.log('\n[7] length = 0 时回落技能射程');
{
    const s = new SweepLogic(); s._gscale = 1;
    const c = mkFighter(0, { range: 600 });
    run(s, c, mkFighter(520), mkDef({ length: 0 }));
    eq('射程 600 能打到 520', s.hits.length, 1);
}

console.log('\n[8] width 决定容差：调宽能把边缘目标糊进来');
{
    const s = new SweepLogic(); s._gscale = 1;
    const c = mkFighter(0);
    // length 400 全程推满后 front = 400，目标 460：默认 half=40 → 460 ≤ 440 不成立
    run(s, c, mkFighter(460), mkDef());
    eq('460px 超出默认容差 → 打不到', s.hits.length, 0);

    const s2 = new SweepLogic(); s2._gscale = 1;
    run(s2, mkFighter(0), mkFighter(460), mkDef({ width: 200 }));
    eq('把 width 调到 200（half=100）→ 打得倒', s2.hits.length, 1);
}

console.log('\n[9] 判定区间取值：事件优先，配置兜底，都没有则 null');
{
    const w = new WindowLogic();
    w._endAt = 2;
    w._hitKinds = ['sweep', 'sweep', 'sweep', 'instant'];
    w._winBeginAt = [0.3, -1, -1, 0.5];
    w._winEndAt = [0.9, -1, -1, 0.8];
    w._winBeginRatio = [0.1, 0.2, Number.NaN, 0.1];
    w._winEndRatio = [0.5, 0.6, Number.NaN, 0.5];

    const byEvent = w.hitWindowOf(0);
    ok('有事件时用事件时刻', byEvent && Math.abs(byEvent.begin - 0.3) < 1e-9 && Math.abs(byEvent.end - 0.9) < 1e-9);
    const byCfg = w.hitWindowOf(1);
    ok('没事件时回落配置毫秒（0.2×2s ~ 0.6×2s）',
        byCfg && Math.abs(byCfg.begin - 0.4) < 1e-9 && Math.abs(byCfg.end - 1.2) < 1e-9);
    eq('两者都没有 → null', w.hitWindowOf(2), null);
    eq('instant 段 → null（它走时间轴，不走区间）', w.hitWindowOf(3), null);
    eq('越界下标 → null', w.hitWindowOf(9), null);
}

console.log('\n[10] 动作结束时的兜底：instant 补发，sweep 不补发');
{
    const f = new FlushLogic();
    f._hitAts = [0.5, 0.8, Number.NaN];
    f._hitFired = [true, false, false];
    f._hitKinds = ['instant', 'instant', 'sweep'];
    f._onHit = (i) => f.fired.push(i);
    f._flushMissingHits();
    eq('补发了第 2 段（下标 1）', f.fired.join(','), '1');
    ok('没有补发 sweep 段（下标 2）', !f.fired.includes(2));
    ok('sweep 缺事件留下告警', FlushLogic.warns.some((w) => w.startsWith('sweep|')));

    // 全都打过 → 一次都不补
    const g = new FlushLogic();
    g._hitAts = [0.5]; g._hitFired = [true]; g._hitKinds = ['instant'];
    g._onHit = (i) => g.fired.push(i);
    g._flushMissingHits();
    eq('已结算的段不重复补发', g.fired.length, 0);
}

console.log('\n[11] 接线：扫射必须接进主循环，且时机正确（静态检查）');
{
    const bm = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'BattleManager.ts'), 'utf8');
    const ft = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'Fighter.ts'), 'utf8');

    const tickAt = bm.indexOf('this._tickSweeps(sdt);');
    ok('update 里调用了 _tickSweeps(sdt)', tickAt > 0);
    ok('_tickSweeps 排在 L.tick 之后（读的是本帧动作进度）',
        tickAt > bm.indexOf('L.tick(sdt);'));
    ok('_tickSweeps 排在沙盒分支之前（调试也生效）',
        tickAt < bm.indexOf('if (this._probeSandbox) {'));

    const regAt = bm.indexOf('this._registerSweeps(caster, def);');
    ok('_registerSweeps 在 playSkill 之前登记',
        regAt > 0 && regAt < bm.indexOf('caster.playSkill('));
    ok('登记前会清掉同一施法者的旧区间', /_dropSweepsOf\(caster\)/.test(bm));

    ok('进度用动作时间（不是独立计时器）',
        /caster\.actionTime/.test(bm) && /hitWindowOf\(s\.hitIndex\)/.test(bm));

    ok('Fighter 认三种事件名', /HIT_BEGIN_EVENT/.test(ft) && /HIT_END_EVENT/.test(ft)
        && /'hitBegin'/.test(ft) && /'hitEnd'/.test(ft));
    ok('Fighter 暴露 actionTime 与 hitWindowOf',
        /public get actionTime/.test(ft) && /public hitWindowOf/.test(ft));
    ok('切换动作时清空区间状态', /private _clearHitState/.test(ft));
    ok('默认容差常量存在', HIT_DEFAULT_WIDTH > 0);
}

console.log(`\n===== ${pass} PASS / ${fails.length} FAIL =====`);
if (fails.length) { console.log('失败项：\n  ' + fails.join('\n  ')); process.exit(1); }
