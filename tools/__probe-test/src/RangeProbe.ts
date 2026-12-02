import { input, Input, KeyCode } from 'cc';

/** 一个 hitbox 关键帧：技能时间轴上的某时刻，框的位置与尺寸 */
export interface HitboxKey {
    /** 时刻（0~1，相对技能动画进度） */
    t: number;
    /** 框中心相对角色的横向偏移（世界坐标，朝前为正） */
    ox: number;
    /** 框中心相对角色脚底的纵向偏移 */
    oy: number;
    /** 框宽（世界坐标） */
    w: number;
    /** 框高 */
    h: number;
}

/** 一组关键帧构成的轨迹（一个技能一条） */
export interface HitboxTrack {
    charId: string;
    anim: string;
    keys: HitboxKey[];
}

/** 插值后的当前框 */
export interface HitboxFrame {
    ox: number;
    oy: number;
    w: number;
    h: number;
}

/** 默认框：身前 80，宽 120，高 100，脚底上方 60 */
export function defaultKey (t = 0): HitboxKey {
    return { t, ox: 80, oy: 60, w: 120, h: 100 };
}

/**
 * 技能 hitbox 关键帧轨迹标定器
 *
 * 设计原则（用户 2026-11-30 拍板）：
 *   1. **不认骨**：特效与角色做在一起，框由策划对着特效调，不从骨架数据反推；
 *   2. **关键帧 + 插值**：近战是 1 个静态帧，远程移动特效是多个帧沿时间轴插值；
 *   3. **暂停标定**：点面板「暂停」定格动画，滑块调框，避免移动特效干扰；
 *   4. **只读业务**：采样/标定全程不改角色状态、不改配置，切回「模拟战斗」后行为与未接入一致。
 *
 * 数据形态：`charId|anim` → HitboxTrack。运行时按当前动画进度插值出框，
 * 供 RangeOverlay 画框、供后续 hitbox 判定层消费。
 */
export class RangeProbe {
    /** 诊断模式开关（右上角「技能调试」唯一入口） */
    public enabled = false;
    /** 暂停标定（空格）：暂停时动画定格，滑块调框 */
    public paused = false;
    /**
     * 连播：调试模式下技能播完自动重播「选中项」
     *
     * 默认开——调试时基本都在盯着同一个技能反复看，省得每次去点「播放」。
     * 暂停时 update 走定格分支，连播不会把画面推走，所以开着也不会影响调框。
     */
    public loopPlay = true;

    private readonly _tracks = new Map<string, HitboxTrack>();
    /** 当前正在标定的轨迹（打开面板时指向某技能） */
    private _editing: HitboxTrack | null = null;
    private _editingKeyIndex = 0;
    /** 最近插值出的框，供可视化消费 */
    private _current: HitboxFrame | null = null;

    // ---- 编辑入口 ----

    /** 开始标定某技能的轨迹（不存在则创建，含一个默认关键帧） */
    public edit (charId: string, anim: string): HitboxTrack {
        const key = `${charId}|${anim}`;
        const prev = this._editing;
        let track = this._tracks.get(key);
        if (!track) {
            track = { charId, anim, keys: [defaultKey(0)] };
            this._tracks.set(key, track);
        } else if (track.keys.some((k) => !RangeProbe.keyFinite(k))) {
            // 自愈：旧版本被 NaN 污染过的轨迹，打开时重置为默认值，
            // 否则面板会一直显示 NaN、用户没有任何办法恢复。
            track.keys = track.keys.map((k, i) => ({
                t: RangeProbe.finite(k.t, i * 0.25),
                ox: RangeProbe.finite(k.ox, 80),
                oy: RangeProbe.finite(k.oy, 60),
                w: RangeProbe.finite(k.w, 120),
                h: RangeProbe.finite(k.h, 100),
            }));
        }
        this._editing = track;
        // ★ 只有真的换到另一条轨迹时才回到第 0 帧。
        //   面板每次 _refresh 都会调 edit()，无条件归零会让「点第 N 帧」
        //   在下一步立刻跳回第 0 帧（选中态与跳帧目标全错）。
        if (prev !== track) this._editingKeyIndex = 0;
        this._editingKeyIndex = Math.max(0,
            Math.min(this._editingKeyIndex, track.keys.length - 1));
        return track;
    }

    public get editing (): HitboxTrack | null {
        return this._editing;
    }

    public get editingKey (): HitboxKey | null {
        return this._editing ? this._editing.keys[this._editingKeyIndex] || null : null;
    }

    public get editingKeyIndex (): number {
        return this._editingKeyIndex;
    }

    public selectKey (index: number): void {
        if (!this._editing) return;
        this._editingKeyIndex = Math.max(0, Math.min(this._editing.keys.length - 1, index));
    }

    public setKeyField (field: keyof HitboxKey, value: number): void {
        const k = this.editingKey;
        // ★ 触摸坐标偶发非有限值时，脏值会污染整张表且面板再也恢复不了；
        //   数据层做最后一道闸，UI 层的校验不是唯一防线。
        if (!k || !Number.isFinite(value)) return;
        k[field] = value;
        if (field === 't') {
            // 保持时间轴有序，避免插值出回退
            this._editing!.keys.sort((a, b) => a.t - b.t);
        }
    }

