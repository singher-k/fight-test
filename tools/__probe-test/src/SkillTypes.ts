/** SkillTypes 的类型子集：面板只需要 name / animation 两个字段 */
export interface SkillDef {
    name: string;
    animation?: string;
    energyCost: number;
    cooldown: number;
    duration: number;
    hits: Array<{ at: number }>;
    hitByEvent?: boolean;
}
