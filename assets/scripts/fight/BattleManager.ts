import { _decorator, Color, Component, Graphics, Layers, Node, sp, UITransform, Vec3 } from 'cc';
import { BATTLE, BUFFS, CHARACTERS, CharacterConfig, findCharacter, HIT_DEFAULT_WIDTH } from './BattleConfig';
import { BattleUI } from './BattleUI';
import type { BuffInstance, HitPoint } from './BuffTypes';
import { Fighter, FighterState } from './Fighter';
import { GameConfig } from './GameConfig';
import { bindRangeProbeKeys, rangeProbe } from './RangeProbe';
import type { HitboxTrack } from './RangeProbe';
import { RangeOverlay } from './RangeOverlay';
import { SpineLoader } from './SpineLoader';
import type { SkillDef } from './SkillTypes';
import { clamp, getViewport, offResize, onResize, Viewport } from './Viewport';

const { ccclass } = _decorator;

/** 脚底线在可视高度中的比例（720×1280 时 = 470，即 y = -170，再叠加 BATTLE.groundOffsetY） */
const GROUND_RATIO = 0.5;

/** 地面刻度：每隔多少世界单位一根，每两根加粗（用来感知镜头在滚动） */
const TICK_STEP = 240;
/** 刻度层对齐周期（= 2 × TICK_STEP），必须是 TICK_STEP 的整数倍 */
const TICK_PERIOD = TICK_STEP * 2;
/** 地面条带在屏幕之外的额外余量，保证快速平移/震屏时不露边 */
const GROUND_BLEED = 240;

/** 「随机」敌人占位标识（设置面板里选择） */
export const RANDOM_ENEMY = 'random';

/**
 * 一条正在推进的扫射判定（对应一个 kind = sweep 的打击点）
 *
 * 与 instant 段的根本差别：instant 到了时刻就结算一次，sweep 要**每帧**拿
 * 「射线前端推到哪了」和场上单位比对，谁被覆盖到才打谁 —— 命中时刻由几何决定。
 */
interface SweepState {
    caster: Fighter;
    def: SkillDef;
    /** 该段在 def.hits 里的下标 */
    hitIndex: number;
    hit: HitPoint;
    /** once 模式：本次区间内已结算过的目标 */
    hitSet: Set<Fighter>;
    /** repeat 模式：每个目标上次结算时的动作时刻（秒） */
    lastAt: Map<Fighter, number>;
    /** 区间已经走完，下一帧从表里摘掉 */
    done: boolean;
    /** 「没有可用的判定区间」只报一次，别每帧刷屏 */
    warnedNoWindow: boolean;
    /** 落空提示只报一次 */
    warnedEmpty: boolean;
}

/** 敌人刷新结果：x = 世界坐标，dir = 相对主角的刷新方向 */
export interface SpawnResult {
    x: number;
    dir: 1 | -1;
}

function hex(s: string): Color {
    const c = new Color();
    c.fromHEX(s);
    return c;
}

/**
 * 模拟战斗主控
 *
 * 战斗在一条**横向长世界**里进行（宽度 = 屏宽 × worldWidthScreens），
 * 镜头带前瞻跟随主角平移。双方不再站桩：
 *   1. 主角按方向行走，敌人进入 aggro 距离后开始靠近；
 *   2. 双方各自以**自己的射程**为准，谁先进入自己的射程谁就先出手；
 *   3. 默认连续作战：击杀后不弹窗、不重置场景，主角沿原方向继续前进、换下一个敌人接着打；
 *      只有玩家在设置里确认（换角色 / 关掉连续）或点重开，才会重新开一局。
 */
@ccclass('BattleManager')
export class BattleManager extends Component {
    private _stage: Node = null!;
    private _groundNode: Node = null!;
    private _groundG: Graphics = null!;
    /** 刻度层：单独一个节点，按世界网格对齐后跟着镜头平移（地面「无限延长」的关键） */
    private _tickNode: Node = null!;
    private _tickG: Graphics = null!;
    private _floatLayer: Node = null!;
    private _ui: BattleUI = null!;
    /** 技能范围诊断层：右上角「技能调试」开关，默认关闭不影响正常战斗 */
    private readonly _rangeOverlay = new RangeOverlay();

    // ---- 适配参数（由 _applyStageMetrics 按可视区计算） ----
    private _vp: Viewport = getViewport();
    /** 角色脚底所在的父节点 Y */
    private _groundY = -170;
    /** 角色整体缩放系数（屏幕适配 × characterScale） */
    private _gscale = 1;
    /** 战斗世界半宽（横向活动范围） */
    private _worldHalf = 720;

    // ---- 镜头 ----
    private _camX = 0;
    private _camTargetX = 0;
    /** 当前前瞻偏移（平滑后的值，含方向与距离衰减） */
    private _camLook = 0;
    /** 最近一次移动方向：+1 向右 / -1 向左；静止时保持不变，避免镜头抖 */
    private _camLookDir = 1;
    private _shake = 0;

    // ---- 参战单位 ----
    private _left: Fighter | null = null;
    private _right: Fighter | null = null;

    /** 配置加载完成后才会赋值（见 start） */
    private _leftId: string = '';
    /** 可能是具体角色 id，也可能是 RANDOM_ENEMY */
    private _rightId: string = '';
    private _speedIndex = 1;
    /**
     * 连续作战（默认开）
     *
     * 模拟战斗就是「主角在当前场景一直行动」：击杀后换下一个敌人继续，不重置场景与站位。
     * 只有玩家在设置里确认（换角色 / 改循环开关）或点重开，才会重新开一局。
     */
    private _loopMode = true;
    /** 连续作战已击杀数 */
    private _killStreak = 0;
    /**
     * 结束后的收尾待办：'' 无 / 'nextRound' 换下一个敌人 / 'stop' 停战斗
     *
     * 为什么不用 scheduleOnce 定死延迟：击杀可能发生在技能的第 2 段，而这一招
     * 按骨架原速还有两三秒。到点就收尾会把动作拦腰截断（切待机 + 删尸体），
     * 观感就是「技能戛然而止」。这里改成每帧检查出手者动作是否演完。
     */
    private _settleKind: '' | 'nextRound' | 'stop' = '';
    /** 收尾已经等了多少（与动作同一时间轴，受全局倍速影响） */
    private _settleWait = 0;
    /** 收尾要等的那位（击杀方）：等它当前动作演完 */
    private _settleActor: Fighter | null = null;
    /** 标定沙盒：切到「技能调试」时把敌方变成不还手、打不死的木桩 */
    private _probeSandbox = false;
    /** 木桩锁定的血量与站位（进入沙盒时快照） */
    private _probeDummyHp = 0;
    private _probeDummyX = 0;
    /** 标定暂停的状态边沿：避免每帧重复写 timeScale */
    private _animPaused = false;
    /**
     * 跳帧目标（0~1 技能进度，<0 = 无）
     *
     * 引擎没有「把动画时间往回拨」的公开接口，所以「回到某一帧」实现为
     * 「从 0 重播 + 进度到达目标即定格」—— 见 _tickProbeSeek。
     */
    private _seekTo = -1;
    /** 跳帧已等待时间（秒）：兜底，避免目标永远到不了时一直播下去 */
    private _seekTime = 0;
    /** 调试模式下当前选中的技能下标（连播用，-1 = 还没选过） */
    private _probeSkill = -1;

    private _running = false;
    private _over = false;
    private _loading = false;
    private _paused = false;

    // ---- 走位状态 ----
    /** 敌人是否已被激活（进入 aggro 距离） */
    private _enemyActive = false;
    /** 本场的敌人激活距离（= 刷新距离 × aggroRatio） */
    private _aggroDist = 600;
    /** 主角当前的漫游方向 */
    private _roamDir: 1 | -1 = 1;

    // ---- 扫射判定（hit.json 里 kind = sweep 的段） ----
    /**
     * 正在推进的扫射判定
     *
     * 登记时机 = 技能真正开播的那一帧（_executeSkill），摘除 = 区间走完或动作被打断。
     * 每帧按「动作播放时间 → 扫射进度 → 判定带与单位求交」推进，
     * 所以命中时刻是算出来的，不是配出来的。
     */
    private _sweeps: SweepState[] = [];

    // ---- 换场预加载（击杀瞬间就开拉，_nextRound 才能同步换人） ----
    /** 下一场敌人的角色 id（random 时在击杀瞬间就抽签定死，避免两次抽到不同的人） */
    private _nextEnemyId = '';
    /** 下一场敌人的 bundle 路径（用于校验预加载结果没串） */
    private _nextEnemyPath = '';
    /** 下一场敌人已加载好的数据（null = 还没好，_nextRound 会退化成 await） */
    private _nextEnemyData: sp.SkeletonData | null = null;

    /** 左方（玩家）各技能的剩余冷却，下标与 cfg.skills 一致 */
    private _leftCd: number[] = [];
    /** 右方（AI）各技能的剩余冷却 */
    private _rightCd: number[] = [];
    /** AI 决策节流计时（右方 / 敌方） */
    private _aiThink = 0;
    /** AI 决策节流计时（左方「自动技能」用，反应比敌方快一点） */
    private _aiThinkL = 0;
    /** 左方是否自动释放技能（顶部「自动」按钮控制） */
    private _autoSkill = false;

    /**
     * 玩家点击技能时的排队请求（-1 表示没有）
     *
     * ★ 为什么需要：普攻动作 0.8s，而普攻冷却只有 0.2s 且在动作开始时就开始走，
     *   所以动作一结束冷却早就好了 → 待机状态只存在一帧，玩家几乎不可能点中。
     *   这里把点击记下来，等回到待机的那一帧自动释放，避免「点了没反应」。
     */
    private _pendingSkill = -1;
    /** 排队请求的剩余有效期（秒），超时作废 */
    private _pendingSkillTime = 0;

    // ---------------------------------------------------------------- 生命周期

