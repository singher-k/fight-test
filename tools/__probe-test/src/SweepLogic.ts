// 自动生成，请勿手改（见 gen-sweep-logic.js）
const HIT_DEFAULT_WIDTH = 80;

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

private _aliveUnits (): Fighter[] {
        const out: Fighter[] = [];
        if (this._left && this._left.alive) out.push(this._left);
        if (this._right && this._right.alive) out.push(this._right);
        return out;
    }
}

/** 判定区间取值：事件优先、配置兜底 */
export class WindowLogic {
    public _endAt = 0;
    public _hitKinds: HitKind[] = [];
    public _winBeginAt: number[] = [];
    public _winEndAt: number[] = [];
    public _winBeginRatio: number[] = [];
    public _winEndRatio: number[] = [];

public hitWindowOf (index: number): { begin: number; end: number } | null {
        if (index < 0 || index >= this._hitKinds.length) return null;
        if (this._hitKinds[index] !== 'sweep') return null;

        const b = this._winBeginAt[index];
        const e = this._winEndAt[index];
        if (b >= 0 && e > b) return { begin: b, end: e };

        const rb = this._winBeginRatio[index];
        const re = this._winEndRatio[index];
        if (this._endAt > 0 && Number.isFinite(rb) && Number.isFinite(re) && re > rb) {
            return { begin: this._endAt * rb, end: this._endAt * re };
        }
        return null;
    }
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

private _flushMissingHits (): void {
        const cb = this._onHit;
        if (!cb) return;
        const n = this._hitAts.length;
        let missingInstant = 0;
        let missingSweep = 0;
        for (let i = 0; i < n; i++) {
            if (this._hitFired[i]) continue;
            if (this._hitKinds[i] === 'sweep') missingSweep += 1;
            else missingInstant += 1;
        }

        if (missingSweep > 0) {
            FlushLogic._warnEventMiss(this.cfg.id, this._pendingName, missingSweep, n, 'sweep');
        }
        if (missingInstant <= 0) return;
        if (missingInstant > 1) {
            FlushLogic._warnEventMiss(this.cfg.id, this._pendingName, missingInstant, n, 'instant');
        }
        for (let i = 0; i < n; i++) {
            if (this._hitFired[i] || this._hitKinds[i] === 'sweep') continue;
            this._hitFired[i] = true;
            cb(i);
        }
    }
}

export { HIT_DEFAULT_WIDTH, FighterState };
