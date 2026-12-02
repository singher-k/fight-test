import { Color, Graphics, Label, Layers, Node, UITransform, Vec3 } from 'cc';
import type { SkillDef } from './SkillTypes';
import { rangeProbe } from './RangeProbe';

/**
 * Hitbox 标定面板（由右上角「技能调试」模式开关打开）
 *
 * ★ 2026-11-30 实测修正：
 *   1. 去掉 2000×2000 全屏 mask —— 它把角色/刀光/框全盖住了，标定就失去意义；
 *      改为底部横条，战斗画面始终可见。
 *   2. 所有触摸坐标与写入值加 Number.isFinite 校验 —— 之前 getLocation() 偶发
 *      非有限值，直接写回关键帧导致全表 NaN 且无法恢复。
 *
 * ★ 2026-11-30 二次实测修正（用户：一个按钮就够 + 过了某帧调不回去）：
 *   1. 「播放 / 暂停」合并成单键切换：状态由 rangeProbe.paused 唯一决定，不再两个键抢状态；
 *   2. **点关键帧 = 跳到该时刻**：引擎没有「回退时间」的公开接口，走「重播 + 停在目标进度」，
 *      所以任何一帧都能随时回去看，不再有「错过了就没了」；
 *   3. 加「连播」开关：调试就是反复看同一个技能，播完自动重播，暂停后不会被推走。
 *
 * 数据流：Probe 管数据与插值；Panel 只读 editing/keys，写回走 setKeyField。
 */

const PW = 700;
const PH = 268;
const C_PANEL = '#161e30';
const C_BORDER = '#3a4a66';
const C_TEXT = '#e8eefc';
const C_DIM = '#93a4c0';
const C_TRACK = '#233149';
const C_FILL = '#25687f';
const C_WARN = '#ffd166';

function hex(s: string): Color {
    const c = new Color();
    c.fromHEX(s);
    return c;
}

function makeNode(name: string, parent: Node, w: number, h: number): Node {
    const n = new Node(name);
    n.layer = Layers.Enum.UI_2D;
    n.addComponent(UITransform).setContentSize(w, h);
    n.setParent(parent);
    return n;
}

function label(parent: Node, text: string, w: number, h: number, x: number, y: number, size = 19): Label {
    const l = makeNode('l', parent, w, h).addComponent(Label);
    l.string = text;
    l.fontSize = size;
    l.lineHeight = size + 4;
    l.color = hex(C_TEXT);
    l.overflow = Label.Overflow.NONE;
    l.verticalAlign = Label.VerticalAlign.CENTER;
    l.node.setPosition(x, y, 0);
    return l;
}

interface Btn {
    node: Node;
    setText: (s: string) => void;
}

function button(parent: Node, text: string, w: number, h: number, x: number, y: number,
                onClick: () => void): Btn {
    const node = makeNode('btn', parent, w, h);
    node.setPosition(x, y, 0);
    const g = node.addComponent(Graphics);
    const draw = (hover: boolean) => {
        g.clear();
        g.fillColor = hex(hover ? C_FILL : C_TRACK);
        g.roundRect(-w / 2, -h / 2, w, h, 7);
        g.fill();
        g.lineWidth = 1.5;
        g.strokeColor = hex(C_BORDER);
        g.roundRect(-w / 2, -h / 2, w, h, 7);
        g.stroke();
    };
    draw(false);
    node.on(Node.EventType.TOUCH_END, (e: any) => {
        e.propagationStopped = true;
        onClick();
    });
    const l = label(node, text, w, h, 0, 0, 19);
    return { node, setText: (s: string) => { l.string = s; } };
}

/**
 * 手绘滑块：轨道 + 填充 + 拖动
 * @param onChange 值变化回调（归一化 0~1）
 */