    protected onLoad(): void {
        // 场景要等配置就绪后再搭：UI 的角色下拉、角色缩放都来自配置表
        // 窗口缩放 / 横竖屏切换 / 浏览器地址栏收起时重排界面
        onResize(this._onViewportChange, this);
        // 辅助快捷键：空格暂停 / F2 导出；模式切换走右上角按钮，只绑一次
        bindRangeProbeKeys((paused) => {
            if (this._ui) this._ui.setHitboxPaused(paused);
        });
    }

    /**
     * 右上角模式切换：模拟战斗 ↔ 技能调试。
     * 唯一入口——面板、沙盒、可视化层、UI 选中态全由这里同步，
     * 避免键盘和按钮各改一半导致状态分叉。
     */
    private _setProbeMode (debug: boolean, quiet = false): void {
        const changed = rangeProbe.enabled !== debug;
        rangeProbe.enabled = debug;
        // 进场即定格：切到技能调试时画面先停住，点「播放」才演，演完再点「暂停」停在想标的帧。
        // 已经是同一模式（重复点按钮）时不重置暂停态，否则调好的定格会被自己按掉。
        if (changed) rangeProbe.paused = debug;

        // 全量同步、不提前 return：面板可见性、按钮选中态、暂停文案一律以这里为准，
        // 否则「状态已经是目标值但 UI 没同步」会留下半截状态（启动复位就踩过）
        this._rangeOverlay.setVisible(debug);
        if (!this._ui) return;
        this._ui.setMode(debug);
        this._ui.setHitboxPanelVisible(debug);
        this._ui.setHitboxPaused(rangeProbe.paused);
        if (!changed || quiet) return;

        this._ui.log(debug
            ? '[ 技能调试 ] 画面已定格、敌方锁血成木桩：点「播放」演技能，再点「暂停」停在想标的帧拖滑块'
            : '[ 技能调试 ] 已退出，恢复正常战斗');
    }

    /**
     * 启动复位：固定从「模拟战斗」开始
     *
     * rangeProbe 是模块级单例，编辑器热重载 / 反复进出场景时会残留上一次的调试态；
     * 不复位就会出现「一进战斗画面就定格、面板自己弹出来」。
     */
    private _resetProbeMode (): void {
        rangeProbe.paused = false;
        this._probeSandbox = false;
        this._animPaused = false;
        // 上一局残留的收尾待办不能带进新一局（否则开场就会换敌 / 停战斗）
        this._settleKind = '';
        this._settleActor = null;
        this._settleWait = 0;
        this._setProbeMode(false, true);
    }

    protected async start(): Promise<void> {
        const ok = await GameConfig.load();
        if (!this.isValid) return;

        this._buildScene();
        // 启动固定回到「模拟战斗」（单例可能残留上次的调试态）
        this._resetProbeMode();

        if (!ok || CHARACTERS.length === 0) {
            this._ui.setLoading('角色配置加载失败');
            this._ui.log(`[ 配置 ] ${GameConfig.error}`);
            this._ui.log('  请检查 assets/resources/config/ 下的 battle / character / spine / anim / buff / skill');
            return;
        }
        for (const w of GameConfig.warnings) this._ui.log(`[ 配置 ] ${w}`);

        // 开局阵容来自 battle.json 的 defaultHeroId / defaultEnemyId；
        // id 写错时回退角色表顺序，不会因为一处配置笔误就开不了局
        this._leftId = this._pickStartId(BATTLE.defaultHeroId, 0, CHARACTERS[0].id);
        this._rightId = this._pickStartId(BATTLE.defaultEnemyId, 1, RANDOM_ENEMY);
        void this._startBattle(this._leftId, this._rightId);
    }

    protected update(dt: number): void {
        // start() 是 async：配置表还在加载时 _stage 尚未创建，
        // 而 update 从第一帧就开始跑，这里必须先等场景就绪
        if (!this._stage || !this._stage.isValid) return;

        this._updateCamera(dt);
        this._updateShake(dt);
        if (!this._running || this._paused) return;

        const L = this._left;
        const R = this._right;
        if (!L) return;
        // 换场空窗（上一场敌人已送走、下一份资源还没就绪）：只推主角，
        // 让它接着往前走。这里直接 return 的话画面会僵住，正是「不连贯」的来源之一。
        if (!R) {
            L.tick(dt * this._getSpeed());
            this._roamStep(L);
            return;
        }

        // 标定沙盒：切到「技能调试」就把敌方变成不还手、打不死的木桩，切回自动恢复
        if (rangeProbe.enabled !== this._probeSandbox) {
            if (rangeProbe.enabled) this._enterProbeSandbox(L, R);
            else this._exitProbeSandbox(L, R);
            this._probeSandbox = rangeProbe.enabled;
        }

        // 战斗时间：速度只影响战斗逻辑与动画，不影响镜头与震屏
        // 标定暂停（空格）：定格战斗与动画，只重画 hitbox，方便对着特效精调
        const probing = rangeProbe.enabled && rangeProbe.paused;
        if (probing !== this._animPaused) {
            L.setAnimPaused(probing);
            R.setAnimPaused(probing);
            this._animPaused = probing;
        }
        if (probing) {
            this._updateProbe(L, R);
            return;
        }

        const spd = this._getSpeed();
        // spine 动画按真实时间推进，必须把倍速同步进去，否则 x2/x3 时动作只播一半
        L.setSpeedScale(spd);
        R.setSpeedScale(spd);
        const sdt = dt * spd;
        L.tick(sdt);
        R.tick(sdt);
        // 扫射判定：必须紧跟在 tick 之后 —— 它读的是「本帧动作播到哪」，
        // 早一帧会用旧进度、晚一帧会漏掉区间末尾那一小段
        this._tickSweeps(sdt);

        // ★ 技能调试：完全静止 —— 主角不走位、不自动普攻、冷却不推进，
        //   只有玩家点面板「播放」/ 技能栏才出手。否则镜头跟着乱跑，根本没法对着定格画面调框。
        if (this._probeSandbox) {
            this._holdProbeHero(L);
            this._holdDummy(R);
            this._tickPendingSkill(sdt);
            // 跳帧到位就定格，本帧不再刷新别的（下一帧走暂停分支画框）
            if (this._tickProbeSeek(L, sdt)) return;
            this._tickProbeLoop(L);
            this._updateProbe(L, R);
            this._refreshSkillBar(L, true);
            return;
        }

        this._tickCooldowns(this._leftCd, sdt);
        this._tickCooldowns(this._rightCd, sdt);

        if (this._over) {
            this._refreshSkillBar(L, false);
            // 收尾要等击杀方把这一招演完（见 _tickSettle）：不能到点就切待机。
            // ★ 等这段的时间主角要继续往前走 —— 否则镜头静止、画面像卡住了。
            //   技能还在演时 _roamStep 会被状态守卫挡住，演完自动接上。
            this._roamStep(L);
            this._tickSettle(sdt);
            return;
        }

        this._tickApproach(L, R, sdt);
        // 双方的技能都要抢在普攻之前出手：
        // 待机状态只存在一帧，晚一步就被普攻抢占动作，技能永远放不出来
        this._tickPendingSkill(sdt);
        // 左方开启「自动」后与敌方共用同一套决策，同样要抢在普攻之前
        if (this._autoSkill) this._tickAiSkill(L, R, sdt, this._leftCd, true);
        this._tickAiSkill(R, L, sdt, this._rightCd);
        this._tickAutoAttack(R, L, sdt);
        this._tickAutoAttack(L, R, sdt);

        this._updateProbe(L, R);

        this._refreshSkillBar(L, true);
    }

    // ---------------------------------------------------------------- 标定沙盒

    /** 进入沙盒：快照木桩状态 → 双方回待机满血 → 固定站位 → 敌方血量锁死 */
    private _enterProbeSandbox(L: Fighter, R: Fighter): void {
        // 进调试场会把双方动作全部重置，扫射区间随之作废（否则会拿旧区间继续算距离）
        this._sweeps.length = 0;
        L.playIdle();
        R.playIdle();
        L.resetHp(1);
        R.resetHp(1);
        L.energy = BATTLE.energyMax;
        this._leftCd.fill(0);
        this._rightCd.fill(0);
        this._over = false;
        // 调试期间不做收尾（不换敌、不停战斗）
        this._settleKind = '';
        this._settleActor = null;
        this._running = true;

        // 固定站位：主角在左、木桩在右，距离取主角射程的 80%（保证所有技能都够得到）
        const dist = Math.max(140, L.attackRange * 0.8);
        L.x = -dist / 2;
        R.x = dist / 2;
        L.setFacing(1);
        R.setFacing(-1);
        L.stopWalk();
        R.stopWalk();

        this._probeDummyHp = R.cfg.maxHp * 1000;
        this._probeDummyX = R.x;
        R.hp = this._probeDummyHp;
        R.energy = 0;
        R.syncBar();

        // 镜头立即对齐两人中点（与 _updateCamera 的沙盒分支一致）：
        // 站位是直接赋值的，若仍按缓动会明显滑一段，观感很怪
        this._camTargetX = this._clampCam((L.x + R.x) * 0.5);
        this._camX = this._camTargetX;
        this._applyCameraTransform();

        // 进场不预选技能：等玩家点「播放」或技能栏再起播，
        // 否则一进调试模式就自己打起来，还得先按暂停
        this._probeSkill = -1;
        this._seekTo = -1;
        this._seekTime = 0;
    }

    /** 退出沙盒：血量复位，站位保留在当前位置让战斗自然继续 */
    private _exitProbeSandbox(_L: Fighter, R: Fighter): void {
        R.hp = R.cfg.maxHp;
        R.syncBar();
        R.energy = 0;
        this._over = false;
        this._settleKind = '';
        this._settleActor = null;
        // 清掉调试态残留：连播不会在模拟战斗里继续触发
        this._seekTo = -1;
        this._seekTime = 0;
        this._probeSkill = -1;
        if (this._ui) this._ui.log('[ 诊断 ]  退出木桩模式，战斗恢复正常');
    }

    /** 每帧把木桩钉回原位并回满血：走位 / 受击 / 结算都改不动它 */
    private _holdDummy(R: Fighter): void {
        R.hp = this._probeDummyHp;
        R.x = this._probeDummyX;
        R.stopWalk();
        R.setFacing(-1);
        this._over = false;
    }

