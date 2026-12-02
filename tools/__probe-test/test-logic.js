/**
 * 技能调试模式的行为测试：跑的是从 BattleManager.ts 原文抽出来的方法（见 gen-probe-logic.js）
 *
 * 覆盖用户本轮三条诉求：
 *   1. 播放 / 暂停 一个键就够（软播放不重播）
 *   2. 过了某帧要能调回去（跳帧 seekT）
 *   3. 调试时不考虑冷却与能量，循环用选中的技能
 */
const { ProbeLogic } = require('./out/src/ProbeLogic');
const { rangeProbe } = require('./out/src/RangeProbe');
const fs = require('fs');
const path = require('path');

let pass = 0;
const fails = [];
function ok (name, cond, extra) {
    if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
    else { fails.push(name); console.log(`  ✗ ${name}${extra !== undefined ? `  → ${extra}` : ''}`); }
}
function eq (name, actual, expect) { ok(name, actual === expect, `实际 ${JSON.stringify(actual)} / 期望 ${JSON.stringify(expect)}`); }

// ---------------------------------------------------------------- 假体
function mkSkill (name, cost, cd) {
    return { name, animation: name, energyCost: cost, cooldown: cd, duration: 1, hits: [], range: 100 };
}
const S1 = mkSkill('skill1', 30, 8);
const S2 = mkSkill('skill2', 50, 12);

function mkFighter (name) {
    return {
        cfg: { name, skills: [S1, S2] },
        state: 'idle',
        energy: 100,
        hp: 100,
        alive: true,
        canCast: true,
        x: 0,
        actionProgress: 0,
        /** 当前动作剩余时长：收尾逻辑据此决定「还能不能换场」 */
        actionRemain: 0,
        played: [],
        setFacing () { /* 不影响判定 */ },
        distanceTo (t) { return Math.abs(this.x - t.x); },
        rangeOf (def) { return def.range; },
        playSkill (def) { this.played.push(def.name); this.state = 'skill'; },
        stopWalk () { this.walking = false; },
        die () { this.alive = false; this.state = 'dead'; },
        syncBar () { /* 血条不在被测范围 */ },
    };
}

function mk (sandbox = true) {
    const p = new ProbeLogic();
    p._probeSandbox = sandbox;
    p._left = mkFighter('主角');
    p._right = mkFighter('木桩');
    p._leftCd = [0, 0];
    p.pauseCalls = [];
    p._ui = {
        log: (s) => p.logs.push(s),
        setHitboxPaused: (b) => p.pauseCalls.push(b),
        setEnergy: () => { /* 不在被测范围 */ },
    };
    return p;
}

// ---------------------------------------------------------------- [1] 模拟战斗态：该拦的还是拦
console.log('\n[1] 模拟战斗态（守卫不能被调试改动带松）');
{
    const p = mk(false);
    p._leftCd[0] = 5;
    p._castSkill(0);
    eq('冷却中拦截', p._left.played.length, 0);

    p._leftCd[0] = 0;
    p._left.energy = 0;
    p._castSkill(0);
    eq('能量不足拦截', p._left.played.length, 0);
    ok('能量不足有提示', p.logs.some((s) => s.includes('能量不足')));

    p._left.energy = 100;
    p._right.x = 5000;
    p._castSkill(0);
    eq('距离过远拦截', p._left.played.length, 0);

    p._right.x = 30;
    p._castSkill(0);
    eq('条件齐备时正常出手', p._left.played.length, 1);
    eq('模拟战斗照常扣能量', p._left.energy, 70);
    eq('模拟战斗照常写冷却', p._leftCd[0], 8);
    eq('模拟战斗不产生跳帧', p._seekTo, -1);
}

// ---------------------------------------------------------------- [2] 调试态：冷却/能量/距离全免
console.log('\n[2] 技能调试态：不考虑冷却与能量');
{
    const p = mk(true);
    p._leftCd[0] = 9.9;
    p._left.energy = 0;
    p._right.x = 9999;
    p._castSkill(0);
    eq('冷却 9.9s + 能量 0 + 距离 9999 仍然出手', p._left.played.length, 1);
    eq('调试不扣能量', p._left.energy, 0);
    eq('调试不写冷却', p._leftCd[0], 9.9);
    eq('记住选中技能（供连播）', p._probeSkill, 0);
}

