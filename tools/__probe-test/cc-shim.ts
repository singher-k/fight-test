/**
 * cc 桩：只实现 HitboxPanel / RangeProbe 用到的表面
 * （保留真实签名：Node.EventType / Label.Overflow 都按引擎原值来，
 *   避免"桩太宽松 → 门禁形同虚设"）
 */

export class Color {
    public r = 255; public g = 255; public b = 255; public a = 255;
    public hex = '';
    public fromHEX(s: string): Color { this.hex = s; return this; }
}

export class Vec3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
}

export class UITransform {
    public width = 0; public height = 0;
    public node: any = null;
    public setContentSize(w: number, h: number): void { this.width = w; this.height = h; }
    public convertToNodeSpaceAR(v: Vec3): Vec3 { return new Vec3(v.x, v.y, 0); }
}

export class Graphics {
    public fillColor: any = null; public strokeColor: any = null; public lineWidth = 1;
    public ops: string[] = [];
    public clear(): void { this.ops.length = 0; }
    public roundRect(_x: number, _y: number, _w: number, _h: number, _r: number): void { this.ops.push('roundRect'); }
    public rect(_x: number, _y: number, _w: number, _h: number): void { this.ops.push('rect'); }
    public circle(_x: number, _y: number, _r: number): void { this.ops.push('circle'); }
    public moveTo(_x: number, _y: number): void { this.ops.push('moveTo'); }
    public lineTo(_x: number, _y: number): void { this.ops.push('lineTo'); }
    public fill(): void { this.ops.push('fill'); }
    public stroke(): void { this.ops.push('stroke'); }
}

export class Label {
    public static Overflow = { NONE: 0, CLAMP: 1, SHRINK: 2, RESIZE_HEIGHT: 3 };
    public static VerticalAlign = { TOP: 0, CENTER: 1, BOTTOM: 2 };
    public string = '';
    public fontSize = 20;
    public lineHeight = 24;
    public color: any = null;
    public overflow = 0;
    public verticalAlign = 0;
    public node: any = null;
}

export class Node {
    public static EventType = {
        TOUCH_START: 'touch-start',
        TOUCH_MOVE: 'touch-move',
        TOUCH_END: 'touch-end',
        TOUCH_CANCEL: 'touch-cancel',
    };

    public name: string;
    public active = true;
    public layer = 0;
    public parent: Node | null = null;
    public children: Node[] = [];
    public pos = new Vec3();
    public scale = new Vec3(1, 1, 1);

    private _comps: any[] = [];
    private _events: Record<string, Array<(e: any) => void>> = {};

    constructor(name = '') { this.name = name; }

    public addComponent<T> (C: new () => T): T {
        const c: any = new C();
        c.node = this;
        this._comps.push(c);
        return c as T;
    }

    public getComponent<T> (C: new () => T): T | null {
        return (this._comps.find((c) => c instanceof (C as any)) as T) || null;
    }

    public setParent (p: Node | null): void {
        this.parent = p;
        if (p) p.children.push(this);
    }

    public setPosition (x: number | Vec3, y?: number, z?: number): void {
        this.pos = typeof x === 'number' ? new Vec3(x, y || 0, z || 0) : x;
    }

    public setScale (x: number, y: number, z: number): void { this.scale = new Vec3(x, y, z); }

    public getWorldScale (_out?: Vec3): Vec3 { return new Vec3(1, 1, 1); }

    public setSiblingIndex (_i: number): void { /* 顺序不参与断言 */ }

    public on (type: string, cb: (e: any) => void): void {
        (this._events[type] = this._events[type] || []).push(cb);
    }

    /** 桩专用：模拟一次触摸 */
    public emit (type: string, e: any): void {
        for (const cb of this._events[type] || []) cb(e);
    }

    /** 桩专用：按条件找子孙 */
    public find (pred: (n: Node) => boolean): Node | null {
        if (pred(this)) return this;
        for (const c of this.children) {
            const hit = c.find(pred);
            if (hit) return hit;
        }
        return null;
    }

    /** 桩专用：本节点 Label 文本 */
    public get text (): string {
        const l = this.getComponent(Label);
        return l ? l.string : '';
    }

    /** 桩专用：按按钮文本找按钮节点 */
    public byText (s: string): Node | null {
        return this.find((n) => n.getComponent(Label) !== null && n.text === s);
    }
}

export const Layers = { Enum: { UI_2D: 1 << 25, UI_3D: 1 << 23, DEFAULT: 1 << 30 } };

export const input = { on: (_t: string, _cb: (e: any) => void): void => { /* 键盘不在被测范围 */ } };

export const Input = { EventType: { KEY_DOWN: 'keydown', KEY_UP: 'keyup' } };

export const KeyCode = { SPACE: 32, F2: 113 };

export const _decorator = {
    ccclass: (_n?: string) => (t: any) => t,
    property: (_t?: any) => (_c: any, _k?: string) => { /* noop */ },
};