    /**
     * 每帧把主角钉成「随时可演示」：满血满能量、冷却清零。
     * 不钉 x —— 技能自带的前冲位移是演出的一部分，钉住会让特效和角色分离。
     */
    private _holdProbeHero(L: Fighter): void {
        if (L.hp < L.cfg.maxHp) L.resetHp(1);
        L.energy = BATTLE.energyMax;
        this._leftCd.fill(0);
        L.stopWalk();
        L.setFacing(1);
    }

    /**
     * 跳帧：技能播到目标进度就自动定格
     * @returns true = 本帧已定格，调用方不再继续刷新
     *
     * 为什么不直接拨 Spine 的 trackTime：那是引擎内部状态，手写 seek 后
     * 挂点 / 特效 / 混合权重都要自己补，容易出现骨骼对了、刀光没跟上的半成品帧。
     * 重播一遍最多几秒，但每一帧都是引擎正常算出来的，标定看到的才是真实表现。
     */
    private _tickProbeSeek (L: Fighter, dt: number): boolean {
        if (!this._probeSandbox || this._seekTo < 0) return false;
        this._seekTime += dt;
        // 兜底 6s：目标若因动画时长偏差永远到不了（播完回 Idle 会让进度归零），不能一直等
        if (L.actionProgress >= this._seekTo || this._seekTime > 6) {
            this._seekTo = -1;
            rangeProbe.paused = true;
            if (this._ui) this._ui.setHitboxPaused(true);
            return true;
        }
        return false;
    }

    /**
     * 连播：回到待机就自动重播选中的技能
     *
     * 调试时基本都在盯同一个技能反复看，播完自动再来一遍省得手动点。
     * 暂停时 update 走定格分支、不会进到这里，所以开着连播也不影响调框。
     */
    private _tickProbeLoop (L: Fighter): void {
        // 沙盒守卫写在方法内部：调用点放错也不会让模拟战斗变成自动连播
        if (!this._probeSandbox || !rangeProbe.loopPlay || this._seekTo >= 0) return;
        if (this._probeSkill < 0 || L.state !== FighterState.Idle) return;
        const R = this._right;
        if (!R) return;
        this._executeSkill(L, R, this._probeSkill, this._leftCd, true);
    }

    /**
     * 推进 hitbox 标定：按正在标定的角色动画进度插值出当前框，交给可视化层
     *
     * 只读取，不改战斗状态；非诊断模式下首行直接返回，零开销。
     */
    private _updateProbe(L: Fighter, R: Fighter): void {
        if (!rangeProbe.enabled) return;
        const track: HitboxTrack | null = rangeProbe.editing;
        if (!track) return;
        const caster = L.cfg.id === track.charId ? L : (R.cfg.id === track.charId ? R : null);
        if (!caster) return;
        rangeProbe.setCurrent(rangeProbe.frameAt(track, caster.actionProgress));
        this._rangeOverlay.redraw([L, R], track.charId, track.anim);
    }

    protected onDestroy(): void {
        offResize(this._onViewportChange, this);
        this._clearFighters();
    }

    // ---------------------------------------------------------------- 适配

    /**
     * 依据当前可视区算出脚底线、世界宽度与角色缩放。
     *
     * 实际缩放 = 屏幕适配系数 × BATTLE.characterScale
     * 世界宽度 = 可视宽度 × BATTLE.worldWidthScreens（决定镜头能横向滚多远）
     */
    private _applyStageMetrics(): void {
        const vp = this._vp = getViewport();
        const usableH = vp.height - vp.safe.top - vp.safe.bottom;

        // 脚底线 + 手动的整体上移量
        this._groundY = -vp.halfH + vp.safe.bottom + usableH * GROUND_RATIO + BATTLE.groundOffsetY;

        // 角色缩放 = 屏幕适配系数 × 场景倍率
        this._gscale = clamp(vp.halfW / 360, 0.62, 1) * BATTLE.characterScale;

        // 世界半宽现在是**逻辑安全网**，不是可见边界：
        // 地面/刻度跟着镜头铺，所以哪怕只有 2.4 屏也不会看到「地面尽头」或「墙」。
        // 默认给 200 屏 —— 正常游玩永远走不到，观感就是「两边无限延长」。
        this._worldHalf = Math.max(vp.halfW, vp.halfW * BATTLE.worldWidthScreens);

        console.log(
            `[战斗] 角色缩放 x${this._gscale.toFixed(2)}`
            + ` | 地面 y=${this._groundY.toFixed(0)} | 世界半宽 ${this._worldHalf.toFixed(0)}`,
        );
    }

    /** 可视区变化：重排 UI 与已有角色，不重启战斗 */
    private _onViewportChange(): void {
        // 配置还没加载完时场景尚未搭建，此时只需等 start 里统一排版
        if (!this.isValid || !this._stage) return;

        this._applyStageMetrics();
        const vp = this._vp;

        const ut = this.node.getComponent(UITransform);
        if (ut) ut.setContentSize(vp.width, vp.height);

        for (const n of [this._stage, this._floatLayer]) {
            const t = n.getComponent(UITransform);
            if (t) t.setContentSize(vp.width, vp.height);
        }

        this._redrawGround();
        this._redrawTicks();
        this._ui?.relayout();
        // 地面/刻度的位置由末尾的 _applyCameraTransform 统一钉到镜头中心
        // （旧代码在这里写死 x=0，镜头一挪地面就不跟了）

        if (this._left) {
            this._left.setX(clamp(this._left.x, -this._worldHalf + 120, this._worldHalf - 120));
            this._left.applyLayout(this._groundY, this._gscale);
        }
        if (this._right) {
            this._right.setX(clamp(this._right.x, -this._worldHalf + 120, this._worldHalf - 120));
            this._right.applyLayout(this._groundY, this._gscale);
        }

        // 镜头立即对齐，避免窗口变化后出现跳变
        this._camX = this._clampCam(this._left ? this._left.x : 0);
        this._camTargetX = this._camX;
        this._applyCameraTransform();
    }

    // ---------------------------------------------------------------- 镜头

    /** 把镜头中心限制在世界范围内（世界不比屏幕宽时固定居中） */
    private _clampCam(x: number): number {
        const maxCam = Math.max(0, this._worldHalf - this._vp.halfW);
        return clamp(x, -maxCam, maxCam);
    }

    /**
     * 前瞻式跟随
     *
     * 规则：主角向右推进时，镜头把它放在屏幕「左半区的中间」；向左后撤时放在
     * 「右半区的中间」—— 前方（敌人所在侧）永远留出半屏可视区。
     *
     * **前瞻量恒定，不随间距回中**：战斗中两人靠得越近，越不能把镜头拉回中心。
     * 主角一旦居中，前方只剩半屏，对手会被挤到屏幕边上甚至出屏（实测反馈）。
     *
     * 为什么不能直接居中：开局两人相距 450px，而屏半宽只有 375px，主角一居中敌人
     * 就整个出屏。前瞻之后再兜一道「敌人必须在屏内」的硬约束，覆盖远程距离过大、
     * 前瞻量不足以把敌人拉进来的情况。
     */
    private _updateCamera(dt: number): void {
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
        if (L && L.moveDir !== 0) this._camLookDir = L.moveDir;
        else if (Math.abs(gap) > 1) this._camLookDir = gap > 0 ? 1 : -1;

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
            } else {
                const off = foe.x - target;
                if (off > edge) target += off - edge;
                else if (off < -edge) target += off + edge;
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

    private _applyCameraTransform(): void {
        // 兜底：场景未建好时（配置加载中 / 已销毁）直接跳过
        if (!this._stage || !this._stage.isValid) return;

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
            this._tickNode.setPosition(
                Math.floor(this._camX / TICK_PERIOD) * TICK_PERIOD,
                this._groundY,
                0,
            );
        }
    }

    private _updateShake(dt: number): void {
        if (this._shake > 0.3) {
            this._shake = Math.max(0, this._shake - dt * 55);
        } else if (this._shake !== 0) {
            this._shake = 0;
        }
        // 震屏值变化后立即合成到镜头位移上（否则会延后一帧）
        this._applyCameraTransform();
    }

    // ---------------------------------------------------------------- 场景搭建

    private _buildScene(): void {
        this._applyStageMetrics();
        const vp = this._vp;

        this.node.addComponent(UITransform).setContentSize(vp.width, vp.height);
        this.node.setPosition(0, 0, 0);

        // 角色层（整体承载镜头平移与震屏）
        this._stage = new Node('stage');
        this._stage.layer = Layers.Enum.UI_2D;
        this._stage.addComponent(UITransform).setContentSize(vp.width, vp.height);
        this._stage.setParent(this.node);

        // 地面（跟着镜头走的无限条带，不是「固定长度的一段地面」）
        this._groundNode = new Node('ground');
        this._groundNode.layer = Layers.Enum.UI_2D;
        this._groundNode.addComponent(UITransform);
        this._groundNode.setParent(this._stage);
        this._groundNode.setPosition(0, this._groundY, 0);
        this._groundG = this._groundNode.addComponent(Graphics);

        // 刻度层（叠在地面之上，按世界网格对齐后跟随镜头）
        this._tickNode = new Node('ticks');
        this._tickNode.layer = Layers.Enum.UI_2D;
        this._tickNode.addComponent(UITransform);
        this._tickNode.setParent(this._stage);
        this._tickNode.setPosition(0, this._groundY, 0);
        this._tickG = this._tickNode.addComponent(Graphics);

        this._redrawGround();
        this._redrawTicks();

        // 范围诊断层：挂在同一 stage 下随镜头平移，默认隐藏
        this._rangeOverlay.attach(this._stage, () => this._groundY);

        // 飘字层（位于角色之上、UI 之下）
        this._floatLayer = new Node('floats');
        this._floatLayer.layer = Layers.Enum.UI_2D;
        this._floatLayer.addComponent(UITransform).setContentSize(vp.width, vp.height);
        this._floatLayer.setParent(this._stage);

        this._ui = new BattleUI(this.node, this._floatLayer, {
            onSkill: (index, seekT, soft) => this._castSkill(index, seekT, soft),
            onSpeedTap: () => this._cycleSpeed(),
            onToggleLoop: (on) => this._toggleLoop(on),
            onToggleAutoSkill: (on) => {
                this._autoSkill = on;
                this._aiThinkL = 0;
                this._ui.log(on ? '[ 提示 ]  自动释放技能：已开启' : '[ 提示 ]  自动释放技能：已关闭');
            },
            onOpenSettings: () => {
                this._paused = true;
                this._ui.openSettings(this._leftId, this._rightId, this._getSpeed(), this._loopMode);
            },
            onCloseSettings: () => {
                this._paused = false;
                this._ui.closeSettings();
            },
            onRestart: () => {
                this._ui.hideResult();
                this._killStreak = 0;
                void this._startBattle(this._leftId, this._rightId);
            },
            onApply: (leftId, rightId, speed, loopMode) => {
                this._leftId = leftId;
                this._rightId = rightId;
                this._speedIndex = Math.max(0, BATTLE.speedOptions.indexOf(speed));
                this._loopMode = loopMode;
                this._killStreak = 0;
                this._ui.setSpeedLabel(this._getSpeed());
                this._ui.setLoopToggle(loopMode);
                this._paused = false;
                this._ui.hideResult();
                void this._startBattle(leftId, rightId);
            },
            onToggleMode: (debug) => this._setProbeMode(debug),
        });

        this._ui.setSpeedLabel(this._getSpeed());
        this._ui.setLoopToggle(this._loopMode);
        this._ui.setAutoSkillToggle(this._autoSkill);
    }

