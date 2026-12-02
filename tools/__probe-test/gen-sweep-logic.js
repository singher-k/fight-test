/**
 * 从 BattleManager.ts / Fighter.ts 抽出扫射判定相关方法原文，拼成可独立运行的类。
 *
 * 与 gen-spawn-logic.js 同一套路：不手写逻辑复刻，避免测试与实现悄悄分叉。
 * 找不到方法 / 常量时直接 throw，绝不静默生成空文件。
 */
const fs = require('fs');
const path = require('path');

const FIGHT = path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight');
const OUT = path.join(__dirname, 'src', 'SweepLogic.ts');

const bmText = fs.readFileSync(path.join(FIGHT, 'BattleManager.ts'), 'utf8');
const ftText = fs.readFileSync(path.join(FIGHT, 'Fighter.ts'), 'utf8');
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
    // 返回类型本身就是对象字面量时（`): { begin: number; end: number }`），
    // 签名里第一个 { 是类型而不是函数体，先配平跳过它
    if (/:\s*$/.test(text.slice(i, j))) {
        let d = 0;
        for (let k = j; k < text.length; k += 1) {
            if (text[k] === '{') d += 1;
            else if (text[k] === '}') {
                d -= 1;
                if (d === 0) {
                    j = text.indexOf('{', k);
                    if (j < 0) throw new Error(`${marker} 找不到函数体`);
                    break;
                }
            }
        }
    }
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

/** 从 BattleConfig.ts 里读真实常量值，避免测试用另一套数字 */
function constValue (key) {
    const m = new RegExp(`export const ${key}\\s*=\\s*([-\\d.]+)`).exec(cfgText);
    if (!m) throw new Error(`BattleConfig 里找不到常量 ${key}`);
    return Number(m[1]);
}

const sweepMethods = [
    extract(bmText, 'private _registerSweeps ('),
    extract(bmText, 'private _dropSweepsOf ('),
    extract(bmText, 'private _tickSweeps ('),
    extract(bmText, 'private _sweepStrike ('),
    extract(bmText, 'private _aliveUnits ('),
];

const windowMethod = extract(ftText, 'public hitWindowOf (');

// Fighter._warnEventMiss 是 static：文本里写成 Fighter.xxx，生成到 FlushLogic 里要换名
const flushMethod = extract(ftText, 'private _flushMissingHits (')
    .replace(/\bFighter\./g, 'FlushLogic.');

const out = `// 自动生成，请勿手改（见 gen-sweep-logic.js）
const HIT_DEFAULT_WIDTH = ${constValue('HIT_DEFAULT_WIDTH')};

/** FighterState 只用到 Skill（其余状态在测试里用字符串直接给） */
const FighterState = { Idle: 'idle', Move: 'move', Attack: 'attack', Skill: 'skill', Hurt: 'hurt', Dead: 'dead' };

type Fighter = any;
type SkillDef = any;
type HitPoint = any;
type SweepState = any;
type HitKind = string;

function clamp (v: number, lo: number, hi: number): number {
    return v < lo ? lo : (v > hi ? hi : v);
}

/** 扫射判定：登记 / 推进 / 求交 / 清理 */
export class SweepLogic {
    public _left: any = null;
    public _right: any = null;
    public _gscale = 0.5;
    public _sweeps: SweepState[] = [];
    public logs: string[] = [];
    /** 每次真正结算的记录：谁、第几段、结算时的动作时刻 */
    public hits: Array<{ target: any; hitIndex: number; t: number }> = [];
    public _ui: any = { log: (s: string) => { this.logs.push(s); } };

    /** 结算用桩：只记录，不做数值 */
    public _resolveSkillHit (caster: any, target: any, _def: any, hitIndex: number): void {
        this.hits.push({ target, hitIndex, t: caster.actionTime });
    }

${sweepMethods.join('\n\n')}
}

/** 判定区间取值：事件优先、配置兜底 */
export class WindowLogic {
    public _endAt = 0;
    public _hitKinds: HitKind[] = [];
    public _winBeginAt: number[] = [];
    public _winEndAt: number[] = [];
    public _winBeginRatio: number[] = [];
    public _winEndRatio: number[] = [];

${windowMethod}
}

/** 动作结束时的兜底：instant 补发、sweep 不补 */
export class FlushLogic {
    public static _eventWarned = new Set<string>();
    public static warns: string[] = [];

    public static _warnEventMiss (
        charId: string, anim: string, missing: number, total: number, kind: string,
    ): void {
        FlushLogic.warns.push(kind + '|' + charId + '|' + anim + '|' + missing + '/' + total);
    }

    public cfg: any = { id: 'test' };
    public _pendingName = 'attack_1';
    public _hitAts: number[] = [];
    public _hitFired: boolean[] = [];
    public _hitKinds: HitKind[] = [];
    public _onHit: ((index: number) => void) | null = null;
    public fired: number[] = [];

${flushMethod}
}

export { HIT_DEFAULT_WIDTH, FighterState };
`;

fs.writeFileSync(OUT, out, 'utf8');
console.log(`[gen] 扫射 ${sweepMethods.length} 个方法 + 区间 + 兜底 → ${path.relative(process.cwd(), OUT)}`);
console.log(`      HIT_DEFAULT_WIDTH=${constValue('HIT_DEFAULT_WIDTH')}`);
