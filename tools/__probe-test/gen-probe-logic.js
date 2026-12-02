/**
 * 从 BattleManager.ts 里抽取真方法源码，拼成一个可独立运行的小类。
 *
 * 为什么这样做：BattleManager 依赖整个战斗栈（Fighter / BattleUI / SpineLoader…），
 * 全量 mock 成本高且容易把"桩写得太松"当绿。这里只搬需要验证的四个方法**原文**，
 * 一行不改逻辑，再由测试提供最小的 this 与 Fighter 假体。
 *
 * 若方法被重构到别处，本脚本会直接报错退出（而不是静默生成空文件）。
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight', 'BattleManager.ts');
const OUT = path.join(__dirname, 'src', 'ProbeLogic.ts');

const text = fs.readFileSync(SRC, 'utf8');

/** 从 catch 标记行开头做花括号配平，返回完整方法源码 */
function extract (marker) {
    const i = text.indexOf(marker);
    if (i < 0) throw new Error(`找不到方法：${marker}`);
    let j = text.indexOf('{', i);
    if (j < 0) throw new Error(`方法 ${marker} 没有方法体`);
    let depth = 0;
    for (let k = j; k < text.length; k += 1) {
        const c = text[k];
        if (c === '{') depth += 1;
        else if (c === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(i, k + 1);
        }
    }
    throw new Error(`方法 ${marker} 花括号不配平`);
}

const methods = [
    'private _setProbeMode (',
    'private _resetProbeMode (',
    'private _castSkill (',
    'private _executeSkill(',
    'private _finish(',
    'private _beginSettle (',
    'private _tickSettle (',
    'private _tickProbeSeek (',
    'private _tickProbeLoop (',
].map(extract);

// 抽取的方法体里用到的外部符号：只提供表面，不改任何判定
const header = `// 自动生成，请勿手改（见 gen-probe-logic.js）
import { rangeProbe } from './RangeProbe';

type Fighter = any;
const FighterState = {
    Idle: 'idle', Move: 'move', Attack: 'attack',
    Skill: 'skill', Hurt: 'hurt', Dead: 'dead',
} as const;

/** _finish 里的配色只用于 UI 文案，测试不关心具体值 */
const hex = (s: string) => s;
/** 只提供收尾逻辑用到的字段；数值以真配置为准（loopNextDelay 单位是秒） */
const BATTLE = { loopNextDelay: 1.0 };

export class ProbeLogic {
    public _probeSandbox = true;
    public _animPaused = false;
    public _seekTo = -1;
    public _seekTime = 0;
    public _probeSkill = -1;
    public _running = true;
    public _over = false;
    public _paused = false;
    public _leftCd: number[] = [];
    public _left: any = null;
    public _right: any = null;
    // ---- 连续作战（_finish 被测点）----
    public _loopMode = true;
    public _killStreak = 0;
    // ---- 击杀收尾（_beginSettle / _tickSettle 被测点）----
    public _settleKind: '' | 'nextRound' | 'stop' = '';
    public _settleWait = 0;
    public _settleActor: any = null;
    /** 计时器调度记录：测试里手动触发，不真的等 */
    public scheduled: Array<{ delay: number; fn: () => void }> = [];
    public nextRoundCalls = 0;
    public results: Array<{ title: string; sub: string }> = [];
    public scheduleOnce (fn: () => void, delay: number): void {
        this.scheduled.push({ delay, fn });
    }
    public _nextRound (): void { this.nextRoundCalls += 1; }
    /** 预加载是真实 IO，这里只记录被调到（击杀那一帧就该触发） */
    public prefetchCalls = 0;
    public _prefetchNextEnemy (): void { this.prefetchCalls += 1; }
    /** 可视化层桩：只记录可见性写入 */
    public _rangeOverlay: any = { setVisible: (_on: boolean) => { /* 测试里替换 */ } };
    public _ui: any = {
        log: (_s: string) => { /* 测试里替换 */ },
        setMode: (_d: boolean) => { /* 测试里替换 */ },
        setHitboxPanelVisible: (_on: boolean) => { /* 测试里替换 */ },
        setHitboxPaused: (_p: boolean) => { /* 测试里替换 */ },
        showResult: (_t: string, _s: string) => { /* 测试里替换 */ },
        setStreak: (_n: number) => { /* 测试里替换 */ },
    };
    public logs: string[] = [];
    public _pendingSkill = -1;
    public _pendingSkillTime = 0;
    /** 命中结算不在被测范围：只记录被调到，不做数值 */
    public hitCalls: number[] = [];
    public _resolveSkillHit (_caster: any, _target: any, _def: any, hitIndex: number): void {
        this.hitCalls.push(hitIndex);
    }
    /** 扫射登记表：_executeSkill 会先登记 sweep 段，这里只记录 */
    public _sweeps: any[] = [];
    public _registerSweeps (_caster: any, _def: any): void {
        this._sweeps.length = 0;
    }

`;

fs.writeFileSync(OUT, header + methods.join('\n\n') + '\n}\n', 'utf8');
console.log(`[gen] 抽取 ${methods.length} 个方法 → ${path.relative(process.cwd(), OUT)}`);
for (const m of methods) {
    const name = /_(\w+)/.exec(m.split('(')[0])[0];
    console.log(`      ${name}  ${m.split('\n').length} 行`);
}
