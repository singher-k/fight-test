"use strict";
/**
 * cc 桩：只实现 HitboxPanel / RangeProbe 用到的表面
 * （保留真实签名：Node.EventType / Label.Overflow 都按引擎原值来，
 *   避免"桩太宽松 → 门禁形同虚设"）
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports._decorator = exports.KeyCode = exports.Input = exports.input = exports.Layers = exports.Node = exports.Label = exports.Graphics = exports.UITransform = exports.Vec3 = exports.Color = void 0;
class Color {
    constructor() {
        this.r = 255;
        this.g = 255;
        this.b = 255;
        this.a = 255;
        this.hex = '';
    }
    fromHEX(s) { this.hex = s; return this; }
}
exports.Color = Color;
class Vec3 {
    constructor(x = 0, y = 0, z = 0) {
        this.x = x;
        this.y = y;
        this.z = z;
    }
}
exports.Vec3 = Vec3;
class UITransform {
    constructor() {
        this.width = 0;
        this.height = 0;
        this.node = null;
    }
    setContentSize(w, h) { this.width = w; this.height = h; }
    convertToNodeSpaceAR(v) { return new Vec3(v.x, v.y, 0); }
}
exports.UITransform = UITransform;
class Graphics {
    constructor() {
        this.fillColor = null;
        this.strokeColor = null;
        this.lineWidth = 1;
        this.ops = [];
    }
    clear() { this.ops.length = 0; }
    roundRect(_x, _y, _w, _h, _r) { this.ops.push('roundRect'); }
    rect(_x, _y, _w, _h) { this.ops.push('rect'); }
    circle(_x, _y, _r) { this.ops.push('circle'); }
    moveTo(_x, _y) { this.ops.push('moveTo'); }
    lineTo(_x, _y) { this.ops.push('lineTo'); }
    fill() { this.ops.push('fill'); }
    stroke() { this.ops.push('stroke'); }
}
exports.Graphics = Graphics;
class Label {
    constructor() {
        this.string = '';
        this.fontSize = 20;
        this.lineHeight = 24;
        this.color = null;
        this.overflow = 0;
        this.verticalAlign = 0;
        this.node = null;
    }
}
exports.Label = Label;
Label.Overflow = { NONE: 0, CLAMP: 1, SHRINK: 2, RESIZE_HEIGHT: 3 };
Label.VerticalAlign = { TOP: 0, CENTER: 1, BOTTOM: 2 };
class Node {
    constructor(name = '') {
        this.active = true;
        this.layer = 0;
        this.parent = null;
        this.children = [];
        this.pos = new Vec3();
        this.scale = new Vec3(1, 1, 1);
        this._comps = [];
        this._events = {};
        this.name = name;
    }
    addComponent(C) {
        const c = new C();
        c.node = this;
        this._comps.push(c);
        return c;
    }
    getComponent(C) {
        return this._comps.find((c) => c instanceof C) || null;
    }
    setParent(p) {
        this.parent = p;
        if (p)
            p.children.push(this);
    }
    setPosition(x, y, z) {
        this.pos = typeof x === 'number' ? new Vec3(x, y || 0, z || 0) : x;
    }
    setScale(x, y, z) { this.scale = new Vec3(x, y, z); }
    getWorldScale(_out) { return new Vec3(1, 1, 1); }
    setSiblingIndex(_i) { }
    on(type, cb) {
        (this._events[type] = this._events[type] || []).push(cb);
    }
    /** 桩专用：模拟一次触摸 */
    emit(type, e) {
        for (const cb of this._events[type] || [])
            cb(e);
    }
    /** 桩专用：按条件找子孙 */
    find(pred) {
        if (pred(this))
            return this;
        for (const c of this.children) {
            const hit = c.find(pred);
            if (hit)
                return hit;
        }
        return null;
    }
    /** 桩专用：本节点 Label 文本 */
    get text() {
        const l = this.getComponent(Label);
        return l ? l.string : '';
    }
    /** 桩专用：按按钮文本找按钮节点 */
    byText(s) {
        return this.find((n) => n.getComponent(Label) !== null && n.text === s);
    }
}
exports.Node = Node;
Node.EventType = {
    TOUCH_START: 'touch-start',
    TOUCH_MOVE: 'touch-move',
    TOUCH_END: 'touch-end',
    TOUCH_CANCEL: 'touch-cancel',
};
exports.Layers = { Enum: { UI_2D: 1 << 25, UI_3D: 1 << 23, DEFAULT: 1 << 30 } };
exports.input = { on: (_t, _cb) => { } };
exports.Input = { EventType: { KEY_DOWN: 'keydown', KEY_UP: 'keyup' } };
exports.KeyCode = { SPACE: 32, F2: 113 };
exports._decorator = {
    ccclass: (_n) => (t) => t,
    property: (_t) => (_c, _k) => { },
};
