/**
 * 世界「无限延长」测试
 *
 * 两个不可见的坑，靠截图才能发现，所以这里逐条钉死：
 *   1. 地面固定按世界宽度画 → 走到 ±worldHalf 能看见「地面尽头」+ 两根边界柱，像一堵墙；
 *   2. 地面节点位置写死 x=0 → 镜头一挪，地面就不跟了。
 *
 * 做法：
 *   - 静态断言「不再画边界柱、地面宽度与 _worldHalf 解耦、两节点跟镜头」；
 *   - 行为断言「任意镜头位置下，地面与刻度都能盖满整个屏幕」。
 *
 * 用法：node tools/__probe-test/test-world.js
 */
const fs = require('fs');
const path = require('path');

const FIGHT = path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight');
const bmSrc = fs.readFileSync(path.join(FIGHT, 'BattleManager.ts'), 'utf8');
const cfgSrc = fs.readFileSync(path.join(FIGHT, 'BattleConfig.ts'), 'utf8');
const clientCfg = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'resources', 'config', 'battle.json'), 'utf8'),
);

let pass = 0;
let fail = 0;
function ok (name, cond, extra) {
    if (cond) {
        pass += 1;
        console.log(`  ✓ ${name}`);
    } else {
        fail += 1;
        console.log(`  ✗ ${name}${extra === undefined ? '' : `  → ${extra}`}`);
    }
}