    public addKey (): HitboxKey | null {
        if (!this._editing) return null;
        const keys = this._editing.keys;
        const last = keys[keys.length - 1];
        const k = defaultKey(Math.min(1, (last ? last.t : 0) + 0.25));
        keys.push(k);
        keys.sort((a, b) => a.t - b.t);
        this._editingKeyIndex = keys.indexOf(k);
        return k;
    }

    public removeKey (): void {
        if (!this._editing || this._editing.keys.length <= 1) return;
        this._editing.keys.splice(this._editingKeyIndex, 1);
        this._editingKeyIndex = Math.min(this._editingKeyIndex, this._editing.keys.length - 1);
    }

    // ---- 运行时插值 ----

    /**
     * 按动画进度求当前框：在相邻关键帧之间线性插值
     * @param progress 0~1 的技能动画进度
     */
    public frameAt (track: HitboxTrack, progress: number): HitboxFrame {
        const keys = track.keys;
        if (keys.length === 0) return { ox: 0, oy: 0, w: 0, h: 0 };
        const t = Math.max(0, Math.min(1, progress));
        if (keys.length === 1) {
            const k = keys[0];
            return {
                ox: RangeProbe.finite(k.ox, 80),
                oy: RangeProbe.finite(k.oy, 60),
                w: RangeProbe.finite(k.w, 120),
                h: RangeProbe.finite(k.h, 100),
            };
        }
        let i = 0;
        while (i < keys.length - 1 && keys[i + 1].t < t) i += 1;
        const a = keys[i];
        const b = keys[Math.min(i + 1, keys.length - 1)];
        const span = b.t - a.t;
        const u = span > 0 ? Math.max(0, Math.min(1, (t - a.t) / span)) : 0;
        return {
            ox: RangeProbe.finite(a.ox + (b.ox - a.ox) * u, 80),
            oy: RangeProbe.finite(a.oy + (b.oy - a.oy) * u, 60),
            w: RangeProbe.finite(a.w + (b.w - a.w) * u, 120),
            h: RangeProbe.finite(a.h + (b.h - a.h) * u, 100),
        };
    }

    private static finite (v: number, fallback: number): number {
        return Number.isFinite(v) ? v : fallback;
    }

    private static keyFinite (k: HitboxKey): boolean {
        return Number.isFinite(k.t) && Number.isFinite(k.ox) && Number.isFinite(k.oy)
            && Number.isFinite(k.w) && Number.isFinite(k.h);
    }

    public setCurrent (frame: HitboxFrame | null): void {
        this._current = frame;
    }

    public get current (): HitboxFrame | null {
        return this._current;
    }

    public getTrack (charId: string, anim: string): HitboxTrack | null {
        return this._tracks.get(`${charId}|${anim}`) || null;
    }

    // ---- 导出 ----

    /** 导出为可贴进 config 的文本（TS 片段，供后续写 schema / xlsx） */
    public exportConfig (): string {
        const lines: string[] = [];
        this._tracks.forEach((tr) => {
            const keys = tr.keys.map((k) =>
                `{ t: ${k.t.toFixed(2)}, ox: ${Math.round(k.ox)}, oy: ${Math.round(k.oy)}, `
                + `w: ${Math.round(k.w)}, h: ${Math.round(k.h)} }`).join(', ');
            lines.push(`  '${tr.charId}|${tr.anim}': [${keys}],`);
        });
        return lines.length ? `{\n${lines.join('\n')}\n}` : '{}';
    }

    public exportCsv (): string {
        const rows = ['角色,动画,时刻t,偏移X,偏移Y,宽,高'];
        this._tracks.forEach((tr) => {
            for (const k of tr.keys) {
                rows.push([tr.charId, tr.anim, k.t.toFixed(2),
                    Math.round(k.ox), Math.round(k.oy), Math.round(k.w), Math.round(k.h)].join(','));
            }
        });
        return rows.join('\n');
    }

    public printAll (): void {
        if (this._tracks.size === 0) {
            console.log('[RangeProbe] 还没有标定数据：右上角切到「技能调试」，选技能后调框');
            return;
        }
        console.log('[RangeProbe] 标定结果：\n' + this.exportConfig());
    }
}

/** 全局单例 */
export const rangeProbe = new RangeProbe();

/**
 * 辅助快捷键：空格暂停 / F2 导出 —— 模块加载期注册一次。
 * ★ 模式切换已移到 UI 顶部「模拟战斗 / 技能调试」，这里不再接管 F1：
 *   入口唯一，避免出现「键盘开了、UI 按钮显示还是模拟战斗」的双状态源。
 */
let _keysBound = false;
export function bindRangeProbeKeys (onPause: (paused: boolean) => void): void {
    if (_keysBound) return;
    _keysBound = true;
    input.on(Input.EventType.KEY_DOWN, (e: any) => {
        if (!rangeProbe.enabled) return;
        if (e.keyCode === KeyCode.F2) {
            rangeProbe.printAll();
        } else if (e.keyCode === KeyCode.SPACE) {
            rangeProbe.paused = !rangeProbe.paused;
            console.log(`[RangeProbe] ${rangeProbe.paused ? '已暂停（可拖动滑块调框）' : '继续播放'}`);
            onPause(rangeProbe.paused);
        }
    });
}