    /**
     * 地面条带 —— **跟着镜头走，永远铺满屏幕**
     *
     * 以前它是「按世界宽度画一条固定长的地面」，再在 ±worldHalf 处画两根边界柱。
     * 结果是走过去就能看见地面尽头 + 一堵竖着的「墙」，与「地图两边无限延长」的
     * 预期完全相反。现在地面只画屏幕宽 + 余量，位置由 `_applyCameraTransform`
     * 每帧钉在镜头中心，于是走多远都看不到尽头，也就不用画边界了。
     */
    private _redrawGround(): void {
        const g = this._groundG;
        if (!g || !g.isValid) return;

        const half = this._groundHalf();
        g.clear();

        // 地面主色带
        g.fillColor = new Color(28, 40, 62, 255);
        g.rect(-half, -160, half * 2, 160);
        g.fill();

        // 地面亮线
        g.lineWidth = 3;
        g.strokeColor = new Color(92, 130, 176, 170);
        g.moveTo(-half, 0);
        g.lineTo(half, 0);
        g.stroke();
    }

    /**
     * 刻度层 —— 单独一个节点，按 TICK_PERIOD 对齐到世界网格后跟随镜头平移
     *
     * 为什么不和地面画在一起：地面节点位置钉在镜头中心，画进去的刻度会跟着镜头动，
     * 看起来像「贴着屏幕的固定刻度」，而不是「地面在滚动」。拆成独立节点后，
     * 每帧只需要 setPosition(对齐值)，刻度在世界里就是静止的，滚动感才对，
     * 而且零重绘开销（不像每帧 clear + 30 根线）。
     */
    private _redrawTicks(): void {
        const g = this._tickG;
        if (!g || !g.isValid) return;

        const half = this._groundHalf() + TICK_PERIOD;
        g.clear();
        // 局部 x 为 TICK_PERIOD 的整数倍时，正好落在世界网格的加粗刻度上
        const from = -Math.ceil(half / TICK_STEP) * TICK_STEP;
        for (let x = from; x <= half; x += TICK_STEP) {
            const major = Math.abs(x % TICK_PERIOD) < 1;
            g.lineWidth = major ? 3 : 2;
            g.strokeColor = major ? new Color(92, 130, 176, 110) : new Color(92, 130, 176, 55);
            g.moveTo(x, 0);
            g.lineTo(x, major ? 46 : 24);
            g.stroke();
        }
    }

    /** 地面/刻度要覆盖的半宽（屏幕半宽 + 余量） */
    private _groundHalf(): number {
        return (this._vp ? this._vp.halfW : 480) + GROUND_BLEED;
    }

    // ---------------------------------------------------------------- 战斗流程

    /**
     * 解析 battle.json 里的开局阵容 id
     *
     * - 填 'random' 原样返回（敌方交给 _resolveEnemyId 每场随机）
     * - 角色表里存在则直接使用
     * - 否则回退到角色表第 idx 项，仍取不到时用 fallback
     */
    private _pickStartId(id: string, idx: number, fallback: string): string {
        if (!id) return fallback;
        if (id === RANDOM_ENEMY) return id;
        if (CHARACTERS.some((c) => c.id === id)) return id;
        const alt = CHARACTERS[idx];
        this._ui.log(`[ 配置 ] battle.json 的默认角色 "${id}" 不存在，已回退为 ${alt ? alt.id : fallback}`);
        return alt ? alt.id : fallback;
    }

    /** 把「随机」占位换成具体角色 id */
    private _resolveEnemyId(leftId: string, rightId: string): string {
        if (rightId && rightId !== RANDOM_ENEMY) return rightId;
        const pool = CHARACTERS.filter((c) => c.id !== leftId);
        if (pool.length === 0) return CHARACTERS[0].id;
        return pool[Math.floor(Math.random() * pool.length)].id;
    }

    private async _startBattle(leftId: string, rightId: string): Promise<void> {
        if (this._loading) return;
        this.unscheduleAllCallbacks();
        this._loading = true;
        this._paused = false;
        this._animPaused = false;
        // 重开战斗后角色是全新对象：清掉沙盒标记，让下一帧对新敌人重新进入木桩模式
        this._probeSandbox = false;
        this._running = false;
        this._over = false;
        // 上一局的收尾待办不能带进新一局（否则会在开局就触发换敌 / 停战斗）
        this._settleKind = '';
        this._settleActor = null;
        this._settleWait = 0;
        this._shake = 0;
        this._enemyActive = false;
        this._roamDir = 1;
        this._pendingSkill = -1;
        this._pendingSkillTime = 0;
        this._aiThink = 0;
        this._aiThinkL = 0;
        // 上一局预加载的敌人不能带进新一局（阵容可能已经换了）
        this._nextEnemyId = '';
        this._nextEnemyPath = '';
        this._nextEnemyData = null;

        this._clearFighters();
        this._ui.hideResult();
        this._ui.setLoading('加载角色资源…');

        const enemyId = this._resolveEnemyId(leftId, rightId);
        const leftCfg = findCharacter(leftId);
        const rightCfg = findCharacter(enemyId);

        // 角色池与显示参数来自配置表，未就绪时无法开打
        if (!GameConfig.ready) {
            this._ui.setLoading('角色配置未加载');
            this._ui.log(`[ 配置 ] ${GameConfig.error}`);
            this._loading = false;
            return;
        }

        try {
            const [lData, rData] = await Promise.all([
                SpineLoader.load(leftCfg.bundlePath),
                SpineLoader.load(rightCfg.bundlePath),
            ]);

            if (!this.isValid) return;

            // 用骨架里真实的动画名校验绑定表，写错了会提前在控制台告警
            GameConfig.validateAgainstSkeleton(leftCfg.id, lData);
            GameConfig.validateAgainstSkeleton(rightCfg.id, rData);

            // 角色池 13 个、其中 6 个是 4096 图集，只保留当前在场的两个，其余释放
            SpineLoader.releaseExcept([leftCfg.bundlePath, rightCfg.bundlePath]);

            this._applyStageMetrics();
            this._redrawGround();

            // ---- 站位：主角从世界原点出发，敌人在行进方向的前方待命 ----
            // 不再用 -worldHalf × 0.55：世界宽度已经放大到「走不到边」的量级，
            // 再按比例取起点会直接把主角扔到几万单位之外
            const heroX = 0;
            // 非循环模式按「接敌时间 × 移速」推导，循环模式用 spawnDistance 兜底；
            // 真正决定距离的是 _resolveSpawn 里的可视半宽（要刷在屏外）
            const legacyDist = this._loopMode
                ? BATTLE.spawnDistance * this._gscale
                : BATTLE.approachTime * leftCfg.moveSpeed * this._gscale;
            const spawn = this._resolveSpawn(
                heroX,
                this._clampCam(heroX),
                legacyDist,
                leftCfg.attackRange,
            );
            const dir: 1 | -1 = spawn.dir;
            const enemyX = spawn.x;
            // 索敌距离跟着**实际**间距走（间距已按屏宽放大，不再用配置距离推算）
            this._aggroDist = Math.abs(enemyX - heroX) * BATTLE.aggroRatio;
            this._roamDir = dir;

            this._left = this._bindBuffs(
                new Fighter(this._stage, leftCfg, lData, dir, this._groundY, this._gscale),
            );
            this._left.placeAt(heroX);
            this._left.syncBar();

            this._right = this._bindBuffs(
                new Fighter(this._stage, rightCfg, rData, dir > 0 ? -1 : 1, this._groundY, this._gscale),
            );
            this._right.placeAt(enemyX);
            this._right.setFacing(enemyX >= heroX ? -1 : 1);
            this._right.syncBar();

            // 角色要排在飘字层之下
            const floatIdx = this._floatLayer.getSiblingIndex();
            this._left.node.setSiblingIndex(floatIdx);
            this._right.node.setSiblingIndex(floatIdx);

            // 镜头对齐主角（前瞻量为 0 = 先看主角，第一帧再平滑展开）
            this._camLook = 0;
            this._camLookDir = dir;
            this._camX = this._clampCam(heroX);
            this._camTargetX = this._camX;
            this._applyCameraTransform();

            // 首个动作错开，避免完全同步
            this._left.cooldown = this._rand(BATTLE.firstDelayMin, BATTLE.firstDelayMax);
            this._right.cooldown = this._rand(BATTLE.firstDelayMin, BATTLE.firstDelayMax);

            // 技能冷却（开局全部就绪）
            this._leftCd = new Array(leftCfg.skills.length).fill(0);
            this._rightCd = new Array(rightCfg.skills.length).fill(0);
            this._aiThink = 1.2;

            this._ui.refreshCharacterNames();
            this._ui.setFighters(leftId, enemyId);
            this._ui.clearLog();
            this._ui.setLoading('');
            this._ui.setStreak(this._loopMode ? 0 : -1);
            this._ui.log(`[ 战斗开始 ]  ${leftCfg.name}  VS  ${rightCfg.name}`);
            this._ui.setEnergy(0);

            if (this._loopMode) this._ui.log(`[ 循环 ]  已开启，击杀后自动续战`);

            this._running = true;
        } catch (e: any) {
            this._ui.setLoading(`资源加载失败：${e && e.message ? e.message : e}`);
            console.error('[BattleManager] 战斗初始化失败', e);
        } finally {
            this._loading = false;
        }
    }

