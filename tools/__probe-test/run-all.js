/**
 * 技能调试工具链测试 · 一键跑
 *
 * 步骤：
 *   1. 同步被测源文件到 src/（★ 每次都覆盖：避免"改了源文件、测的还是旧副本"的假绿）
 *   2. 从 BattleManager.ts 抽取真方法（连播 / 跳帧 / 出手守卫）
 *   3. tsc 编译（cc 由 cc-shim.ts 提供，签名按引擎原值）
 *   4. 跑面板行为测试 + 调试模式行为测试
 *
 * 用法：node tools/__probe-test/run-all.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = __dirname;
const SRC_DIR = path.join(HERE, '..', '..', 'assets', 'scripts', 'fight');
const TSC = 'C:/ProgramData/cocos/editors/Creator/3.8.8/resources/app.asar.unpacked/node_modules/typescript/bin/tsc';

/** 面板与数据层是两个独立类，直接编译真实源文件（不改一行） */
const COPY = ['RangeProbe.ts', 'HitboxPanel.ts'];

function step (name) { console.log(`\n──────── ${name}`); }

step('1/5 同步被测源文件');
for (const f of COPY) {
    const from = path.join(SRC_DIR, f);
    const to = path.join(HERE, 'src', f);
    const a = fs.readFileSync(from);
    const b = fs.existsSync(to) ? fs.readFileSync(to) : Buffer.alloc(0);
    if (!a.equals(b)) {
        fs.writeFileSync(to, a);
        console.log(`  更新 ${f}`);
    } else {
        console.log(`  未变化 ${f}`);
    }
}

step('2/5 抽取真方法（调试逻辑 + 镜头/倍速 + 刷新位置 + 扫射判定）');
execFileSync(process.execPath, [path.join(HERE, 'gen-probe-logic.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(HERE, 'gen-cam-speed-logic.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(HERE, 'gen-spawn-logic.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(HERE, 'gen-sweep-logic.js')], { stdio: 'inherit' });

step('3/5 编译');
execFileSync(process.execPath, [TSC, '-p', path.join(HERE, 'tsconfig.json')], { stdio: 'inherit' });
console.log('  编译通过');

step('4/5 运行测试');
let failed = 0;
for (const t of ['test-panel.js', 'test-logic.js', 'test-cam-speed.js', 'test-spawn.js', 'test-world.js', 'test-sweep.js']) {
    try {
        const out = execFileSync(process.execPath, [path.join(HERE, t)], { encoding: 'utf8' });
        const tail = out.trim().split('\n').filter((l) => l.includes('PASS /'));
        console.log(`  ${t.padEnd(16)} ${tail.join(' ') || '（未输出汇总）'}`);
    } catch (e) {
        failed += 1;
        console.log(`  ${t.padEnd(16)} 失败`);
        console.log((e.stdout || '').split('\n').filter((l) => l.includes('✗') || l.includes('PASS /')).join('\n'));
    }
}
console.log(failed === 0 ? '' : `\n${failed} 个测试文件失败`);

step('5/5 配表工具自测（python）');
for (const t of ['test-spine-events.py', 'test-hit-import.py', 'test-enum.py']) {
    try {
        const out = execFileSync('python', [path.join(HERE, t)], { encoding: 'utf8' });
        const tail = out.trim().split('\n')
            .filter((l) => l.includes('PASS /') || l.includes('全部通过') || l.includes('条失败'));
        console.log(`  ${t.padEnd(24)} ${tail.join(' ') || '（未输出汇总）'}`);
    } catch (e) {
        failed += 1;
        console.log(`  ${t.padEnd(24)} 失败`);
        console.log((e.stdout || '').split('\n').filter((l) => l.includes('✗') || l.includes('条失败')).join('\n'));
    }
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 个测试文件失败`);
process.exit(failed === 0 ? 0 : 1);
