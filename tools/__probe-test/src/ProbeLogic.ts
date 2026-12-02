// 自动生成，请勿手改（见 gen-probe-logic.js）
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

private _beginSettle (kind: 'nextRound' | 'stop', winner: Fighter): void {
        this._settleKind = kind;
        this._settleWait = 0;
        this._settleActor = winner;
    }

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

private _tickProbeLoop (L: Fighter): void {
        // 沙盒守卫写在方法内部：调用点放错也不会让模拟战斗变成自动连播
        if (!this._probeSandbox || !rangeProbe.loopPlay || this._seekTo >= 0) return;
        if (this._probeSkill < 0 || L.state !== FighterState.Idle) return;
        const R = this._right;
        if (!R) return;
        this._executeSkill(L, R, this._probeSkill, this._leftCd, true);
    }
}