    private _clampWorldX(x: number): number {
        const margin = 110;
        return clamp(x, -this._worldHalf + margin, this._worldHalf - margin);
    }

    /**
     * 计算敌人的刷新位置 —— **一定落在当前可视区域之外**
     *
     * 为什么不写死一个距离：世界坐标是 720 基准设计单位，可视半宽却随设备比例变化
     * （16:9 是 360、全面屏约 300、平板可达 850）。原来写死 900×缩放 ≈ 450，
     * 只有 1.25 屏，敌人一生成就半个身子在画面里，看着像「凭空出现在眼前」。
     *
     * 距离按可视半宽算：
     *   `max(可视半宽×spawnScreens + spawnEdgeMargin, 镜头前瞻补偿, 射程×1.35, 旧兜底)`
     *
     * 再加上两道硬约束：
     *   1. 该方向被世界边界压掉太多 → 掉头从另一侧刷新（掉头后离镜头只会更远）；
     *   2. 世界比一屏还窄 / 主角贴边 → 退到离镜头最远的那个世界端点。
     *
     * @param anchorX    主角站位
     * @param camX       这一刻的镜头中心（开局用 clampCam(heroX)，连战用当前 _camX）
     * @param legacyDist 旧距离兜底（非循环模式按接敌时间推导）
     * @param rangePx    主角射程：一开局不能就在射程内，否则走位没意义
     */
    private _resolveSpawn (
        anchorX: number,
        camX: number,
        legacyDist: number,
        rangePx: number,
    ): SpawnResult {
        const halfW = this._vp ? this._vp.halfW : 360;
        const edge = Math.max(0, BATTLE.spawnEdgeMargin);

        let dir: 1 | -1 = this._roamDir;
        // 镜头已经前移到主角前方时，敌人要再多走这一段才真出屏
        const lookahead = Math.max(0, (camX - anchorX) * dir);
        const outOfSight = halfW + edge + lookahead;

        const dist = Math.max(
            outOfSight,
            halfW * BATTLE.spawnScreens + edge,
            260,
            rangePx * this._gscale * 1.35,
            legacyDist,
        );

        let x = this._clampWorldX(anchorX + dir * dist);
        // 该方向被世界边界压缩得太多：改朝另一侧刷新
        if (Math.abs(x - anchorX) < dist * 0.85) {
            dir = (dir > 0 ? -1 : 1) as 1 | -1;
            x = this._clampWorldX(anchorX + dir * dist);
        }

        // 硬约束：不管上面算出多少，最终必须真的在屏外。
        // 先往同侧推到「刚好出屏」——这样把 spawnScreens 调小时仍可控（刷得近但不出屏内），
        // 只有世界比一屏还窄、推到边界也不够时，才退到离镜头最远的那一端。
        if (Math.abs(x - camX) < halfW + edge * 0.5) {
            const side = x >= camX ? 1 : -1;
            const pushed = this._clampWorldX(camX + side * (halfW + edge));
            if (Math.abs(pushed - camX) >= halfW + edge * 0.5) {
                x = pushed;
            } else {
                const lim = this._worldHalf - 110;
                x = Math.abs(-lim - camX) >= Math.abs(lim - camX) ? -lim : lim;
                // 世界比一屏还窄时无解：先把敌人放远点，同时留个痕迹，
                // 免得后面看到「敌人还是贴脸」却找不到原因
                console.warn(
                    `[战斗] 战场宽度不足（半宽 ${this._worldHalf.toFixed(0)}），`
                    + '无法把敌人刷到屏外，已退到世界端点；可调大 battle 表的 worldWidthScreens',
                );
            }
            dir = (x >= anchorX ? 1 : -1) as 1 | -1;
        }
        return { x, dir };
    }

    /** 给 Fighter 接上 buff 结算回调（瞬时伤害 / 周期跳伤 / 治疗都回到战斗层处理） */
    private _bindBuffs(f: Fighter): Fighter {
        f.onBuffResolve = (owner, inst) => this._resolveBuff(owner, inst);
        return f;
    }

    // ---------------------------------------------------------------- 走位

    /**
     * 漫游一步：沿 _roamDir 持续前进，撞到世界边缘自动掉头
     *
     * 抽出来是为了让「还没有敌人可打」的两段路共用一套走位：
     *   1. 开场接近段（敌人在屏外，走过去触发遭遇）；
     *   2. 击杀后到下一场敌人出现之间 —— 以前这段主角是站着不动的，
     *      观感就是「打完停住 → 等 loading → 像重开了一局」。
     */
    private _roamStep (L: Fighter): void {
        if (!L || !L.canMove) return;
        // 技能 / 受击演出期间不抢动作，演完（回 Idle）自然接上
        if (L.state !== FighterState.Idle && L.state !== FighterState.Move) return;

        const edge = this._worldHalf - 120;
        if ((this._roamDir > 0 && L.x >= edge) || (this._roamDir < 0 && L.x <= -edge)) {
            this._roamDir = (this._roamDir > 0 ? -1 : 1) as 1 | -1;
        }
        // 目标每帧前移：一次给固定点的话走到就停，接不上下一段
        L.walkTo(L.x + this._roamDir * 320, L.moveSpeed);
    }

    /**
     * 走位与遭遇：
     *   1. 敌人未激活 → 主角按 roamDir 漫游，敌人原地站立；
     *   2. 距离 ≤ aggro → 敌人激活，双方各自朝对方走；
     *   3. 各自走到**自己射程**内就停步开打（射程远的先出手）。
     */
    private _tickApproach(L: Fighter, R: Fighter, _dt: number): void {
        if (!L.alive || !R.alive) return;

        // 控制效果：眩晕 / 定身期间不再接受走位指令，已经走起来的立刻停步
        if (!L.canMove) L.stopWalk();
        if (!R.canMove) R.stopWalk();

        const dist = L.distanceTo(R);

        // ---- 敌人激活 ----
        if (!this._enemyActive && dist <= this._aggroDist) {
            this._enemyActive = true;
            this._ui.log(`[ 遭遇 ]  ${R.cfg.name} 发现了你，开始逼近`);
        }

        // ---- 左方（主角） ----
        if (!this._enemyActive) {
            // 还没遭遇：一路向前（走到世界边缘会自己掉头）
            this._roamStep(L);
        } else if (L.canMove && (L.state === FighterState.Idle || L.state === FighterState.Move)) {
            // 停在自己射程的 90% 处：射程远的会更早停步、更早开打
            const stop = L.attackRange * 0.9;
            if (dist > stop) {
                L.walkTo(R.x, L.moveSpeed, stop);
            } else {
                L.stopWalk();
                L.setFacing(R.x >= L.x ? 1 : -1);
            }
        }

        // ---- 右方（敌人）：未激活时原地站立 ----
        if (this._enemyActive && R.canMove && (R.state === FighterState.Idle || R.state === FighterState.Move)) {
            const stop = R.attackRange * 0.9;
            if (dist > stop) {
                R.walkTo(L.x, R.moveSpeed, stop);
            } else {
                R.stopWalk();
                R.setFacing(L.x <= R.x ? -1 : 1);
            }
        }
    }

    // ---------------------------------------------------------------- 攻击

    /**
     * 自动普攻判定
     *
     * ★ 冷却从「动作结束」开始算：出手期间（Attack / Skill）冷却冻结，
     *   动作播完由 onEnd 把冷却置为 BATTLE.attackInterval。
     *   这样两次出手之间必然存在一段完整的待机窗口，玩家点击 / AI 决策
     *   都有机会插进来；否则待机只存在一帧，技能几乎永远放不出来。
     */
    private _tickAutoAttack(attacker: Fighter, target: Fighter, dt: number): void {
        if (!attacker.alive || !target.alive) return;

        // 演出中不推进普攻冷却，等动作结束再起算
        if (attacker.state !== FighterState.Attack && attacker.state !== FighterState.Skill) {
            attacker.cooldown -= dt;
        }
        if (attacker.state !== FighterState.Idle) return;
        // 眩晕期间不能出手（走位也在 _tickApproach 里被拦下）
        if (!attacker.canAct) return;
        if (attacker.cooldown > 0) return;
        if (attacker.distanceTo(target) > attacker.attackRange) return;

        const pool = attacker.cfg.attackPool;
        const anim = pool[Math.floor(Math.random() * pool.length)] ?? pool[0];
        // 用 anim.json 里配的真实时长（美术导出时填的就是骨架原长，逐条与 .json 核对过）。
        // 之前写死 BATTLE.attackTargetTime = 0.65，而各角色普攻是 1.17~2.50 秒，
        // 等于把动画强行加速 1.8~3.9 倍 —— 这就是「x1 看着也比原动画快」的根因。
        const duration = anim.duration > 0 ? anim.duration : BATTLE.attackTargetTime;

        // 冷却不在出手瞬间赋值：被打断时不该白等一段动作时间
        attacker.playAttack(
            anim,
            duration,
            () => this._resolveHit(attacker, target),
            () => {
                attacker.cooldown = BATTLE.attackInterval;
                attacker.playIdle();
            },
        );
    }

