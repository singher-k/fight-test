/**
 * 战斗配置（运行时结构 + 全局参数默认值）
 *
 * ★ 可编辑的配置表都在 assets/resources/config/ 下，扁平行式，改数值不用碰代码：
 *   - battle.json     全局战斗参数（键值，一行一个参数）
 *   - character.json  角色表：id / 名字 / 生命 / 攻击 / 防御 / 暴击 / 射程 / 移速 / 主题色
 *   - spine.json      资源表：bundle / 路径 / 缩放 / 锚点 / headY / 像素微调
 *   - anim.json       动画表：charId + kind(idle|run|hurt|attack) + 动画名 + 时长
 *   - buff.json       buff 表：一行一个效果模板（伤害/治疗/持续/属性/控制/位移）
 *   - skill.json      技能表：charId + slot + 绑定的动画 + 打击点（每段引用 buff）
 *
 * 这 6 张表统一由 GameConfig 加载与校验，加载完成后会填充下面的 CHARACTERS、
 * BUFFS，并把 battle.json 的值覆盖到 BATTLE 上。**代码里不再有角色硬编码。**
 *
 * 各角色的真实动画清单见 .workbuddy/memory/ 的工作日志，或直接看 anim.json。
 */

import type { BuffDef } from './BuffTypes';
import type { SkillDef } from './SkillTypes';

export interface AttackAnim {
    /** 动画名 */
    name: string;
    /** 原始时长（秒），用于计算播放倍速 */
    duration: number;
}

export interface CharacterConfig {
    /** 资源目录名（主键，与配置表的 id / charId 对应） */
    id: string;
    /** 显示名 */
    name: string;
    /** Asset Bundle(spine) 内的资源路径，不含扩展名 */
    bundlePath: string;

    /** 待机动画 */
    idle: string;
    idleDuration: number;
    /** 移动动画 */
    run: string;
    runDuration: number;
    /** 普通攻击动作池（按 anim.json 的 order 排序，随机取一个） */
    attackPool: AttackAnim[];
    /** 受击动画；空字符串表示该角色无受击动作，仅做闪白与位移 */
    hurt: string;
    hurtDuration: number;

    maxHp: number;
    atk: number;
    def: number;
    /** 暴击率 */
    critRate: number;
    /**
     * 普攻射程：**两人中心距**的阈值（720×1280 基准像素，运行时乘屏幕缩放）
     * 双方各自按自己的射程判定：中心距 ≤ 射程即可出手，射程远的会先停步先开打。
     * 数值需大于两人半宽之和（characterScale=1 时角色宽约 300~460），否则会贴在一起。
     * 技能可在 skill.json 里用 range 单独覆盖。
     */
    attackRange: number;
    /** 移动速度（px/s，720×1280 基准，运行时乘屏幕缩放） */
    moveSpeed: number;

    /** 主题色（血条 / 名字 / 选中态） */
    accent: string;

    // ---- 显示参数（来自 spine.json） ----

    /** 缩放倍数 */
    displayScale: number;
    /** 骨架坐标系中的对齐参考点 X（身体中轴），渲染时会平移到站位点 */
    anchorX: number;
    /** 骨架坐标系中的对齐参考点 Y（脚底），渲染时会平移到地面 */
    anchorY: number;
    /** 头顶在骨架坐标系中的 Y，用于定位血条与飘字 */
    headY: number;
    /**
     * 资源自身朝向是否与标准相反（spine.json 的 flip）
     *
     * 标准：facing = 1（左侧站位）时应面朝右。为 true 时渲染整体水平镜像。
     * 锚点围绕脚底中心对称翻转，因此 **不需要** 跟着改 anchorX。
     */
    flipX: boolean;
    /** 像素级微调（屏幕方向，不受朝向翻转影响） */
    offsetX: number;
    offsetY: number;

    /** 技能列表（skill1 / skill2 / …，按 slot 升序），来自 skill.json */
    skills: SkillDef[];
}

/**
 * 全局战斗参数
 *
 * 这里的值是**默认值**，运行时会被 resources/config/battle.json 覆盖
 * （只覆盖同名键，写错键名会在控制台告警）。
 * 改完 JSON 不用改这个文件；这里保留默认值是为了配置加载失败时仍能跑。
 *
 * ★ 单位：**这里的默认值写小数**（0.5 = 50%，1.45 = 1.45 秒），和全项目的运行时口径一致。
 *   但配置表里存的是整数，由 GameConfig._parseBattle 按两张白名单还原后才覆盖到这里：
 *     · BATTLE_WF_KEYS  比例 / 倍数 → 万分比，÷10000（5000 → 0.5）
 *     · BATTLE_MS_KEYS  时间     → 整数毫秒，÷1000（1450 → 1.45 秒）
 *   哪些键属于哪一类：见 config-templates/script/schema.py 里类型标 wf / ms 的键。
 */