function slider(parent: Node, x: number, y: number, w: number, onChange: (u: number) => void): (v: number) => void {
    const h = 24;
    const node = makeNode('slider', parent, w + 16, h);
    node.setPosition(x, y, 0);
    const g = node.addComponent(Graphics);
    let u = 0;

    const draw = () => {
        g.clear();
        g.fillColor = hex(C_TRACK);
        g.roundRect(-w / 2, -5, w, 10, 5);
        g.fill();
        g.fillColor = hex(C_FILL);
        g.roundRect(-w / 2, -5, Math.max(0, w * u), 10, 5);
        g.fill();
        g.fillColor = hex(C_TEXT);
        g.circle(-w / 2 + w * u, 0, 8);
        g.fill();
    };
    draw();

    // ★ 根因（2026-11-30 实测）：Cocos 3.8.8 的 EventTouch.getLocation() 返回 Vec2，
    //   而 UITransform.convertToNodeSpaceAR() 要的是 Vec3。直接把 Vec2 传进去，
    //   .z 是 undefined → 矩阵运算得 NaN → 写回关键帧后整表变 NaN。
    //   修法：显式构造 Vec3 补齐 z=0；拖动再用 getUIDelta 相对位移，彻底绕开转换。
    const toU = (event: any, absolute: boolean): number | null => {
        if (!event) return null;
        if (!absolute && typeof event.getUIDelta === 'function') {
            const d = event.getUIDelta();
            if (d && Number.isFinite(d.x)) {
                const ws = node.getWorldScale(new Vec3()).x;
                if (Number.isFinite(ws) && ws > 0) {
                    return u + d.x / (w * ws);
                }
            }
        }
        if (typeof event.getUILocation !== 'function') return null;
        const p = event.getUILocation();
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
        const world = new Vec3(p.x, p.y, 0);
        const local = node.getComponent(UITransform)!.convertToNodeSpaceAR(world);
        if (!local || !Number.isFinite(local.x)) return null;
        return (local.x + w / 2) / w;
    };
    const apply = (event: any, absolute: boolean) => {
        const next = toU(event, absolute);
        if (next === null || !Number.isFinite(next)) return;
        u = Math.max(0, Math.min(1, next));
        draw();
        onChange(u);
    };
    node.on(Node.EventType.TOUCH_START, ((e: any) => apply(e, true)) as any);
    node.on(Node.EventType.TOUCH_MOVE, ((e: any) => apply(e, false)) as any);

    return (v: number) => {
        if (!Number.isFinite(v)) return;
        u = Math.max(0, Math.min(1, v));
        draw();
    };
}

interface SliderRow {
    set: (u: number) => void;
    setText: (s: string) => void;
}

/**
 * 播放请求回调
 * @param index 技能下标
 * @param seekT 追帧目标（0~1 技能进度），<0 表示不追帧
 * @param soft  true = 面板「播放」键：技能正在演就只恢复推进，不打断重播
 */
type PlayHandler = (index: number, seekT?: number, soft?: boolean) => void;

export class HitboxPanel {
    private _panel: Node | null = null;
    private _skills: SkillDef[] = [];
    private _charId = '';
    private _skillIndex = 0;
    private _keyBtns: Btn[] = [];
    private _onPlay: PlayHandler | null = null;

    private _sT!: SliderRow;
    private _sOx!: SliderRow;
    private _sOy!: SliderRow;
    private _sW!: SliderRow;
    private _sH!: SliderRow;
    private _playBtn!: Btn;
    private _loopBtn!: Btn;
    private _stateLabel!: Label;
    private _statusLabel!: Label;

    constructor(parent: Node, onPlay?: PlayHandler) {
        this._onPlay = onPlay || null;
        this._build(parent);
    }