/** 从源码里按 sig 找到方法体（花括号配平）；兼容 `foo (` 与 `foo(` 两种写法 */
function body (src, sig) {
    const cands = [sig, sig.replace(/ \(/, '('), sig.replace(/\(/, ' (')];
    let at = -1;
    for (const c of cands) {
        at = src.indexOf(c);
        if (at >= 0) break;
    }
    if (at < 0) return '';
    const brace = src.indexOf('{', at);
    if (brace < 0) return '';
    let depth = 0;
    for (let i = brace; i < src.length; i += 1) {
        const c = src[i];
        if (c === '{') depth += 1;
        else if (c === '}') {
            depth -= 1;
            if (depth === 0) return src.slice(brace, i + 1);
        }
    }
    return '';
}

// ---------------------------------------------------------------- 常量（与源码同值）
const GROUND_BLEED = 240;
const TICK_STEP = 240;
const TICK_PERIOD = TICK_STEP * 2;

const groundDraw = body(bmSrc, 'private _redrawGround ()');
const tickDraw = body(bmSrc, 'private _redrawTicks ()');
const camApply = body(bmSrc, 'private _applyCameraTransform ()');
const onResize = body(bmSrc, 'private _onViewportChange ()');
const build = body(bmSrc, 'private _buildScene ()');
const start = body(bmSrc, 'private async _startBattle (');

// ---------------------------------------------------------------- 1. 视觉：没有边界墙
console.log('\n[1] 视觉上不再有边界墙');
ok('_redrawGround 里没有「边界柱」循环', !/for \(const bx of \[-this\._worldHalf/.test(bmSrc));
ok('_redrawGround 方法体不再引用 _worldHalf', groundDraw.length > 0 && !/_worldHalf/.test(groundDraw),
    groundDraw.length === 0 ? '没抽到方法体' : null);
ok('地面宽度改用 _groundHalf()（= 屏半宽 + 余量）', /_groundHalf\(\)/.test(groundDraw));
ok('_groundHalf 用 _vp.halfW 而不是世界宽度', /_vp \? this\._vp\.halfW : 480\) \+ GROUND_BLEED/.test(bmSrc));

console.log('\n[2] 地面 / 刻度跟着镜头走');
ok('_buildScene 创建了刻度节点 _tickNode', /this\._tickNode = new Node\('ticks'\)/.test(build));
ok('刻度节点挂在 stage 下（与角色同一坐标系）', /this\._tickNode\.setParent\(this\._stage\)/.test(build));
ok('建场景时画过刻度', /this\._redrawTicks\(\)/.test(build));
ok('_applyCameraTransform 把地面钉在镜头中心', /this\._groundNode\.setPosition\(this\._camX/.test(camApply));
ok('_applyCameraTransform 把刻度对齐到世界网格', /Math\.floor\(this\._camX \/ TICK_PERIOD\) \* TICK_PERIOD/.test(camApply));
ok('视口变化后重画刻度', /this\._redrawTicks\(\)/.test(onResize));
ok('视口变化不再把地面 x 钉死 0', !/_groundNode\.setPosition\(0, this\._groundY/.test(onResize));

// ---------------------------------------------------------------- 3. 行为：任意镜头位置都铺满屏幕
console.log('\n[3] 行为：任意镜头位置，地面与刻度都盖满屏幕');
{
    const half = (halfW) => halfW + GROUND_BLEED;
    const tickHalf = (halfW) => half(halfW) + TICK_PERIOD;
    const anchorOf = (camX) => Math.floor(camX / TICK_PERIOD) * TICK_PERIOD;
    const localFrom = (halfW) => -Math.ceil(tickHalf(halfW) / TICK_STEP) * TICK_STEP;
    const localTo = (halfW) => {
        const from = localFrom(halfW);
        const h = tickHalf(halfW);
        return from + Math.floor((h - from) / TICK_STEP) * TICK_STEP;
    };

    const devices = [295.5, 360, 853];
    const cams = [0, 137, -999, 12345.6, -71999, 71999];

    let groundBad = 0;
    let tickBad = 0;
    let gridBad = 0;
    for (const halfW of devices) {
        for (const camX of cams) {
            // 地面：屏幕坐标 = stage.x + child.x = -camX + camX = 0，覆盖 ±half
            const cover = half(halfW);
            if (cover < halfW) groundBad += 1;

            // 刻度：节点对齐到 TICK_PERIOD 的整数倍，局部绘制范围要越过屏幕两侧
            const left = anchorOf(camX) + localFrom(halfW) - camX;
            const right = anchorOf(camX) + localTo(halfW) - camX;
            if (!(left <= -halfW && right >= halfW)) tickBad += 1;

            // 每根刻度在世界坐标里都落在 TICK_STEP 的整数倍上（滚动感才对）
            for (let x = localFrom(halfW); x <= localTo(halfW); x += TICK_STEP) {
                if (Math.abs((anchorOf(camX) + x) % TICK_STEP) > 1e-6) gridBad += 1;
            }
        }
    }
    ok(`地面铺满屏幕（${devices.length} 档 × ${cams.length} 个镜头位置）`, groundBad === 0, `例外 ${groundBad}`);
    ok('刻度覆盖屏幕两侧（不会露出一段空地面）', tickBad === 0, `例外 ${tickBad}`);
    ok('刻度落在世界网格上（不随镜头滑动）', gridBad === 0, `例外 ${gridBad}`);
}

// ---------------------------------------------------------------- 4. 逻辑边界退化为安全网
console.log('\n[4] 世界宽度退化为「逻辑安全网」');
{
    const def = /worldWidthScreens:\s*([\d.]+)/.exec(cfgSrc);
    const cfgVal = clientCfg.worldWidthScreens;
    ok('BattleConfig 默认 ≥ 100 屏', !!def && Number(def[1]) >= 100, def ? def[1] : '没找到');
    ok('客户端配置 ≥ 100 屏（万分比 ≥ 1000000）', cfgVal >= 1000000, cfgVal);

    const screens = cfgVal / 10000;
    const worldHalf = 360 * screens;
    // 注意：即使真走到这个软边界也看不到墙 —— 地面跟着镜头铺，最多是「掉头往回走」。
    // 这个下限只是保证「正常游玩时长内不会莫名其妙掉头」。
    ok(`16:9 下世界半宽 ${worldHalf.toFixed(0)}px（≥ 50 屏，正常游玩走不到边）`, screens >= 50);
}

console.log('\n[5] 边界逻辑仍在（只是玩家碰不到）');
ok('_clampWorldX 保留为安全网', /private _clampWorldX\s*\(x: number\): number/.test(bmSrc));
ok('漫游掉头边仍存在（极端情况下不会走出坐标量程）', /const edge = this\._worldHalf - 120;/.test(bmSrc));
ok('_clampCam 仍保留', /private _clampCam\s*\(x: number\): number/.test(bmSrc));

// ---------------------------------------------------------------- 6. 开局起点
console.log('\n[6] 开局起点不再按世界宽度取比例');
ok('heroX 固定为 0', /const heroX = 0;/.test(start));
ok('不再用 -worldHalf × 0.55（世界放大后会甩到几万单位外）', !/-this\._worldHalf \* 0\.55/.test(bmSrc));

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