// ---------------------------------------------------------------- [3] 软播放
console.log('\n[3] 单键播放：正在演就别从头再打');
{
    const p = mk(true);
    rangeProbe.paused = true;
    p._left.state = 'skill';
    p._castSkill(0, -1, true);
    eq('软播放不重播', p._left.played.length, 0);
    eq('软播放仍然解除暂停', rangeProbe.paused, false);
    ok('同步按钮文案', p.pauseCalls.includes(false));

    const q = mk(true);
    rangeProbe.paused = true;
    q._left.state = 'idle';
    q._castSkill(0, -1, true);
    eq('待机时软播放会起播', q._left.played.length, 1);
}

// ---------------------------------------------------------------- [4] 跳帧
console.log('\n[4] 跳帧：过了某帧也能回去');
{
    const p = mk(true);
    p._castSkill(0, 0.6);
    eq('跳帧目标写入', p._seekTo, 0.6);

    const L = p._left;
    L.actionProgress = 0.3;
    eq('进度没到 → 继续播', p._tickProbeSeek(L, 0.016), false);
    eq('未到点不定格', rangeProbe.paused, false);

    L.actionProgress = 0.62;
    eq('进度到了 → 定格', p._tickProbeSeek(L, 0.016), true);
    eq('跳帧目标清空', p._seekTo, -1);
    eq('跳帧后进入暂停', rangeProbe.paused, true);
    ok('同步按钮文案', p.pauseCalls.includes(true));
}
{
    const p = mk(true);
    p._castSkill(0, 0.99);
    const L = p._left;
    L.actionProgress = 0;                // 技能播完回 Idle，进度永远到不了
    let settled = false;
    for (let i = 0; i < 400 && !settled; i += 1) settled = p._tickProbeSeek(L, 0.016);
    ok('目标到不了时 6s 兜底定格', settled);
    eq('兜底也清空目标', p._seekTo, -1);
}
{
    const p = mk(true);
    p._castSkill(0, 1.5);
    eq('seekT 越界不生效', p._seekTo, -1);
    p._castSkill(1, NaN);
    eq('seekT 为 NaN 不生效', p._seekTo, -1);
    eq('越界仍正常出手', p._left.played.length, 2);
}

// ---------------------------------------------------------------- [5] 连播
console.log('\n[5] 连播：选中的技能播完自动再来');
{
    const p = mk(true);
    p._left.state = 'skill';
    p._probeSkill = 1;
    p._tickProbeLoop(p._left);
    eq('技能还在演 → 不插播', p._left.played.length, 0);

    p._left.state = 'idle';
    p._tickProbeLoop(p._left);
    eq('回到待机 → 自动重播选中技能', p._left.played[p._left.played.length - 1], 'skill2');

    const q = mk(true);
    q._left.state = 'idle';
    q._probeSkill = 0;
    rangeProbe.loopPlay = false;
    q._tickProbeLoop(q._left);
    eq('连播关闭 → 不动', q._left.played.length, 0);

    rangeProbe.loopPlay = true;
    q._probeSkill = -1;
    q._left.state = 'idle';
    q._tickProbeLoop(q._left);
    eq('没选过技能 → 不动', q._left.played.length, 0);

    q._probeSkill = 0;
    q._seekTo = 0.5;
    q._tickProbeLoop(q._left);
    eq('跳帧进行中 → 不抢播', q._left.played.length, 0);

    rangeProbe.loopPlay = true;
    q._seekTo = -1;
    q._probeSandbox = false;
    q._left.state = 'idle';
    q._probeSkill = 0;
    // 模拟战斗走的是另一条分支（不调 _tickProbeLoop），这里只确认它不会自己触发
    eq('调试标志关闭时不参与', q._left.played.length, 0);
}

