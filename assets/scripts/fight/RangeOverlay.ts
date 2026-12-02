import { Color, Graphics, Layers, Node, UITransform } from 'cc';
import type { Fighter } from './Fighter';
import { rangeProbe } from './RangeProbe';

/**
 * Hitbox 可视化调试层（由右上角「技能调试」模式开关驱动）
 *
 * 与 RangeProbe 配套：标定器存关键帧轨迹，这层按当前动画进度插值画框，
 * 让策划对着 Spine 特效调位置/尺寸。面板「暂停」时画面定格，便于精调。
 *
 * ★ 纯只读：不改角色状态、不改配置；关掉后节点隐藏、零 drawcall。
 */
export class RangeOverlay {
    private _layer: Node | null = null;
    private _g: Graphics | null = null;
    private _getGroundY: () => number = () => 0;

    /** 由 BattleManager 在 _buildScene 后调用一次 */
    public attach (parent: Node, getGroundY: () => number): void {
        if (this._layer) return;
        const node = new Node('hitbox-debug');
        node.layer = Layers.Enum.UI_2D;
        node.addComponent(UITransform).setContentSize(1, 1);
        node.setParent(parent);
        node.active = false;
        this._layer = node;
        this._g = node.addComponent(Graphics);
        this._getGroundY = getGroundY;
    }

    public setVisible (on: boolean): void {
        if (this._layer) this._layer.active = on;
    }

    public get visible (): boolean {
        return !!this._layer && this._layer.active;
    }

    /**
     * 每帧重画
     *
     * @param fighters 参战双方
     * @param currentCharId 正在标定的角色 id（画他的轨迹）
     * @param trackAnim 正在标定的动画名
     */
    public redraw (fighters: Fighter[], currentCharId: string, trackAnim: string): void {
        const g = this._g;
        if (!g || !this.visible) return;
        g.clear();

        // 1) 双方的射程参考线（始终画，便于对比 hitbox 与出手距离）
        for (const f of fighters) {
            if (!f || !f.node || !f.node.isValid) continue;
            const y = this._getGroundY();
            const range = Math.max(40, f.attackRange);
            g.strokeColor = new Color(70, 130, 210, 150);
            g.lineWidth = 1.5;
            g.moveTo(f.x, y + 10);
            g.lineTo(f.x + range * f.facing, y + 10);
            g.stroke();
            g.strokeColor = new Color(70, 130, 210, 120);
            g.moveTo(f.x + range * f.facing, y - 15);
            g.lineTo(f.x + range * f.facing, y + 70);
            g.stroke();
        }

        // 2) 正在标定的轨迹：画出所有关键帧的框（半透明），连成路径
        const track = rangeProbe.getTrack(currentCharId, trackAnim);
        const f = fighters.find((u) => u && u.cfg.id === currentCharId);
        if (!track || !f) return;
        const y = this._getGroundY();
        const facing = f.facing;

        const boxes = track.keys.map((k) => ({
            cx: f.x + k.ox * facing,
            cy: y + k.oy,
            w: k.w,
            h: k.h,
        }));

        // 轨迹连线：关键框中心连起来，直观看出移动路径
        if (boxes.length > 1) {
            g.strokeColor = new Color(250, 200, 60, 180);
            g.lineWidth = 2;
            g.moveTo(boxes[0].cx, boxes[0].cy);
            for (let i = 1; i < boxes.length; i += 1) g.lineTo(boxes[i].cx, boxes[i].cy);
            g.stroke();
        }

        // 每个关键帧的框（半透明）
        for (let i = 0; i < boxes.length; i += 1) {
            const b = boxes[i];
            g.strokeColor = new Color(250, 190, 40, 120);
            g.lineWidth = 1.5;
            g.rect(b.cx - b.w / 2, b.cy - b.h / 2, b.w, b.h);
            g.stroke();
        }

        // 3) 当前插值框（高亮）：暂停时就是选中关键帧的位置
        const cur = rangeProbe.current;
        if (cur) {
            const cx = f.x + cur.ox * facing;
            const cy = y + cur.oy;
            g.fillColor = new Color(255, 120, 60, 45);
            g.strokeColor = new Color(255, 120, 60, 255);
            g.lineWidth = 3;
            g.rect(cx - cur.w / 2, cy - cur.h / 2, cur.w, cur.h);
            g.fill();
            g.rect(cx - cur.w / 2, cy - cur.h / 2, cur.w, cur.h);
            g.stroke();

            // 中心十字
            g.strokeColor = new Color(255, 255, 255, 220);
            g.lineWidth = 1.5;
            g.moveTo(cx - 8, cy); g.lineTo(cx + 8, cy);
            g.moveTo(cx, cy - 8); g.lineTo(cx, cy + 8);
            g.stroke();
        }
    }

    public destroy (): void {
        if (this._layer && this._layer.isValid) this._layer.destroy();
        this._layer = null;
        this._g = null;
    }
}
