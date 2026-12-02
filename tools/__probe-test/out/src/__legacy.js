"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SpeedLogic = exports.CamLogic = void 0;
// 自动生成，请勿手改（见 gen-cam-speed-logic.js）
const BATTLE = {
    animNativeSpeed: false,
    camLookAhead: 0.5,
    camLookNear: 0.45,
    camLookFar: 1,
    camEdgeMargin: 150,
    camHeroMargin: 120,
};
function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}
/** 刻度对齐周期：与 BattleManager.ts 的 TICK_PERIOD 必须同值 */
const TICK_PERIOD = 480;
/** 镜头：只搬真正的跟随逻辑，_left/_right 用最小假体 */
class CamLogic {
    constructor() {
        this._left = null;
        this._right = null;
        this._vp = { halfW: 375 };
        /** 世界半宽：worldWidthScreens(2.4) × halfW(375) */
        this._worldHalf = 900;
        this._camX = 0;
        this._camTargetX = 0;
        this._camLook = 0;
        this._camLookDir = 1;
        /** 技能调试沙盒：镜头锁两人中点，不前瞻 */
        this._probeSandbox = false;
        this._stage = { isValid: true, setPosition: (x) => { this.trace.push(x); } };
        this._shake = 0;
        this._gscale = 0.5;
        /** 记录每次镜头落点，方便断言「主角在屏幕哪个位置」 */
        this.trace = [];
        /** 地面 / 刻度节点：位置必须跟着镜头（否则画面会「走出地面」） */
        this._groundY = -170;
        this.groundTrace = [];
        this._groundNode = { isValid: true, setPosition: (x) => { this.groundTrace.push(x); } };
        this.tickTrace = [];
        this._tickNode = { isValid: true, setPosition: (x) => { this.tickTrace.push(x); } };
    }
    _clampCam(x) {
        const maxCam = Math.max(0, this._worldHalf - this._vp.halfW);
        return clamp(x, -maxCam, maxCam);
    }
    _updateCamera(dt) {
        const L = this._left;
        const R = this._right;
        // 技能调试（木桩沙盒）：两人站位固定且贴身，镜头锁在两人中点、不叠加前瞻 ——
        // 标定时需要画面纹丝不动，否则每拖一次滑块构图都在漂
        if (this._probeSandbox && L && R) {
            const mid = (L.x + R.x) * 0.5;
            this._camLook = 0;
            this._camTargetX = this._clampCam(mid);
            this._camX += (this._camTargetX - this._camX) * Math.min(1, dt * 12);
            this._camX = this._clampCam(this._camX);
            this._applyCameraTransform();
            return;
        }
        const focus = L && L.alive ? L.x : this._camX;
        const halfW = this._vp.halfW;
        const look = halfW * BATTLE.camLookAhead;
        // 方向：正在走位时用「移动意图」，站桩出手时用「敌人所在侧」。
        // 两者都不用 facing —— 攻击时朝向被锁向敌人、人却在后撤，拿朝向当方向会把镜头推向背后
        const foe = R && R.alive ? R : null;
        const gap = foe ? foe.x - focus : 0;
        if (L && L.moveDir !== 0)
            this._camLookDir = L.moveDir;
        else if (Math.abs(gap) > 1)
            this._camLookDir = gap > 0 ? 1 : -1;
        // ★ 前瞻量恒定，不做「贴身回中」的衰减（旧版按间距在 0.45~1 屏之间衰减）。
        //   近战贴身后两人间距几乎必然 < 0.45 屏，衰减会把镜头拉回中心：主角居中后
        //   前方只剩半屏，对手被挤到屏幕边上甚至出屏，战斗画面显示不全。
        //   现在无论远近主角都停在半区中间，前方永远留出半屏。
        const want = this._camLookDir * look;
        const kLook = Math.min(1, dt * 4);
        this._camLook += (want - this._camLook) * kLook;
        let target = focus + this._camLook;
        // 兜底：敌人必须整个人在屏内，否则继续把镜头往敌方推
        if (foe) {
            const edge = Math.max(60, halfW - BATTLE.camEdgeMargin);
            if (Math.abs(foe.x - focus) > edge * 2) {
                // 两人跨度已经超过可视宽，怎么摆都放不下：取中点对称裁切，
                // 别为了把敌人塞进屏而把主角推成贴边
                target = (focus + foe.x) * 0.5;
            }
            else {
                const off = foe.x - target;
                if (off > edge)
                    target += off - edge;
                else if (off < -edge)
                    target += off + edge;
            }
        }
        // 主角优先：任何情况下都不贴着屏幕边（玩家操作的是主角）
        const heroSafe = Math.max(40, halfW - BATTLE.camHeroMargin);
        target = clamp(target, focus - heroSafe, focus + heroSafe);
        this._camTargetX = this._clampCam(target);
        const k = Math.min(1, dt * 7);
        this._camX += (this._camTargetX - this._camX) * k;
        this._camX = this._clampCam(this._camX);
        this._applyCameraTransform();
    }
    _applyCameraTransform() {
        // 兜底：场景未建好时（配置加载中 / 已销毁）直接跳过
        if (!this._stage || !this._stage.isValid)
            return;
        let sx = 0;
        let sy = 0;
        if (this._shake > 0.3) {
            sx = (Math.random() - 0.5) * this._shake;
            sy = (Math.random() - 0.5) * this._shake;
        }
        this._stage.setPosition(-this._camX + sx, sy, 0);
        // 地面 / 刻度反向补偿镜头位移 → 永远钉在屏幕中心，走多远都看不到地面尽头。
        // 震屏偏移不加补偿，和角色一起晃，保持原来的整体震动观感。
        if (this._groundNode && this._groundNode.isValid) {
            this._groundNode.setPosition(this._camX, this._groundY, 0);
        }
        if (this._tickNode && this._tickNode.isValid) {
            // 对齐到世界网格的整数倍：刻度在世界里是静止的，滚动感才对
            this._tickNode.setPosition(Math.floor(this._camX / TICK_PERIOD) * TICK_PERIOD, this._groundY, 0);
        }
    }
}
exports.CamLogic = CamLogic;
/** 原速校正：用假 spine 提供 findAnimation(name).duration */
class SpeedLogic {
    constructor() {
        this.spine = { findAnimation: (n) => { var _a; return ({ duration: (_a = this.rawOf[n]) !== null && _a !== void 0 ? _a : 0 }); } };
        this.rawOf = {};
        this._pendingName = '';
        this._pendingTarget = 0;
        this._endAt = -1;
        this._hitAts = [];
        this._hitRatios = [];
    }
    _rawDuration(name) {
        try {
            const anim = this.spine.findAnimation(name);
            if (anim && anim.duration > 0)
                return anim.duration;
        }
        catch (e) { /* 忽略：骨架尚未实例化 */ }
        return 1;
    }
    _computeTimeScale() {
        if (this._pendingTarget <= 0)
            return 1;
        const raw = this._rawDuration(this._pendingName);
        if (raw <= 0.01)
            return 1;
        return Math.max(0.15, Math.min(6, raw / this._pendingTarget));
    }
    _syncNativeDuration() {
        if (!BATTLE.animNativeSpeed)
            return;
        if (this._endAt < 0)
            return; // 循环动作（idle / walk）不参与
        const raw = this._rawDuration(this._pendingName);
        if (!(raw > 0.01) || raw <= this._endAt + 0.001)
            return;
        this._endAt = raw;
        // 同步到 _pendingTarget，_computeTimeScale 才会算出 1
        this._pendingTarget = raw;
        this._hitAts = this._hitRatios.map((r) => raw * r);
    }
}
exports.SpeedLogic = SpeedLogic;