    /**
     * 手动释放技能（左方 / 玩家）
     * @param index 技能下标（skill1 → 0）
     * @param seekT 调试跳帧目标（0~1 技能进度），<0 = 不跳帧
     * @param soft  true = 面板「播放」键：技能正在演就只恢复推进，不打断重播
     */
    private _castSkill (index: number, seekT?: number, soft?: boolean): void {
        const L = this._left;
        const R = this._right;
        if (!this._running || this._over || this._paused || !L || !R) return;
        if (!L.alive || !R.alive) return;

        const def = L.cfg.skills[index];
        if (!def) return;

        // 调试模式进场即定格：直接点底部技能栏也必须先解除暂停，
        // 否则 update 走暂停分支、动画不推进，看起来像「点了没反应」
        if (this._probeSandbox && rangeProbe.paused) {
            rangeProbe.paused = false;
            this._ui.setHitboxPaused(false);
        }

        // 软播放（面板「播放」键）：技能已经在这儿演，就只把推进恢复，
        // 不要从头再打一遍——那样每点一次都像卡了一下
        if (soft && this._probeSandbox && L.state === FighterState.Skill) return;

        // 眩晕 / 沉默期间不能放技能
        if (!L.canCast) {
            this._ui.log(`[ 提示 ]  ${L.cfg.name} 被控制中，无法释放 ${def.name}`);
            return;
        }
        // 调试模式整套跳过冷却 / 能量 / 距离检查：
        // 站位是固定的、冷却每帧清零、能量每帧回满，这几项只会挡住连续播放
        if (!this._probeSandbox) {
            if (this._leftCd[index] > 0) return;
            if (L.energy < def.energyCost) {
                this._ui.log(`[ 提示 ]  能量不足，${def.name} 需要 ${def.energyCost}`);
                return;
            }
            if (L.distanceTo(R) > L.rangeOf(def)) {
                this._ui.log(`[ 提示 ]  距离过远，${def.name} 需要靠近一些`);
                return;
            }
        }

        // 受击硬直中不改动作，排队到硬直结束再放（见 _tickPendingSkill）
        if (L.state === FighterState.Hurt) {
            this._pendingSkill = index;
            this._pendingSkillTime = 0.6;
            return;
        }

        // 调试模式记住选中项：连播与跳帧都以它为准，不用再回头去问 UI
        if (this._probeSandbox) this._probeSkill = index;
        this._seekTo = (this._probeSandbox && typeof seekT === 'number'
            && Number.isFinite(seekT) && seekT >= 0 && seekT <= 1) ? seekT : -1;
        this._seekTime = 0;

        // 普攻动作进行中允许直接打断：玩家点了就该立刻出手，
        // 代价是这一次普攻不再结算（_runTimed 会覆盖掉它的命中回调）
        this._executeSkill(L, R, index, this._leftCd);
    }

    /**
     * 消化排队的技能请求
     *
     * 每帧在普攻判定之前调用：角色刚回到待机的那一帧就把技能放出去，
     * 否则同一帧的普攻会立刻抢占动作，排队永远等不到 Idle。
     */
    private _tickPendingSkill (dt: number): void {
        if (this._pendingSkill < 0) return;

        const L = this._left;
        const R = this._right;
        if (!L || !R || !this._running || this._over || this._paused) {
            this._pendingSkill = -1;
            return;
        }

        this._pendingSkillTime -= dt;
        if (this._pendingSkillTime <= 0 || !L.alive || !R.alive) {
            this._pendingSkill = -1;
            return;
        }
        if (L.state !== FighterState.Idle) return;

        const index = this._pendingSkill;
        this._pendingSkill = -1;

        // 排队期间状态可能变了（能量被扣、目标走远），执行前再核一次；
        // 调试模式下这几项恒为「满足」，不核——否则会被自己刚写进去的冷却挡住
        const def = L.cfg.skills[index];
        if (!def) return;
        if (!L.canCast) return;
        if (!this._probeSandbox) {
            if (this._leftCd[index] > 0) return;
            if (L.energy < def.energyCost) return;
            if (L.distanceTo(R) > L.rangeOf(def)) return;
        }
        if (this._probeSandbox) this._probeSkill = index;

        this._executeSkill(L, R, index, this._leftCd);
    }

    /**
     * 统一的技能执行流程（玩家与 AI 共用）
     * @param silent true = 不写日志（调试连播时每几秒一条会把日志刷满）
     */
    private _executeSkill(
        caster: Fighter,
        target: Fighter,
        index: number,
        cds: number[],
        silent = false,
    ): void {
        const def = caster.cfg.skills[index];
        if (!def) return;

        caster.setFacing(target.x >= caster.x ? 1 : -1);
        // 调试模式不扣能量、不写冷却：木桩场里这两项没有意义，
        // 扣了还得靠 _holdProbeHero 每帧回补，反而容易出现一帧的闪红
        if (!this._probeSandbox) {
            caster.energy = Math.max(0, caster.energy - def.energyCost);
            cds[index] = def.cooldown;
            if (caster === this._left) this._ui.setEnergy(caster.energy);
        }

        // 扫射段要在动画开播前登记：区间本身由 hitBegin 事件给，但登记得早一帧，
        // 否则动作第一帧的判定会被漏掉
        this._registerSweeps(caster, def);

        // 真正播哪个动画由 def.animation 决定，见 skill.json
        caster.playSkill(
            def,
            (hitIndex) => this._resolveSkillHit(caster, target, def, hitIndex),
            () => caster.playIdle(),
        );

        if (silent) return;

        // 打击点提示：走帧事件的只报段数；走静态时间的报秒数，方便对着动画核 at 的值
        const hitInfo = def.hitByEvent
            ? `打击点 ${def.hits.length} 段（随 Spine 帧事件）`
            : (def.duration > 0
                ? `打击点 ${def.hits.map((h) => `${(h.at * def.duration).toFixed(2)}s`).join(' / ')}`
                : '');
        this._ui.log(
            `[ ${caster === this._left ? '技能' : '敌方技能'} ]  ${caster.cfg.name} · ${def.name}`
            + (hitInfo ? `  ${hitInfo}` : ''),
        );
    }

    /**
     * 登记本次技能里的扫射段
     *
     * 只有 kind = sweep 的段需要逐帧求交，instant 段仍然「到点结算一次」。
     * 同一施法者连放技能时，上一招残留的区间先作废 —— 否则旧射线的
     * 已命中集合会被带进新技能，表现为「新技能一放就跳过某些目标」。
     */
    private _registerSweeps (caster: Fighter, def: SkillDef): void {
        this._dropSweepsOf(caster);
        for (let i = 0; i < def.hits.length; i++) {
            const hit = def.hits[i];
            if (hit.kind !== 'sweep') continue;
            this._sweeps.push({
                caster,
                def,
                hitIndex: i,
                hit,
                hitSet: new Set<Fighter>(),
                lastAt: new Map<Fighter, number>(),
                done: false,
                warnedNoWindow: false,
                warnedEmpty: false,
            });
        }
    }

    private _dropSweepsOf (caster: Fighter): void {
        if (this._sweeps.length === 0) return;
        this._sweeps = this._sweeps.filter((s) => s.caster !== caster);
    }

    /**
     * 推进所有扫射判定
     *
     * 每帧只做三件事：算进度 → 求交 → 结算。
     * ★ 进度用**动作播放时间**而不是独立计时器，所以变速 / 暂停 / 原速校正时
     *   射线前端自动跟着动画走，不会出现「动画停了射线还在扫」。
     */
    private _tickSweeps (_dt: number): void {
        if (this._sweeps.length === 0) return;

        for (const s of this._sweeps) {
            if (s.done) continue;
            const caster = s.caster;
            // 动作被打断（受击 / 走位 / 死亡）或已经换招：区间立即作废，
            // 这就是「除被打断外不要戛然而止」里被打断的那一半
            if (!caster || !caster.node || !caster.node.isValid
                || caster.state !== FighterState.Skill) {
                s.done = true;
                continue;
            }

            const win = caster.hitWindowOf(s.hitIndex);
            if (!win) {
                if (!s.warnedNoWindow) {
                    s.warnedNoWindow = true;
                    this._ui.log(
                        `  [ 打击点 ]  ${s.def.name} 第${s.hitIndex + 1}段是 sweep，但拿不到判定区间`
                        + '（骨架缺 hitBegin/hitEnd，配置也没填 begin/end），这一段不结算',
                    );
                }
                continue;
            }

            const t = caster.actionTime;
            if (t < win.begin) continue;

            const span = Math.max(0.001, win.end - win.begin);
            const progress = clamp((t - win.begin) / span, 0, 1);
            this._sweepStrike(s, progress, t);

            if (progress >= 1) {
                s.done = true;
                // 落空是正常结果（敌人跑出射程了），但要留痕 —— 否则策划会以为技能没生效
                if (!s.warnedEmpty && s.hitSet.size === 0 && s.lastAt.size === 0) {
                    s.warnedEmpty = true;
                    this._ui.log(
                        `  [ 打击点 ]  ${s.def.name} 第${s.hitIndex + 1}段扫射落空：`
                        + '射线走完全程没有覆盖到任何目标',
                    );
                }
            }
        }

        if (this._sweeps.some((s) => s.done)) {
            this._sweeps = this._sweeps.filter((s) => !s.done);
        }
    }

    /**
     * 一次扫射求交：把「从施法者沿朝向推进到 front 的窄带」和场上单位比对
     *
     * 判据只用横向距离（横版 2D，双方都在同一条地面线上）：
     *   dx = (目标x − 施法者x) × 朝向     // 目标在正前方多少
     *   命中 ⟺ −half ≤ dx ≤ front + half
     * 上界是「射线前端已经推过去」：只要前端越过目标就成立，所以掉帧也不会漏；
     * 下界容许贴身甚至略偏后，避免敌人贴脸时反而打不着。
     */
    private _sweepStrike (s: SweepState, progress: number, t: number): void {
        const caster = s.caster;
        const hit = s.hit;
        const dir = caster.facing;
        const length = hit.length > 0 ? hit.length * this._gscale : caster.rangeOf(s.def);
        const half = (hit.width > 0 ? hit.width * this._gscale : HIT_DEFAULT_WIDTH * this._gscale) * 0.5;
        const front = Math.max(0, length * progress);

        for (const unit of this._aliveUnits()) {
            if (unit === caster) continue;
            if (s.hitSet.has(unit)) continue;

            const dx = (unit.x - caster.x) * dir;
            if (dx < -half || dx > front + half) continue;

            if (hit.targetPolicy === 'repeat') {
                const gap = Math.max(0.02, hit.interval);
                const last = s.lastAt.get(unit);
                if (last !== undefined && t - last < gap) continue;
                s.lastAt.set(unit, t);
            } else {
                s.hitSet.add(unit);
            }

            this._resolveSkillHit(caster, unit, s.def, s.hitIndex);
        }
    }

