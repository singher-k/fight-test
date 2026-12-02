/**
 * 从真源码里抽出「镜头前瞻」与「原速校正」两组方法原文，拼成可独立运行的类。
 *
 * 与 gen-probe-logic.js 同一套路：不手写逻辑复刻，避免测试和实现悄悄分叉。
 * 找不到方法 / 常量时直接 throw，绝不静默生成空文件。
 */
const fs = require('fs');
const path = require('path');

const FIGHT = path.join(__dirname, '..', '..', 'assets', 'scripts', 'fight');
const OUT = path.join(__dirname, 'src', 'CamSpeedLogic.ts');

const bmText = fs.readFileSync(path.join(FIGHT, 'BattleManager.ts'), 'utf8');
const ftText = fs.readFileSync(path.join(FIGHT, 'Fighter.ts'), 'utf8');
const cfgText = fs.readFileSync(path.join(FIGHT, 'BattleConfig.ts'), 'utf8');

function extract (text, marker) {
    // 记号里的空格/签名写法会随格式化变（`foo (` 与 `foo(`），两种都试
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

const camMethods = [
    extract(bmText, 'private _clampCam ('),
    extract(bmText, 'private _updateCamera ('),
    extract(bmText, 'private _applyCameraTransform ()'),
];

const speedMethods = [
    extract(ftText, 'private _rawDuration ('),
    extract(ftText, 'private _computeTimeScale ('),
    extract(ftText, 'private _syncNativeDuration ()'),
];

const header = `// 自动生成，请勿手改（见 gen-cam-speed-logic.js）
const BATTLE = {
    animNativeSpeed: ${/animNativeSpeed\s*:\s*(true|false)/.exec(cfgText)?.[1] ?? 'true'},
    camLookAhead: ${cfgValue('camLookAhead')},
    camLookNear: ${cfgValue('camLookNear')},
    camLookFar: ${cfgValue('camLookFar')},
    camEdgeMargin: ${cfgValue('camEdgeMargin')},
    camHeroMargin: ${cfgValue('camHeroMargin')},
};

function clamp (v: number, lo: number, hi: number): number {
    return v < lo ? lo : (v > hi ? hi : v);
}

/** 刻度对齐周期：与 BattleManager.ts 的 TICK_PERIOD 必须同值 */
const TICK_PERIOD = 480;

/** 镜头：只搬真正的跟随逻辑，_left/_right 用最小假体 */
export class CamLogic {
    public _left: any = null;
    public _right: any = null;
    public _vp: any = { halfW: 375 };
    /** 世界半宽：worldWidthScreens(2.4) × halfW(375) */
    public _worldHalf = 900;
    public _camX = 0;
    public _camTargetX = 0;
    public _camLook = 0;
    public _camLookDir = 1;
    /** 技能调试沙盒：镜头锁两人中点，不前瞻 */
    public _probeSandbox = false;
    public _stage: any = { isValid: true, setPosition: (x: number) => { this.trace.push(x); } };
    public _shake = 0;
    public _gscale = 0.5;
    /** 记录每次镜头落点，方便断言「主角在屏幕哪个位置」 */
    public trace: number[] = [];
    /** 地面 / 刻度节点：位置必须跟着镜头（否则画面会「走出地面」） */
    public _groundY = -170;
    public groundTrace: number[] = [];
    public _groundNode: any = { isValid: true, setPosition: (x: number) => { this.groundTrace.push(x); } };
    public tickTrace: number[] = [];
    public _tickNode: any = { isValid: true, setPosition: (x: number) => { this.tickTrace.push(x); } };

`;

const camTail = `}

/** 原速校正：用假 spine 提供 findAnimation(name).duration */
export class SpeedLogic {
    public spine: any = { findAnimation: (n: string) => ({ duration: this.rawOf[n] ?? 0 }) };
    public rawOf: Record<string, number> = {};
    public _pendingName = '';
    public _pendingTarget = 0;
    public _endAt = -1;
    public _hitAts: number[] = [];
    public _hitRatios: number[] = [];

`;

const out = header
    + camMethods.join('\n\n')
    + '\n' + camTail
    + speedMethods.join('\n\n')
    + '\n}\n';

fs.writeFileSync(OUT, out, 'utf8');
console.log(`[gen] 镜头 ${camMethods.length} 个方法 + 倍速 ${speedMethods.length} 个方法 → ${path.relative(process.cwd(), OUT)}`);
console.log(`      camLookAhead=${cfgValue('camLookAhead')} camEdgeMargin=${cfgValue('camEdgeMargin')} animNativeSpeed=${/animNativeSpeed\s*:\s*(true|false)/.exec(cfgText)?.[1]}`);