export const BATTLE = {
    // ---- 开局阵容 ----

    /**
     * 主角默认角色 id（左侧）
     *
     * 必须是 character.json 里存在的 id，找不到时回退角色表第一项。
     */
    defaultHeroId: 'lvbu',
    /**
     * 敌方默认角色 id（右侧）
     *
     * 填 'random' 表示每场随机（排除主角），填具体 id 则固定。找不到时回退角色表第二项。
     */
    defaultEnemyId: 'qiangbing',

    // ---- 场景显示 ----

    /**
     * ★ 角色在战斗场景中的整体缩放倍率
     *
     * 与角色自身的 displayScale（spine.json，用于把各角色统一到同一体高）相乘。
     * **只想把战斗里的角色调大/调小，就改这一个值。**
     *
     * 参考：0.8~1.0 完全不出屏；1.0~1.15 仅飘带/光效的透明边被裁；
     * 1.2 以上会被实心部位裁切（角色骨架本身较宽）。
     */
    characterScale: 0.5,

    /** 地面线整体上移量（px，正数 = 上移）。角色位置偏低时加大这个值 */
    groundOffsetY: 60,

    // ---- 走位与射程 ----

    /**
     * 战斗世界宽度（屏宽的倍数）
     *
     * 注意：这**不是**玩家能看到的边界。地面与刻度都跟着镜头铺满屏幕，
     * 所以任何取值下都看不到「地面尽头」或边界墙。它只作为逻辑安全网
     * （角色/镜头的硬钳位、刷怪兜底）使用 —— 给 200 屏 = 正常游玩永远走不到，
     * 观感即「两边无限延长」。调小到 2~3 屏也不会露馅，只是兜底会开始生效。
     */
    worldWidthScreens: 200,
    /**
     * ★ 敌人刷新距离（可视半宽的倍数，主控项）
     *
     * 距离按**可视半宽**算而不是写死像素：同一份配置在 16:9（半宽 360）、
     * 全面屏（约 300）、平板（可达 850）上的屏数差一倍以上，写死 900 在小屏
     * 只有 1.25 屏、敌人一出来半个身子就在画面里。
     *
     * 1.7 ≈ 刷在屏外半屏左右；调大 = 更远、主角要走更久；调小 = 更近，
     * 但见下方 spawnEdgeMargin —— 兜底会把它顶回「刚好出屏」。
     */
    spawnScreens: 1.7,
    /**
     * 刷新点超出可视边缘的最小留白（px，720 基准，已含角色半宽）
     *
     * 最终距离还要与 spawnScreens 那一项取 max，并且**硬性**保证
     * `|敌人 x - 镜头 x| ≥ 可视半宽 + 本值`；主角走到世界边界时改用另一侧刷新。
     */
    spawnEdgeMargin: 200,
    /**
     * 敌人刷新距离的绝对兜底（px，乘屏幕缩放）
     *
     * 真正的距离由 spawnScreens / spawnEdgeMargin 决定，这里只是历史下限：
     * 非循环模式下还会与 approachTime × moveSpeed 比较取大的，保证「走过去要一会儿」。
     */
    spawnDistance: 900,
    /** 敌人激活比例：中心距 ≤ 实际刷新距离 × 该值 时敌人开始靠近（0.8 即走完 20% 距离被察觉） */
    aggroRatio: 0.8,
    /**
     * 镜头跟随死区半宽（px）：主角在死区内移动时镜头不动
     *
     * @deprecated 已被下面的前瞻参数取代。保留字段只为兼容旧配置，
     * 运行时不再读取（前瞻本身就会带来平滑，死区反而让敌人更容易出屏）。
     */
    camDeadZone: 90,
    /**
     * 镜头前瞻量（屏半宽的比例）
     *
     * 0.5 = 主角落在屏幕「左半区中间 / 右半区中间」：向右推进时主角在左半区中间、
     * 前方留出整半屏给敌人；向左后撤时反过来。主角居中会让敌人直接出屏
     * （开局两人相距 450px，屏半宽只有 375px）。
     */
    camLookAhead: 0.5,
    /**
     * 前瞻展开区间（屏半宽的比例）
     *
     * @deprecated 已被「前瞻量恒定」取代，运行时不再读取。
     * 旧语义是间距 ≤ camLookNear 时回到居中、≥ camLookFar 时全额前瞻；实测发现
     * 近战贴身必然落进回中区间，镜头一路滑回中心、对手被挤出画面，故取消衰减。
     */
    camLookNear: 0.45,
    camLookFar: 1.0,
    /**
     * 敌人必须保留的屏内边距（px，720 基准）
     *
     * 前瞻算完后还要兜一道：敌人的投影超出这个边距就把镜头继续往敌方推，
     * 保证整个人（含身体半宽）在屏内。150 ≈ 角色半宽 115 + 留白。
     */
    camEdgeMargin: 150,
    /**
     * 主角自保边距（px，720 基准）：主角中心离屏幕边的最近距离
     *
     * 敌人再远也不能把主角挤成贴边 —— 玩家操作的是主角。
     * 120 ≈ 角色半宽 115，保证主角整个人在屏内。
     */
    camHeroMargin: 120,
    /** 非循环模式：主角向右走多久遇到敌人（秒） */
    approachTime: 2.5,

    // ---- 循环战斗 ----

    /** 击杀后到下一场开始的间隔（秒） */
    loopNextDelay: 1.0,
    /** 循环模式主角击杀后回复的血量比例（1 = 回满） */
    loopHealRatio: 1,
    /** 循环模式主角每场结束后随机走动的距离（px） */
    loopRoamDistance: 380,

    // ---- 头顶血条 ----

    /** 头顶血条宽度（px，720 基准） */
    headBarWidth: 168,
    /** 头顶血条相对头顶再向上的偏移（px，720 基准） */
    headBarOffsetY: 30,

    // ---- 节奏 ----

    /**
     * 动画原速保护（默认开）
     *
     * true = 任何动作都按骨架原长播放，配置的演出时长只能「撑长」（变慢）、
     *        不能压缩；打击点随拉伸比例后移，仍落在同一动作帧上。
     * false = 回到旧行为，按配置时长压缩动画（会出现 1.8~3.9 倍速）。
     */
    animNativeSpeed: true,
    /** 普攻动作播完后到下一次可出手的间隔（秒，1 倍速基准） */
    attackInterval: 0.15,
    /**
     * 普攻兜底时长（秒）：仅当 anim.json 没给该普攻填 duration 时才用
     *
     * 正常路径走 anim.json 的真实时长（= 骨架原长），x1 就是原速。
     * 0.65 是历史值（曾用于把所有普攻压缩到 0.65 秒，实际倍速 1.8~3.9 倍），
     * 现在只作兜底，不再决定节奏。
     */
    attackTargetTime: 0.65,
    /** 技能未填 duration 时的兜底演出时长（秒） */
    skillTargetTime: 1.45,
    /** 受击硬直（秒） */
    hurtLockTime: 0.32,
    /** 技能霸体：技能演出期间受击不硬直、不打断动作（只闪白吃伤害） */
    skillSuperArmor: true,
    /** 命中判定点：动作进度的百分比 */
    hitProgress: 0.45,
    /** 每次普攻获得能量 */
    energyPerAttack: 16,
    /** 每次受击获得能量 */
    energyPerHurt: 10,
    energyMax: 100,
    /** 暴击倍率 */
    critMul: 1.75,
    /** 防御减伤系数 */
    defenseFactor: 0.5,
    /** 普攻命中的震屏强度（px，填 0 关闭；单位与 skill.json 的 shake 一致） */
    attackShake: 0,
    /** 普攻暴击命中的震屏强度（px，填 0 关闭） */
    attackCritShake: 8,
    /** 可选的战斗速度（升序，第一个为默认） */
    speedOptions: [0.5, 1, 2, 3],
    /** 开局首个动作的随机延迟范围 */
    firstDelayMin: 0.35,
    firstDelayMax: 1.0,
};

