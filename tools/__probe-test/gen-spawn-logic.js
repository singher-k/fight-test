/**
 * 从 BattleManager.ts 抽出「敌人刷新位置」两个方法原文，拼成可独立运行的类。
 *
 * 与 gen-cam-speed-logic.js 同一套路：不手写逻辑复刻，避免测试与实现悄悄分叉。
 * 找不到方法 / 常量时直接 throw，绝不静默生成空文件。
 */
const fs = require('fs');
const path = require('path');

const FIGHT = path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight');
const OUT = path.join(__dirname, 'src', 'SpawnLogic.ts');

const bmText = fs.readFileSync(path.join(FIGHT, 'BattleManager.ts'), 'utf8');
const cfgText = fs.readFileSync(path.join(FIGHT, 'BattleConfig.ts'), 'utf8');

function extract (text, marker) {
    const candidates = [marker, marker.replace(/ \(/, '('), marker.replace(/\(/, ' (')];
    let i = -1;
    for (const c of candidates) {
        i = text.indexOf(c);
        if (i >= 0) break;
    }
    if (i < 0) throw new Error(`找不到：${marker}`);
    let j = text.indexOf('{', i);
    if (j < 0) throw new Error(`${marker} 没有方法体`);
    let depth = 0;
    for (let k = j; k < text.length; k += 1) {
        const c = text[k];
        if (c === '{') depth += 1;
        else if (c === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(i, k + 1);
        }
    }
    throw new Error(`${marker} 花括号不配平`);
}

/** 从 BattleConfig.ts 里读出真实常量值，避免测试用另一套数字 */
function cfgValue (key) {
    const m = new RegExp(`\\b${key}\\s*:\\s*([-\\d.]+)`).exec(cfgText);
    if (!m) throw new Error(`BattleConfig 里找不到常量 ${key}`);
    return Number(m[1]);
}

const methods = [
    extract(bmText, 'private _clampWorldX ('),
    extract(bmText, 'private _resolveSpawn ('),
];

/** 返回类型是具名 interface：连定义一起搬，签名里就不会出现裸的对象字面量花括号 */
const iface = extract(bmText, 'export interface SpawnResult');

const out = `// 自动生成，请勿手改（见 gen-spawn-logic.js）
const BATTLE = {
    spawnScreens: ${cfgValue('spawnScreens')},
    spawnEdgeMargin: ${cfgValue('spawnEdgeMargin')},
    spawnDistance: ${cfgValue('spawnDistance')},
};

function clamp (v: number, lo: number, hi: number): number {
    return v < lo ? lo : (v > hi ? hi : v);
}

${iface}

/** 只搬刷新位置的两个方法，其余字段用最小假体 */
export class SpawnLogic {
    public _vp: any = { halfW: 360 };
    public _worldHalf = 864;
    public _gscale = 0.5;
    public _roamDir: 1 | -1 = 1;

${methods.join('\n\n')}
}

export { BATTLE };
`;

fs.writeFileSync(OUT, out, 'utf8');
console.log(`[gen] 刷新位置 ${methods.length} 个方法 → ${path.relative(process.cwd(), OUT)}`);
console.log(`      spawnScreens=${cfgValue('spawnScreens')} spawnEdgeMargin=${cfgValue('spawnEdgeMargin')}`);
