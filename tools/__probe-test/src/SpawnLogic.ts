// 自动生成，请勿手改（见 gen-spawn-logic.js）
const BATTLE = {
    spawnScreens: 1.7,
    spawnEdgeMargin: 200,
    spawnDistance: 900,
};

function clamp (v: number, lo: number, hi: number): number {
    return v < lo ? lo : (v > hi ? hi : v);
}

export interface SpawnResult {
    x: number;
    dir: 1 | -1;
}

/** 只搬刷新位置的两个方法，其余字段用最小假体 */
export class SpawnLogic {
    public _vp: any = { halfW: 360 };
    public _worldHalf = 864;
    public _gscale = 0.5;
    public _roamDir: 1 | -1 = 1;

private _clampWorldX(x: number): number {
        const margin = 110;
        return clamp(x, -this._worldHalf + margin, this._worldHalf - margin);
    }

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
}

export { BATTLE };