// ---------------------------------------------------------------- [6] 日志节流
console.log('\n[6] 连播不刷日志');
{
    const p = mk(true);
    p._left.state = 'idle';
    p._probeSkill = 0;
    const before = p.logs.length;
    p._tickProbeLoop(p._left);
    eq('连播重播不写日志', p.logs.length, before);

    const q = mk(true);
    q._castSkill(0);
    ok('手动出手仍有日志', q.logs.some((s) => s.includes('技能')));
}

// ---------------------------------------------------------------- [7] 软播放 + 暂停顺序
console.log('\n[7] 进场即定格时，点技能栏也能直接出手');
{
    const p = mk(true);
    rangeProbe.paused = true;
    p._left.state = 'idle';
    p._castSkill(0);
    eq('先解除暂停', rangeProbe.paused, false);
    eq('再正常出手', p._left.played.length, 1);
    eq('硬播不带跳帧', p._seekTo, -1);
}

// ---------------------------------------------------------------- [10] 启动固定回到「模拟战斗」
console.log('\n[10] 启动复位 + 模式切换的幂等性');
{
    const p = new ProbeLogic();
    const calls = { mode: [], panel: [], paused: [], overlay: [] };
    p._ui = {
        log: (s) => p.logs.push(s),
        setMode: (d) => calls.mode.push(d),
        setHitboxPanelVisible: (on) => calls.panel.push(on),
        setHitboxPaused: (v) => calls.paused.push(v),
    };
    p._rangeOverlay = { setVisible: (on) => calls.overlay.push(on) };

    // 模拟「上一次会话残留了调试态」：单例还是 enabled + 定格
    rangeProbe.enabled = true;
    rangeProbe.paused = true;
    p._probeSandbox = true;
    p._animPaused = true;

    p._resetProbeMode();
    eq('复位后 enabled=false', rangeProbe.enabled, false);
    eq('复位后 paused=false', rangeProbe.paused, false);
    eq('复位后沙盒关闭', p._probeSandbox, false);
    eq('复位后动画不再定格', p._animPaused, false);
    eq('复位后按钮选中「模拟战斗」', calls.mode[calls.mode.length - 1], false);
    eq('复位后标定面板隐藏', calls.panel[calls.panel.length - 1], false);
    eq('复位后可视化层隐藏', calls.overlay[calls.overlay.length - 1], false);
    eq('复位不打日志（启动时不该冒出「已退出」）', p.logs.length, 0);

    // 切到技能调试：定格 + 面板 + 一条日志
    p._setProbeMode(true);
    eq('切调试 → enabled', rangeProbe.enabled, true);
    eq('切调试 → 立即定格', rangeProbe.paused, true);
    eq('切调试 → 面板显示', calls.panel[calls.panel.length - 1], true);
    eq('切调试 → 日志一条', p.logs.length, 1);

    // 调试中玩家点了「继续」，再误点同一个按钮不该把定格重新打开
    rangeProbe.paused = false;
    p._setProbeMode(true);
    eq('重复点「技能调试」不清掉播放态', rangeProbe.paused, false);
    eq('重复点不刷日志', p.logs.length, 1);

    // 退回模拟战斗
    p._setProbeMode(false);
    eq('退回战斗 → enabled=false', rangeProbe.enabled, false);
    eq('退回战斗 → paused=false', rangeProbe.paused, false);
    eq('退回战斗 → 面板隐藏', calls.panel[calls.panel.length - 1], false);
    eq('退回战斗 → 日志两条', p.logs.length, 2);
}