    /** 场上还活着的单位（当前 1v1 是两人，接口按多目标写，将来加小怪不用改这里） */
    private _aliveUnits (): Fighter[] {
        const out: Fighter[] = [];
        if (this._left && this._left.alive) out.push(this._left);
        if (this._right && this._right.alive) out.push(this._right);
        return out;
    }

    /**
     * 技能命中结算：把这一段打击点的 effects 逐个施加成 buff
     *
     * 这一层只做三件事：找到 buff 定义、按概率判定、决定挂给谁。
     * 伤害 / 治疗 / 控制 / 位移全部由 buff 自己带（见 buff.json）。
     */
    private _resolveSkillHit(
        caster: Fighter,
        target: Fighter,
        def: SkillDef,
        hitIndex: number,
    ): void {
        if (this._over) return;

        const hit = def.hits[hitIndex];
        if (!hit) return;

        if (hit.shake > 0) this._shake = Math.max(this._shake, hit.shake);

        const seg = def.hits.length > 1 ? `第${hitIndex + 1}段 ` : '';

        for (const ref of hit.effects) {
            const buff = BUFFS.get(ref.buff);
            if (!buff) {
                this._ui.log(`  [ 配置 ]  ${def.name} 引用了不存在的 buff "${ref.buff}"`);
                continue;
            }
            // 概率判定：没中就只在日志里留一行，方便调「30% 眩晕」这类效果
            if (ref.chance < 1 && Math.random() > ref.chance) {
                this._ui.log(`  ${def.name} ${seg}${buff.name} 未触发`);
                continue;
            }
            const recv = buff.target === 'self' ? caster : target;
            if (!recv || !recv.alive) continue;
            recv.applyBuff(buff, caster.atk, ref.stacks, ref.value);
        }
    }

    /**
     * buff 结算（瞬时伤害 / 周期跳伤 / 治疗都走这里）
     *
     * Fighter 只负责「该结算了」，扣血、飘字、判胜负都在战斗层，
     * 所以 buff 可以随便跳，不需要知道战斗流程。
     */
    private _resolveBuff(owner: Fighter, inst: BuffInstance): void {
        if (this._over || !owner.alive) return;

        const source = owner === this._left ? this._right : this._left;
        const value = Math.round(inst.value);
        if (value === 0) return;

        const color = hex(inst.def.color);
        const pos = new Vec3(owner.x, owner.headY - 30, 0);
        const srcName = source ? source.cfg.name : '';
        // 瞬时（duration=0）走完整的命中反馈，持续效果只跳数字
        const instant = inst.def.duration <= 0;

        // ---- 治疗 / 增益 ----
        if (value > 0) {
            const heal = Math.max(1, value);
            owner.hp = Math.min(owner.cfg.maxHp, owner.hp + heal);
            owner.syncBar();
            this._ui.float(pos, `+${heal}`, color, true);
            this._ui.log(
                instant
                    ? `  ${owner.cfg.name} 回复 ${heal} 生命`
                    : `  ${owner.cfg.name} 的 ${inst.def.name} 回复 ${heal} 生命`,
            );
            return;
        }

        // ---- 伤害 ----
        let dmg = -value;
        // 只有瞬时伤害吃防御减伤、浮动与暴击；dot 每跳固定，否则会被防御削成 1
        let crit = false;
        if (instant) {
            dmg = dmg * this._rand(0.92, 1.08) - owner.def * BATTLE.defenseFactor;
            crit = !!source && Math.random() < source.critRate;
            if (crit) dmg *= BATTLE.critMul;
        }
        dmg = Math.max(1, Math.round(dmg));

        owner.hp = Math.max(0, owner.hp - dmg);
        owner.syncBar();
        this._ui.float(pos, `-${dmg}`, crit ? hex('#ff8a3d') : color, crit);

        // 瞬时伤害才有受击表现与能量回复；dot 只跳数字，避免一直抽搐
        if (instant) {
            owner.playHurt();
            // 受击回能；出手方回能统一放在普攻 _resolveHit 里，
            // 否则多段技能一次能回上百能量，技能会滚雪球
            owner.energy = Math.min(BATTLE.energyMax, owner.energy + BATTLE.energyPerHurt);
            if (owner === this._left) this._ui.setEnergy(owner.energy);
        }

        this._ui.log(
            instant
                ? `  ${srcName} ${crit ? '暴击 ' : ''}命中 ${owner.cfg.name}，造成 ${dmg} 伤害`
                : `  ${owner.cfg.name} 受到 ${inst.def.name} ${dmg} 伤害`,
        );

        if (!owner.alive) {
            const winner = owner === this._left ? this._right : this._left;
            if (winner && winner.alive) this._finish(winner, owner);
        }
    }

    private _tickCooldowns(cds: number[], dt: number): void {
        for (let i = 0; i < cds.length; i++) {
            if (cds[i] > 0) cds[i] = Math.max(0, cds[i] - dt);
        }
    }

    /**
     * AI 决策：冷却、能量与射程都满足时，优先释放消耗最高的技能
     *
     * @param cds 该角色自己的技能冷却数组（左方 _leftCd / 右方 _rightCd）
     * @param isLeft 左方是「自动技能」按钮驱动的，反应比敌方 AI 快一点
     */
    private _tickAiSkill (
        caster: Fighter,
        target: Fighter,
        dt: number,
        cds: number[],
        isLeft = false,
    ): void {
        if (!caster.alive || !target.alive) return;
        if (caster.state !== FighterState.Idle) return;
        if (!caster.canCast) return;
        if (caster.cfg.skills.length === 0) return;

        if (isLeft) {
            // 自动模式几乎是「能放就放」：待机窗口只有 0.15s，节流值必须小于它
            this._aiThinkL -= dt;
            if (this._aiThinkL > 0) return;
            this._aiThinkL = 0.05;
        } else {
            this._aiThink -= dt;
            if (this._aiThink > 0) return;
            this._aiThink = 0.5;
        }

        const dist = caster.distanceTo(target);
        let best = -1;
        for (let i = 0; i < caster.cfg.skills.length; i++) {
            const s = caster.cfg.skills[i];
            if (cds[i] > 0 || caster.energy < s.energyCost) continue;
            if (dist > caster.rangeOf(s)) continue;
            if (best < 0 || s.energyCost > caster.cfg.skills[best].energyCost) best = i;
        }
        if (best < 0) return;
        this._executeSkill(caster, target, best, cds);
    }

    /**
     * 刷新左方技能栏
     *
     * 可用 = 存活 + 冷却好 + 能量够 + 距离够。
     * ★ 这里不再要求「待机状态」：普攻动作期间点击会被排队（见 _castSkill），
     *   如果按待机态置灰，按钮在绝大部分时间里都是灰的，看起来像点不动。
     */
    private _refreshSkillBar(fighter: Fighter, interactive: boolean): void {
        if (!fighter) return;
        const target = this._right;
        const states = fighter.cfg.skills.map((s, i) => ({
            usable: interactive
                && fighter.alive
                && fighter.canCast
                && this._leftCd[i] <= 0
                && fighter.energy >= s.energyCost
                && !!target
                && fighter.distanceTo(target) <= fighter.rangeOf(s),
            cooldown: this._leftCd[i] ?? 0,
            enoughEnergy: fighter.energy >= s.energyCost,
        }));
        this._ui.updateSkills(states);
    }

    /** 结算一次普通攻击命中（技能的结算走 _resolveSkillHit / _resolveBuff） */
    private _resolveHit(attacker: Fighter, target: Fighter): void {
        if (!target.alive || this._over) return;

        const crit = Math.random() < attacker.critRate;
        let dmg = attacker.atk * this._rand(0.92, 1.08) - target.def * BATTLE.defenseFactor;
        if (crit) dmg *= BATTLE.critMul;
        dmg = Math.max(1, Math.round(dmg));

        target.hp = Math.max(0, target.hp - dmg);
        target.playHurt();
        target.syncBar();

        attacker.energy = Math.min(BATTLE.energyMax, attacker.energy + BATTLE.energyPerAttack);
        target.energy = Math.min(BATTLE.energyMax, target.energy + BATTLE.energyPerHurt);

        // ---- UI 反馈 ----
        this._ui.setEnergy(this._left ? this._left.energy : 0);

        this._ui.float(
            new Vec3(target.x, target.headY - 30, 0),
            `-${dmg}`,
            crit ? hex('#ff8a3d') : hex('#ffffff'),
            crit,
        );
        this._ui.log(
            crit
                ? `  ${attacker.cfg.name} 暴击 ${target.cfg.name}，造成 ${dmg} 伤害`
                : `  ${attacker.cfg.name} 攻击 ${target.cfg.name}，造成 ${dmg} 伤害`,
        );

        this._shake = Math.max(this._shake, crit ? BATTLE.attackCritShake : BATTLE.attackShake);

        if (!target.alive) this._finish(attacker, target);
    }

    // ---------------------------------------------------------------- 结束与循环