    private _build(parent: Node): void {
        // 无全屏 mask：面板自己是不透明底板，战斗画面在它上方可见
        const panel = makeNode('hitbox-panel', parent, PW, PH);
        this._panel = panel;
        const pg = panel.addComponent(Graphics);
        pg.fillColor = hex(C_PANEL);
        pg.roundRect(-PW / 2, -PH / 2, PW, PH, 18);
        pg.fill();
        pg.lineWidth = 3;
        pg.strokeColor = hex(C_BORDER);
        pg.roundRect(-PW / 2, -PH / 2, PW, PH, 18);
        pg.stroke();

        label(panel, 'Hitbox 标定 · 右上角返回', 310, 32, -PW / 2 + 165, PH / 2 - 24, 20);
        this._statusLabel = label(panel, '', 330, 30, 80, PH / 2 - 24, 17);
        this._statusLabel.color = hex(C_DIM);

        // 第一行：技能切换 + 播放/暂停（单键切换）+ 连播 + 导出
        // 坐标按 700 宽排：两端各留 12，元素间距 ≥ 18，避免按钮边缘相切成一个长条
        button(panel, '<', 40, 36, -PW / 2 + 30, PH / 2 - 66, () => this._changeSkill(-1));
        this._skillLabel = label(panel, '（无）', 200, 34, -PW / 2 + 155, PH / 2 - 66, 19);
        button(panel, '>', 40, 36, -PW / 2 + 295, PH / 2 - 66, () => this._changeSkill(1));
        this._playBtn = button(panel, '暂停', 104, 36, 35, PH / 2 - 66, () => this._togglePlayPause());
        // 文案从数据层读，别写死：改默认值时不至于按钮显示和真实状态不一致
        this._loopBtn = button(panel, rangeProbe.loopPlay ? '连播:开' : '连播:关',
            88, 36, 150, PH / 2 - 66, () => this._toggleLoop());
        button(panel, '导出', 96, 36, PW / 2 - 64, PH / 2 - 66, () => rangeProbe.printAll());

        // 第二行：关键帧 —— 点一下就重播并停在那个时刻，回看已经过去的帧
        label(panel, '关键帧', 60, 26, -PW / 2 + 45, PH / 2 - 110, 18);
        for (let i = 0; i < 6; i += 1) {
            this._keyBtns.push(button(
                panel, `${i}`, 52, 34, -PW / 2 + 125 + i * 60, PH / 2 - 110,
                () => this._jumpToKey(i),
            ));
        }
        button(panel, '+帧', 62, 34, PW / 2 - 130, PH / 2 - 110, () => {
            rangeProbe.addKey();
            this._refresh();
        });
        button(panel, '-帧', 62, 34, PW / 2 - 58, PH / 2 - 110, () => {
            rangeProbe.removeKey();
            this._refresh();
        });

        this._stateLabel = label(panel, '播放中 · 点「暂停」定格后拖滑块', 580, 26, -20, -PH / 2 + 116, 17);
        this._stateLabel.color = hex(C_DIM);

        // 滑块：两行 × 三列，位置/数值都紧凑显示
        const rowY1 = -PH / 2 + 74;
        const rowY2 = -PH / 2 + 24;
        const colX = [-PW / 2 + 128, 0, PW / 2 - 128];
        this._sT = this._makeSlider(panel, '时刻 t', colX[0], rowY1, 190, 0, 1,
            (v) => rangeProbe.setKeyField('t', v));
        this._sOx = this._makeSlider(panel, '偏移 X', colX[1], rowY1, 190, -200, 600,
            (v) => rangeProbe.setKeyField('ox', v));
        this._sOy = this._makeSlider(panel, '偏移 Y', colX[2], rowY1, 190, -80, 300,
            (v) => rangeProbe.setKeyField('oy', v));
        this._sW = this._makeSlider(panel, '宽度 W', colX[0], rowY2, 190, 20, 500,
            (v) => rangeProbe.setKeyField('w', v));
        this._sH = this._makeSlider(panel, '高度 H', colX[1], rowY2, 190, 20, 400,
            (v) => rangeProbe.setKeyField('h', v));
    }

    private _skillLabel!: Label;

    private _makeSlider(parent: Node, title: string, x: number, y: number, w: number,
                        min: number, max: number, onChange: (v: number) => void): SliderRow {
        label(parent, title, 100, 24, x - w / 2 + 48, y + 22, 17);
        const valLabel = label(parent, '', 72, 24, x + w / 2 + 22, y, 17);
        valLabel.color = hex(C_WARN);
        const fmt = (u: number) => {
            if (!Number.isFinite(u)) return '—';
            const v = min + u * (max - min);
            return Number.isFinite(v) ? `${Math.round(v)}` : '—';
        };
        const set = slider(parent, x, y, w, (u) => {
            const v = min + u * (max - min);
            if (Number.isFinite(v)) {
                onChange(v);
                valLabel.string = fmt(u);
            }
        });
        return {
            set: (u: number) => {
                if (!Number.isFinite(u)) return;
                set(u);
                valLabel.string = fmt(u);
            },
            setText: (s: string) => { valLabel.string = s; },
        };
    }

    /** 供 BattleUI 注入当前技能列表 / 角色 */
    public setContext(charId: string, skills: SkillDef[]): void {
        this._charId = charId;
        this._skills = skills;
        this._skillIndex = 0;
        this._refresh();
    }

    private _changeSkill(delta: number): void {
        if (this._skills.length === 0) return;
        this._skillIndex = (this._skillIndex + delta + this._skills.length) % this._skills.length;
        this._refresh();
        // ★ 面板切到哪个技能就演哪个。
        //   只刷新轨迹不换动画的话，框按新轨迹插值、画面还是上一个技能，
        //   连播也会继续重播旧技能 —— 标定出来的数据全错。
        rangeProbe.paused = false;
        this.setPaused(false);
        this._requestPlay(-1, false);
    }