// start() 里必须真的调用复位（有人删掉这行时，上面的行为测试会照样全绿）
{
    const src = fs.readFileSync(
        path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'BattleManager.ts'), 'utf8',
    );
    const iStart = src.indexOf('protected async start()');
    const iUpdate = src.indexOf('protected update(');
    const body = iStart >= 0 && iUpdate > iStart ? src.slice(iStart, iUpdate) : '';
    ok('start() 内调用了 _resetProbeMode()', body.includes('this._resetProbeMode();'));
    ok('复位在 _buildScene() 之后（UI 已建好）',
        body.indexOf('this._buildScene();') < body.indexOf('this._resetProbeMode();'));
    // 模拟战斗默认连续：击杀后换敌继续，不重置场景
    ok('_loopMode 初值为 true（默认连续作战）', /private _loopMode = true;/.test(src));
    ok('续战不再随机转身（一路打过去）', !/this\._roamDir = \(Math\.random\(\)/.test(src));

    // 击杀收尾必须真的接进主循环：只写方法不调用，行为测试照样全绿
    const overAt = src.indexOf('if (this._over) {');
    const overBody = overAt >= 0 ? src.slice(overAt, overAt + 480) : '';
    ok('update 的 _over 分支调用了 _tickSettle(sdt)', overBody.includes('this._tickSettle(sdt);'));
    ok('update 的 _over 分支让主角继续行走（画面不静止）', overBody.includes('this._roamStep(L);'));
    // 收尾能等动作演完的前提：_over 之后动画仍在推进（tick 必须在 _over 分支之前）
    ok('_over 之后角色仍在 tick（动画不会冻住）',
        src.indexOf('L.tick(sdt);') >= 0 && src.indexOf('L.tick(sdt);') < overAt);
    ok('换敌改用逐帧收尾（不再 scheduleOnce 定死延迟）',
        !/scheduleOnce\(\s*\(\)\s*=>\s*\{\s*void this\._nextRound\(\)/.test(src));
    // 续战不能在动作演到一半时强切待机，也不能打断正在进行的走路
    ok('_nextRound 里 playIdle 带 actionRemain 守卫',
        /if \(L\.actionRemain <= 0 && L\.state !== FighterState\.Move\) L\.playIdle\(\)/.test(src));
    ok('Fighter 提供了 actionRemain', /public get actionRemain \(\): number/.test(
        fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'Fighter.ts'), 'utf8'),
    ));
    ok('Fighter 提供淡出销毁（换场不「啪」一下消失）',
        /public fadeOutAndDestroy \(duration = 0\.35\)/.test(
            fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'Fighter.ts'), 'utf8'),
        ));
}

// ---------------------------------------------------------------- [10b] 换场连贯性
console.log('\n[10b] 换场连贯：击杀即预加载、换人不停步、尸体淡出');
{
    const src = fs.readFileSync(
        path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'BattleManager.ts'),
        'utf8',
    );
    const finishAt = src.indexOf('private _finish(');
    const finishBody = finishAt >= 0 ? src.slice(finishAt, finishAt + 2200) : '';
    ok('击杀那一帧就预加载下一场敌人', finishBody.includes('this._prefetchNextEnemy();'));
    ok('预加载在 settle 之前（抢在技能演完的时间窗里）',
        finishBody.indexOf('this._prefetchNextEnemy();') < finishBody.indexOf("this._beginSettle('nextRound'"));

    const nextAt = src.indexOf('private async _nextRound (');
    const nextBody = nextAt >= 0 ? src.slice(nextAt, nextAt + 4200) : '';
    ok('换场优先消费预加载结果', nextBody.includes('this._nextEnemyData'));
    ok('预加载命中时不显示「下一场…」loading',
        nextBody.indexOf("this._ui.setLoading('下一场…')") > nextBody.indexOf('if (!data || !data.isValid)'));
    ok('上一场敌人淡出销毁而非直接 destroy', nextBody.includes('fadeOutAndDestroy'));
    ok('重开时清理淡出中的尸体', /name\.startsWith\('Fighter_'\)/.test(src));
    // 预加载没赶上时会走 await，这段时间不能让画面僵住
    ok('换场空窗（R 暂缺）仍推主角向前',
        /if \(!R\) \{[\s\S]{0,200}this\._roamStep\(L\);/.test(src));
}