/**
 * 角色池
 *
 * **加载前是空数组**，由 GameConfig.load() 从 character / spine / anim / skill
 * 四张表组装后原地填充。任何依赖角色池的界面都必须在加载完成后再创建。
 */
/**
 * sweep 判定带的默认容差（设计像素）
 *
 * hit.json 的 width 留空时用它：目标中心超出判定带边缘 80px 内仍算命中，
 * 大致是一个身位。调小更「挑」，调大更容易糊到。
 */
export const HIT_DEFAULT_WIDTH = 80;

export const CHARACTERS: CharacterConfig[] = [];
/**
 * buff 定义表
 *
 * **加载前是空 Map**，由 GameConfig.load() 从 buff.json 填充。
 * 技能的打击点按 id 引用这里的定义；引用不到会在控制台与战斗日志里告警。
 */
export const BUFFS = new Map<string, BuffDef>();

/**
 * 按 id 查找角色配置
 *
 * 找不到时回退到角色池第一个，保证调用方不用判空。
 * 注意：配置未加载时角色池为空，本函数会返回 undefined，
 * 所以调用前必须确保 `GameConfig.ready`。
 */
export function findCharacter (id: string): CharacterConfig {
    return CHARACTERS.find((c) => c.id === id) ?? CHARACTERS[0];
}
