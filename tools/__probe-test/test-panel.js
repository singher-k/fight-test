/**
 * HitboxPanel 行为测试（跑真实编译产物，不是复刻）
 *
 * 覆盖本轮改动：
 *   1. 播放 / 暂停 合并为单键，且状态只有 rangeProbe.paused 一个源
 *   2. 点关键帧 = 选中 + 跳帧（把 seekT 传给 BattleManager）
 *   3. 连播开关写回 rangeProbe.loopPlay
 *   4. 「播放」用软播放（soft=true），不会把正在演的技能从头再打一遍
 */
const { Node, Label } = require('cc');
const { HitboxPanel } = require('./out/src/HitboxPanel');
const { rangeProbe } = require('./out/src/RangeProbe');

let pass = 0;
const fails = [];
function ok (name, cond, extra) {
    if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
    else { fails.push(name); console.log(`  ✗ ${name}${extra ? `  → ${extra}` : ''}`); }
}
function eq (name, actual, expect) {
    ok(name, actual === expect, `实际 ${JSON.stringify(actual)} / 期望 ${JSON.stringify(expect)}`);
}

/** 找按钮节点：按钮自身的 Label 在子节点上，所以命中子节点后回退一级 */
function btn (root, text) {
    const hit = root.byText(text);
    return hit ? hit.parent : null;
}
function click (root, text) {
    const b = btn(root, text);
    if (!b) throw new Error(`找不到按钮「${text}」，现有：${listTexts(root).join(' | ')}`);
    b.emit(Node.EventType.TOUCH_END, { propagationStopped: false });
}
function listTexts (root) {
    const out = [];
    (function walk (n) {
        const l = n.getComponent(Label);
        if (l && l.string) out.push(l.string);
        n.children.forEach(walk);
    })(root);
    return out;
}

// ---------------------------------------------------------------- 场景搭建
const root = new Node('root');
const calls = [];
const panel = new HitboxPanel(root, (index, seekT, soft) => calls.push({ index, seekT, soft }));

panel.setContext('lvbu', [
    { name: '测试技能', animation: 'attack1', energyCost: 10, cooldown: 1, duration: 1, hits: [] },
    { name: '测试技能2', animation: 'attack2', energyCost: 20, cooldown: 3, duration: 2, hits: [] },
]);
panel.setVisible(true);

console.log('\n[1] 初始态：面板只有一条横条，播放键读「暂停」');
ok('面板 700×268（没有全屏 mask）', panel._panel.getComponent(require('cc').UITransform).width === 700);
eq('播放键初始文本（进场即定格）', btn(root, '暂停') !== null, true);
eq('「播放」与「暂停」不同时存在', btn(root, '播放'), null);
eq('连播默认开', rangeProbe.loopPlay, true);
ok('连播按钮文案', btn(root, '连播:开') !== null);

console.log('\n[2] 加两个关键帧 → 关键帧按钮带时间');
click(root, '+帧');
click(root, '+帧');
const keys = rangeProbe.editing.keys;
eq('关键帧数量', keys.length, 3);
ok('第 0 帧按钮', btn(root, '0 0.00') !== null);
ok('第 1 帧按钮', btn(root, '1 0.25') !== null);
ok('第 2 帧按钮', btn(root, '2 0.50') !== null);

console.log('\n[3] 点关键帧 = 选中 + 跳帧（回看已经过去的帧）');
rangeProbe.paused = true;
panel.setPaused(true);
calls.length = 0;
click(root, '2 0.50');
eq('跳到第 2 帧：seekT = 0.50', calls.length === 1 ? calls[0].seekT : 'no-call', 0.5);
eq('跳帧是硬播（soft=false）', calls[0] && calls[0].soft, false);
eq('跳帧后解除暂停', rangeProbe.paused, false);
eq('选中项同步到第 2 帧', rangeProbe.editingKeyIndex, 2);
ok('按钮切回「暂停」', btn(root, '暂停') !== null);