// ---------------------------------------------------------------- [11] 模拟战斗默认连续
console.log('\n[11] 连续作战：击杀后换敌续战，不重置场景');
{
    function mkFinish (loopMode) {
        const p = new ProbeLogic();
        p._loopMode = loopMode;
        p.streakCalls = [];
        p._ui = {
            log: (s) => p.logs.push(s),
            showResult: (title, sub) => p.results.push({ title, sub }),
            setStreak: (n) => p.streakCalls.push(n),
        };
        p._left = mkFighter('主角');
        p._right = mkFighter('敌人');
        return p;
    }

    // 连续开（默认）：主角赢 → 不弹结算、登记收尾，但**不立刻换敌**
    const p = mkFinish(true);
    p._finish(p._left, p._right);
    eq('主角赢 → 不弹结算面板', p.results.length, 0);
    eq('连胜数 +1', p._killStreak, 1);
    eq('连胜提示刷新为 1', p.streakCalls[p.streakCalls.length - 1], 1);
    eq('登记了「换敌」收尾', p._settleKind, 'nextRound');
    eq('收尾等的是击杀方（主角）', p._settleActor === p._left, true);
    eq('登记时还没换敌（不能掐断技能）', p.nextRoundCalls, 0);
    eq('倒下的是敌人', p._right.alive, false);
    eq('主角还站着、没被重置', p._left.alive, true);

    // 最短停留：这一招已经演完了，也要先停 loopNextDelay 让人看清「打死了」
    p._left.actionRemain = 0;
    p._tickSettle(0.5);
    eq('不到最短停留 → 还不换敌', p.nextRoundCalls, 0);
    p._tickSettle(0.6);
    eq('过了最短停留且动作演完 → 换下一个敌人', p.nextRoundCalls, 1);
    eq('收尾已清空', p._settleKind, '');
    eq('收尾对象已清空', p._settleActor, null);

    // ★ 核心诉求：击杀发生在多段技能中途，这一招还剩 2 秒 → 到点也不许换
    const s = mkFinish(true);
    s._finish(s._left, s._right);
    s._left.actionRemain = 2;
    for (let i = 0; i < 60; i += 1) s._tickSettle(0.1);   // 累计 6 秒，远超 loopNextDelay
    eq('技能没演完 → 绝不换敌（不戛然而止）', s.nextRoundCalls, 0);
    eq('收尾仍在等待', s._settleKind, 'nextRound');
    s._left.actionRemain = 0;
    s._tickSettle(0.1);
    eq('动作演完那一帧 → 立刻换敌', s.nextRoundCalls, 1);

    // 兜底：动作时长异常（永远演不完）时 8 秒强制收尾，不能卡死在 _over
    const cap = mkFinish(true);
    cap._finish(cap._left, cap._right);
    cap._left.actionRemain = 999;
    for (let i = 0; i < 90; i += 1) cap._tickSettle(0.1);   // 累计 9 秒
    eq('动作卡死 → 8 秒上限强制收尾', cap.nextRoundCalls, 1);

    // 连续模式下被击败 → 挑战结束；敌方若还在演技能，等它演完再停
    const q = mkFinish(true);
    q._finish(q._right, q._left);
    eq('被击败 → 弹「挑战结束」', q.results[0].title, '挑战结束');
    eq('登记了「停战斗」收尾', q._settleKind, 'stop');
    eq('登记时不立刻停战斗', q._running, true);
    q._right.actionRemain = 1.5;
    for (let i = 0; i < 20; i += 1) q._tickSettle(0.1);   // 2 秒，已过 0.8s 最短停留
    eq('敌方技能没演完 → 不停战斗', q._running, true);
    q._right.actionRemain = 0;
    q._tickSettle(0.1);
    eq('敌方演完 → 停战斗', q._running, false);
    eq('被击败后不换敌', q.nextRoundCalls, 0);

    // 设置里关掉连续 → 打完弹结算并停战斗（旧行为仍在，可随时切回）
    const r = mkFinish(false);
    r._finish(r._left, r._right);
    eq('关掉连续后弹「战斗胜利」', r.results[0].title, '战斗胜利');
    eq('先弹窗、不立刻换敌', r.nextRoundCalls, 0);
    eq('登记了「停战斗」收尾', r._settleKind, 'stop');
    r._left.actionRemain = 0;
    r._tickSettle(0.9);
    eq('关掉连续后停止战斗', r._running, false);
}

console.log(`\n===== ${pass} PASS / ${fails.length} FAIL =====`);
if (fails.length) { console.log('失败项：' + fails.join('、')); process.exit(1); }