    private _finish(winner: Fighter, loser: Fighter): void {
        if (this._over) return;
        this._over = true;
        // 结束时双方都停步，避免主角带着 walkTarget 继续走出画面
        this._left?.stopWalk();
        this._right?.stopWalk();
        loser.die();
        loser.syncBar();

        const heroWon = winner === this._left;

        if (this._loopMode && heroWon) {
            // ---- 循环模式：不弹窗，等这一招演完再换敌续战 ----
            this._killStreak++;
            this._ui.setStreak(this._killStreak);
            this._ui.log(`[ 击杀 ]  ${loser.cfg.name} 倒下 · 连胜 ${this._killStreak}`);
            // ★ 现在就把下一场的资源拉起来：收尾要等技能演完（≥1s，多段技能 2~4s），
            //   这点时间够加载完，换场时就不必停下来等 loading
            this._prefetchNextEnemy();
            this._beginSettle('nextRound', winner);
            return;
        }

        if (this._loopMode && !heroWon) {
            this._ui.log(`[ 结束 ]  连胜 ${this._killStreak} 场`);
            this._ui.showResult(
                '挑战结束',
                `连胜 ${this._killStreak} 场 · 被 ${winner.cfg.name} 击败`,
                hex('#ff6b6b'),
            );
            this._beginSettle('stop', winner);
            return;
        }

        this._ui.log(`[ 结束 ]  ${winner.cfg.name} 击败 ${loser.cfg.name}`);
        this._ui.showResult(
            heroWon ? '战斗胜利' : '战斗失败',
            `${winner.cfg.name} 击败了 ${loser.cfg.name}`,
            heroWon ? hex('#5fd08a') : hex('#ff6b6b'),
        );
        this._beginSettle('stop', winner);
    }

    /**
     * 登记收尾待办：等击杀方当前动作演完再执行（见 _tickSettle）
     *
     * 击杀常发生在多段技能的第 2、3 段，此时这一招按骨架原速还有两三秒。
     * 以前是 `scheduleOnce(loopNextDelay)`：到点强切待机 + 删掉尸体，
     * 玩家看到的就是「一刀没挥完，敌人凭空消失」。
     */
    private _beginSettle (kind: 'nextRound' | 'stop', winner: Fighter): void {
        this._settleKind = kind;
        this._settleWait = 0;
        this._settleActor = winner;
    }

    /**
     * 收尾推进：等击杀方把这一招演完，再换敌 / 停战斗
     *
     * - 时间走 sdt（与动作同一个时间轴），全局倍速下等待等比缩短；
     * - 被打断 / 受击会缩短剩余时间，于是收尾自然更快；
     * - 最短也要停 loopNextDelay / 0.8s，让人看清「打死了」这一下；
     * - 万一动作卡死（配置异常），8 秒上限强制收尾，避免永远停在 _over。
     */
    private _tickSettle (sdt: number): void {
        if (!this._settleKind) return;
        this._settleWait += sdt;

        const minWait = this._settleKind === 'nextRound' ? BATTLE.loopNextDelay : 0.8;
        if (this._settleWait < minWait) return;

        const actor = this._settleActor;
        const remain = actor ? actor.actionRemain : 0;
        if (remain > 0.08 && this._settleWait < 8) return;

        const kind = this._settleKind;
        this._settleKind = '';
        this._settleActor = null;
        if (kind === 'nextRound') {
            void this._nextRound();
            return;
        }
        this._running = false;
    }

    /**
     * 预加载下一场的敌人（击杀那一帧就动手）
     *
     * 换场最掉价的不是「换个人」，而是中间那段「主角站着 + 屏幕写着 下一场…」。
     * 收尾本来就要等技能演完，这里把这几十毫秒到几秒的空转用来加载资源，
     * `_nextRound` 于是能同步换人。加载失败也不影响流程，换场时会再试一次。
     */
    private _prefetchNextEnemy (): void {
        if (!this._loopMode) return;

        const id = this._resolveEnemyId(this._leftId, this._rightId);
        const cfg = findCharacter(id);
        if (!cfg) return;

        // random 敌人：抽签结果在这里固定下来，否则换场时再抽一次可能换人
        this._nextEnemyId = id;
        this._nextEnemyPath = cfg.bundlePath;
        this._nextEnemyData = null;

        void SpineLoader.load(cfg.bundlePath)
            .then((d) => {
                // 期间玩家可能重开 / 换阵容，过期的结果直接丢掉
                if (!this.isValid || this._nextEnemyPath !== cfg.bundlePath) return;
                this._nextEnemyData = d;
            })
            .catch((e) => {
                console.warn('[战斗] 下一场敌人预加载失败，换场时会再试一次：', e);
            });
    }

    /** 连续作战：主角回血 → 沿原方向刷新下一个敌人 → 继续推进（全程不停步） */
    private async _nextRound (): Promise<void> {
        const L = this._left;
        if (!L || !this.isValid) return;

        // 送走上一场的敌人：die() 已让它后仰躺平、压到半透明，
        // 这里接着淡到 0 再销毁（直接 destroy 会「啪」一下消失，和倒地演出接不上）
        if (this._right) {
            this._right.fadeOutAndDestroy(0.35);
            this._right = null;
        }

        // ★ _over 先留着：万一预加载没赶上、这里要走 await，主循环仍会跑 _roamStep，
        //   主角继续往前走而不是站着等资源；真正换人前再放开。
        this._enemyActive = false;
        this._ui.hideResult();

        // 主角恢复
        L.resetHp(BATTLE.loopHealRatio);
        L.syncBar();
        // 正常路径已经等到这一招演完才进来，这里只是兜底 —— 但绝不能在动作演到一半时强切，
        // 那正是「技能戛然而止」的来源；同理，正在走的时候切待机会把走路打断
        if (L.actionRemain <= 0 && L.state !== FighterState.Move) L.playIdle();
        this._ui.setEnergy(L.energy);

        // 连续作战：沿用上一次的推进方向，一路打过去。
        // 以前这里随机转身，主角会在场景里来回折返、看着像「换了个地方重新开始」；
        // 真走到世界边缘时会由下面的刷怪逻辑自动掉头。
        L.setFacing(this._roamDir);

        // 敌人：优先用击杀瞬间预加载好的那一份，正常路径不会走到 await
        const enemyId = this._nextEnemyId || this._resolveEnemyId(this._leftId, this._rightId);
        const rightCfg = findCharacter(enemyId);
        let data: sp.SkeletonData | null =
            this._nextEnemyPath === rightCfg.bundlePath ? this._nextEnemyData : null;

        this._nextEnemyId = '';
        this._nextEnemyPath = '';
        this._nextEnemyData = null;

        if (!data || !data.isValid) {
            this._ui.setLoading('下一场…');
            try {
                data = await SpineLoader.load(rightCfg.bundlePath);
            } catch (e: any) {
                this._ui.setLoading(`敌人资源加载失败：${e && e.message ? e.message : e}`);
                return;
            }
            if (!this.isValid || !this._left) return;
            this._ui.setLoading('');
        }

        GameConfig.validateAgainstSkeleton(rightCfg.id, data);
        // 资源到手、马上要换人：这时才放开 _over（见上面的说明）
        this._over = false;

        // 上一场的敌人已销毁，把它的资源从缓存里释放掉
        SpineLoader.releaseExcept([L.cfg.bundlePath, rightCfg.bundlePath]);

        // 新敌人在主角行进方向的前方、且刷在**屏外**（走两步才看得见，不会凭空冒出来）
        const spawn = this._resolveSpawn(
            L.x,
            this._camX,
            BATTLE.spawnDistance * this._gscale,
            L.cfg.attackRange,
        );
        const dir: 1 | -1 = spawn.dir;
        const enemyX = spawn.x;
        this._aggroDist = Math.abs(enemyX - L.x) * BATTLE.aggroRatio;

        if (this._roamDir !== dir) {
            this._roamDir = dir;
            L.setFacing(dir);
        }

        this._right = this._bindBuffs(
            new Fighter(this._stage, rightCfg, data, dir > 0 ? -1 : 1, this._groundY, this._gscale),
        );
        this._right.placeAt(enemyX);
        this._right.setFacing(enemyX >= L.x ? -1 : 1);
        this._right.syncBar();
        this._right.cooldown = this._rand(BATTLE.firstDelayMin, BATTLE.firstDelayMax);

        const floatIdx = this._floatLayer.getSiblingIndex();
        this._right.node.setSiblingIndex(Math.max(0, floatIdx - 1));

        this._rightCd = new Array(rightCfg.skills.length).fill(0);
        this._aiThink = 1.0;

        this._ui.setFighters(this._leftId, enemyId);
        this._ui.log(`[ 第 ${this._killStreak + 1} 场 ]  ${rightCfg.name} 出现了`);
    }

    /** 循环开关（战斗中也能切） */
    private _toggleLoop(on: boolean): void {
        this._loopMode = on;
        this._ui.setLoopToggle(on);
        this._ui.setStreak(on ? this._killStreak : -1);
        this._ui.log(`[ 循环 ]  ${on ? '已开启，击杀后自动续战' : '已关闭，结束后弹窗'}`);
    }

    // ---------------------------------------------------------------- 辅助

    private _clearFighters(): void {
        // 扫射判定持有 Fighter 引用：人不在了必须一起清，
        // 否则下一帧会拿一个已销毁的对象去算距离
        this._sweeps.length = 0;
        if (this._left) {
            this._left.destroy();
            this._left = null;
        }
        if (this._right) {
            this._right.destroy();
            this._right = null;
        }
        // 换场那一刻正在淡出的上一场敌人已经不归 _left/_right 管了，
        // 重开 / 换角色时也要一起收掉，别让尸体飘进新一局
        if (this._stage && this._stage.isValid) {
            for (const n of [...this._stage.children]) {
                if (n && n.isValid && n.name.startsWith('Fighter_')) n.destroy();
            }
        }
    }

    private _getSpeed(): number {
        return BATTLE.speedOptions[this._speedIndex] ?? 1;
    }

    private _cycleSpeed(): void {
        this._speedIndex = (this._speedIndex + 1) % BATTLE.speedOptions.length;
        this._ui.setSpeedLabel(this._getSpeed());
        this._ui.log(`[ 设置 ]  战斗速度 x${this._getSpeed()}`);
    }

    private _rand(min: number, max: number): number {
        return min + Math.random() * (max - min);
    }
}

// 供外部按 id 查找角色（保持与原导出一致）
export type { CharacterConfig };