    /** 请求 BattleManager 起播（软播放 = 正在演就只恢复推进，不打断重播） */
    private _requestPlay (seekT: number, soft: boolean): void {
        if (!this._onPlay || this._skills.length === 0) return;
        this._onPlay(this._skillIndex, seekT, soft);
    }

    /**
     * 播放 / 暂停 单键切换
     *
     * 状态只有一个源（rangeProbe.paused），不会出现两个按钮各改一半。
     * 恢复播放时用「软播放」：技能已经在这儿演就只把推进恢复，不打断重播，
     * 否则点一下「播放」会莫名其妙从头再打一遍。
     */
    private _togglePlayPause (): void {
        if (rangeProbe.paused) {
            rangeProbe.paused = false;
            this.setPaused(false);
            this._requestPlay(-1, true);
        } else {
            rangeProbe.paused = true;
            this.setPaused(true);
        }
    }

    /** 连播开关：状态写回 Probe，由 BattleManager 每帧读取 */
    private _toggleLoop (): void {
        rangeProbe.loopPlay = !rangeProbe.loopPlay;
        this._loopBtn.setText(rangeProbe.loopPlay ? '连播:开' : '连播:关');
    }

    /**
     * 点关键帧 = 选中 + 跳到该时刻定格
     *
     * 引擎没有「把动画时间往回拨」的公开接口，所以跳帧走「重播 + 停在目标进度」：
     * 从 0 播到 keys[i].t 最长也就几秒，换来的是姿势 / 特效 / 挂点全部由引擎自己算，
     * 不会出现手写 seek 时骨骼与特效对不上的半成品帧。
     */
    private _jumpToKey (index: number): void {
        rangeProbe.selectKey(index);
        this._refresh();
        const k = rangeProbe.editingKey;
        if (!k || !Number.isFinite(k.t)) return;
        rangeProbe.paused = false;
        this.setPaused(false);
        this._requestPlay(k.t, false);
    }

    public setPaused (paused: boolean): void {
        this._stateLabel.string = paused
            ? '已暂停 · 拖滑块调框，点关键帧可跳到该时刻'
            : '播放中 · 点「暂停」定格后再调框';
        this._stateLabel.color = hex(paused ? C_WARN : C_DIM);
        this._playBtn.setText(paused ? '播放' : '暂停');
    }

    public setVisible(on: boolean): void {
        if (!this._panel) return;
        this._panel.active = on;
        if (on) {
            // 面板构造得最早，默认在最底层会被技能栏盖住；打开时提到最上层
            const parent = this._panel.parent;
            if (parent) this._panel.setSiblingIndex(parent.children.length - 1);
            this._refresh();
        }
    }

    private _refresh(): void {
        const def = this._skills[this._skillIndex];
        if (!def) {
            this._skillLabel.string = '（无技能）';
            this._statusLabel.string = '没有可用技能';
            return;
        }
        this._skillLabel.string = def.name;
        // 连播文案跟随数据层：可能被键盘/外部改过，不能只信本地一次写入
        this._loopBtn.setText(rangeProbe.loopPlay ? '连播:开' : '连播:关');
        const track = rangeProbe.edit(this._charId, def.animation || this._charId);
        this._statusLabel.string = `${def.animation || this._charId} · ${track.keys.length} 关键帧`;

        for (let i = 0; i < this._keyBtns.length; i += 1) {
            const btn = this._keyBtns[i];
            btn.node.active = i < track.keys.length;
            if (i < track.keys.length) {
                const t = Number.isFinite(track.keys[i].t) ? track.keys[i].t.toFixed(2) : '—';
                btn.setText(`${i} ${t}`);
                const s = i === rangeProbe.editingKeyIndex ? 1.1 : 1;
                btn.node.setScale(s, s, 1);
            }
        }
        this._refreshValues();
    }

    private _refreshValues(): void {
        const k = rangeProbe.editingKey;
        if (!k) return;
        this._sT.set(k.t);
        this._sOx.set((k.ox + 200) / 800);
        this._sOy.set((k.oy + 80) / 380);
        this._sW.set((k.w - 20) / 480);
        this._sH.set((k.h - 20) / 380);
    }

    /** 布局：底部横条，不遮住战斗画面 */
    public layout(width: number, height: number): void {
        if (!this._panel) return;
        const s = Math.min(1, (width - 24) / PW, 0.9);
        this._panel.setScale(s, s, 1);
        this._panel.setPosition(0, -height / 2 + PH * s / 2 + 16, 0);
    }
}