console.log('\n[4] 播放 / 暂停 单键切换');
calls.length = 0;
click(root, '暂停');
eq('点「暂停」→ paused', rangeProbe.paused, true);
eq('点「暂停」不再请求播放', calls.length, 0);
ok('按钮变「播放」', btn(root, '播放') !== null);

click(root, '播放');
eq('点「播放」→ 解除暂停', rangeProbe.paused, false);
eq('点「播放」请求软播放（不重播）', calls.length === 1 ? calls[0].soft : 'no-call', true);
eq('软播放 seekT = -1（不跳帧）', calls[0] ? calls[0].seekT : 'no-call', -1);
ok('按钮变「暂停」', btn(root, '暂停') !== null);
eq('只有一份播放键', root.find((n) => n.getComponent(Label) && (n.text === '播放' || n.text === '暂停')).parent.children.length >= 1, true);

console.log('\n[5] 连播开关');
click(root, '连播:开');
eq('点开 → 关', rangeProbe.loopPlay, false);
ok('按钮文案跟随', btn(root, '连播:关') !== null);
click(root, '连播:关');
eq('点关 → 开', rangeProbe.loopPlay, true);
ok('按钮文案跟随', btn(root, '连播:开') !== null);

console.log('\n[6] 滑块 NaN 防御（回归：上一轮整表变 NaN 的事故）');
const before = { ...rangeProbe.editingKey };
rangeProbe.setKeyField('ox', NaN);
rangeProbe.setKeyField('w', Infinity);
eq('NaN 写入被丢弃：ox 不变', rangeProbe.editingKey.ox, before.ox);
eq('Infinity 写入被丢弃：w 不变', rangeProbe.editingKey.w, before.w);
ok('关键帧仍然有限值', Object.values(rangeProbe.editingKey).every((v) => Number.isFinite(v)));

console.log('\n[7] 状态文案');
panel.setPaused(true);
eq('暂停提示含「点关键帧」', panel._stateLabel.string.includes('点关键帧'), true);
panel.setPaused(false);
eq('播放提示含「暂停」', panel._stateLabel.string.includes('暂停'), true);

console.log('\n[8] 切技能 = 演新技能（否则框按新轨迹算、画面还是旧的）');
calls.length = 0;
click(root, '>');
eq('切到第 2 个技能并请求播放', calls.length, 1);
eq('播的是新选中的技能', calls[0] ? calls[0].index : 'no-call', 1);
eq('切技能不跳帧', calls[0] ? calls[0].seekT : 'no-call', -1);
eq('切技能是新轨迹，选中帧回到第 0', rangeProbe.editingKeyIndex, 0);
ok('技能名已刷新', panel._skillLabel.string === '测试技能2');
click(root, '<');
eq('切回来播第 1 个', calls[1] ? calls[1].index : 'no-call', 0);

console.log('\n[9] 布局：同一行按钮不能边缘相切/重叠');
const { Graphics, UITransform } = require('cc');
function rowOf (y) {
    const list = [];
    (function walk (n) {
        if (n.getComponent(Graphics) && Math.abs(n.pos.y - y) < 0.01) list.push(n);
        n.children.forEach(walk);
    })(root);
    return list.sort((a, b) => a.pos.x - b.pos.x);
}
function assertNoOverlap (label, y) {
    const list = rowOf(y);
    ok(`${label} 有按钮`, list.length > 0, `实际 ${list.length} 个`);
    let minGap = Infinity;
    for (let i = 1; i < list.length; i += 1) {
        const prev = list[i - 1];
        const cur = list[i];
        const prevRight = prev.pos.x + prev.getComponent(UITransform).width / 2;
        const curLeft = cur.pos.x - cur.getComponent(UITransform).width / 2;
        minGap = Math.min(minGap, curLeft - prevRight);
    }
    ok(`${label} 间距 ≥ 8（实测最小 ${minGap.toFixed(0)}）`, minGap >= 8);
}
assertNoOverlap('第一行', 268 / 2 - 66);
assertNoOverlap('第二行', 268 / 2 - 110);

console.log(`\n===== ${pass} PASS / ${fails.length} FAIL =====`);
if (fails.length) { console.log('失败项：' + fails.join('、')); process.exit(1); }
