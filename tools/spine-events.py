#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打击点校验工具 —— 骨架帧事件 ↔ hit.json 配置对账

背景
----
打击时刻的唯一真源是**骨架里的帧事件**，配置表只描述「打什么效果」：

    hit       kind=instant 的瞬时判定点
    hitBegin  kind=sweep   的判定区间开始 ┐ 成对出现，int 参数填同一个段号
    hitEnd    kind=sweep   的判定区间结束 ┘

所以只要骨架与配置对不上，就必须在进游戏之前发现，而不是等玩家看到
「技能放完没掉血」或「伤害凭空出现在末尾」。

用法
----
    python tools/spine-events.py                 # 打印对照表
    python tools/spine-events.py --check         # 只校验，有问题退出码 1
    python tools/spine-events.py --json          # 机器可读（给 CI / 配表脚本）
    python tools/spine-events.py --only lvbu     # 只看某个角色
    python tools/spine-events.py --md out.md     # 另存一份 markdown 给策划

退出码
------
    0  全部通过（或只有 .skel 这类「无法校验」的提示）
    1  存在必须修的问题（缺事件 / 段数不符 / begin 未配对 / 时间窗越界）

关于 .skel
----------
Spine 的二进制格式没有公开稳定的解析约定，本工具**不硬解**。
遇到 .skel 会明确报「无法校验」，并建议让美术导一份 JSON（哪怕只用于校验）。
硬解二进制是给自己挖坑：解析错一次，后面所有结论都不可信。
"""

import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_DIR = os.path.join(ROOT, 'assets', 'resources', 'config')
SPINE_DIR = os.path.join(ROOT, 'assets', 'spine')

HIT = 'hit'
BEGIN = 'hitBegin'
END = 'hitEnd'
EVENT_NAMES = (HIT, BEGIN, END)

#: 相邻同类事件的最小间隔（秒）。同帧插两个事件会双结算，60fps 下 2 帧约 0.033s
MIN_GAP = 1.0 / 30.0
#: 事件距离动作开头/结尾至少要留出的余量（秒）。贴边会被帧切片吃掉
EDGE_LIMIT = 0.05

OK = 'OK'
WARN = 'WARN'
ERROR = 'ERROR'


# --------------------------------------------------------------------- IO

def load_json(path):
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def load_config_rows(name):
    """读 assets/resources/config/<name>.json 的 rows"""
    p = os.path.join(CONFIG_DIR, name + '.json')
    if not os.path.exists(p):
        sys.exit(f'缺少配置：{p}')
    return load_json(p).get('rows', [])


# ------------------------------------------------------------- Spine 解析

def event_names(skel):
    """骨架里定义的事件名列表（3.8 是 dict，旧版是 list，两种都认）"""
    ev = skel.get('events')
    if isinstance(ev, dict):
        return list(ev.keys())
    if isinstance(ev, list):
        return [e.get('name') for e in ev if isinstance(e, dict)]
    return []


def anim_events(anim):
    """某个动画上实际插了 key 的事件：[(time_sec, name, int)]"""
    out = []
    for e in (anim.get('events') or []):
        if not isinstance(e, dict):
            continue
        out.append((
            float(e.get('time', 0.0)),
            str(e.get('name', '')),
            e.get('int', e.get('intValue', 0)) or 0,
        ))
    out.sort(key=lambda x: (x[0], x[1]))
    return out


def anim_duration(anim):
    """从关键帧推断动画时长（Spine JSON 不存总时长，只能取最后一帧）"""
    mx = 0.0
    for track in ('bones', 'slots', 'ik', 'transform'):
        for _, timelines in (anim.get(track) or {}).items():
            if not isinstance(timelines, dict):
                continue
            for frames in timelines.values():
                if not isinstance(frames, list):
                    continue
                for f in frames:
                    if isinstance(f, dict) and isinstance(f.get('time'), (int, float)):
                        mx = max(mx, float(f['time']))
    for f in (anim.get('events') or []):
        if isinstance(f, dict) and isinstance(f.get('time'), (int, float)):
            mx = max(mx, float(f['time']))
    for f in (anim.get('drawOrder') or []):
        if isinstance(f, dict) and isinstance(f.get('time'), (int, float)):
            mx = max(mx, float(f['time']))
    deform = anim.get('deform')
    if isinstance(deform, dict):
        for frames in deform.values():
            if isinstance(frames, list):
                for f in frames:
                    if isinstance(f, dict) and isinstance(f.get('time'), (int, float)):
                        mx = max(mx, float(f['time']))
    return mx


def find_skeleton(char_id, spine_rows):
    """按 spine.json 的 path 定位骨架文件；返回 (path, kind)"""
    row = next((r for r in spine_rows if r.get('id') == char_id), None)
    if not row:
        return None, None
    rel = row.get('path') or f'{char_id}/{char_id}'
    base = os.path.join(SPINE_DIR, *rel.split('/'))
    for ext, kind in (('.json', 'json'), ('.skel', 'skel')):
        if os.path.exists(base + ext):
            return base + ext, kind
    return None, None


# --------------------------------------------------------------------- 校验

def check_skill(char_id, slot, anim_name, events, duration, cfg_hits):
    """对账一个技能；返回 (状态, 说明, 明细)"""
    hitters = [e for e in events if e[1] in EVENT_NAMES]
    instant_cfg = [h for h in cfg_hits if (h.get('kind') or 'instant') == 'instant']
    sweep_cfg = [h for h in cfg_hits if (h.get('kind') or 'instant') == 'sweep']

    hit_ev = [e for e in hitters if e[1] == HIT]
    begin_ev = [e for e in hitters if e[1] == BEGIN]
    end_ev = [e for e in hitters if e[1] == END]

    problems = []
    notes = []

    # ---- 1. 段数 ----
    if instant_cfg and len(hit_ev) != len(instant_cfg):
        problems.append(f'instant 段：配置 {len(instant_cfg)} 段 / 骨架 hit {len(hit_ev)} 个')
    if not instant_cfg and hit_ev:
        notes.append(f'骨架里有 {len(hit_ev)} 个 hit，但配置没有 instant 段（多余）')
    if sweep_cfg:
        if len(begin_ev) != len(sweep_cfg):
            problems.append(f'sweep 段：配置 {len(sweep_cfg)} 段 / 骨架 hitBegin {len(begin_ev)} 个')
        if len(end_ev) != len(sweep_cfg):
            problems.append(f'sweep 段：配置 {len(sweep_cfg)} 段 / 骨架 hitEnd {len(end_ev)} 个')
    elif begin_ev or end_ev:
        notes.append('骨架里有 hitBegin/hitEnd，但配置没有 sweep 段（多余）')

    # ---- 2. begin/end 配对 ----
    begin_by_seg = {}
    for t, _, seg in begin_ev:
        begin_by_seg.setdefault(seg, []).append(t)
    end_by_seg = {}
    for t, _, seg in end_ev:
        end_by_seg.setdefault(seg, []).append(t)
    for seg, times in begin_by_seg.items():
        if seg not in end_by_seg:
            problems.append(f'hitBegin(int={seg}) 没有配对的 hitEnd')
        elif len(times) > 1:
            problems.append(f'hitBegin(int={seg}) 出现了 {len(times)} 次')
    for seg in end_by_seg:
        if seg not in begin_by_seg:
            problems.append(f'hitEnd(int={seg}) 没有配对的 hitBegin')

    # ---- 3. 段号连续性 ----
    segs = sorted(set(list(begin_by_seg) + list(end_by_seg) + [e[2] for e in hit_ev]))
    expect = list(range(1, len(segs) + 1))
    if segs and segs != expect:
        problems.append(f'事件段号不连续：{segs}（应为 1..{len(segs)}）')

    # ---- 4. 时间窗 ----
    if duration > 0:
        for t, name, seg in hitters:
            if t < EDGE_LIMIT:
                problems.append(f'{name}(int={seg}) 在 {t * 1000:.0f}ms，太靠近动作开头（<{EDGE_LIMIT * 1000:.0f}ms）')
            if t > duration - EDGE_LIMIT:
                problems.append(f'{name}(int={seg}) 在 {t * 1000:.0f}ms，超出动作尾部余量（时长 {duration * 1000:.0f}ms）')

    # ---- 5. 相邻间隔 ----
    for name, group in ((HIT, hit_ev), (BEGIN, begin_ev), (END, end_ev)):
        times = sorted(t for t, _, _ in group)
        for a, b in zip(times, times[1:]):
            if b - a < MIN_GAP - 1e-9:
                problems.append(f'两个 {name} 只隔 {(b - a) * 1000:.0f}ms（要求 ≥{MIN_GAP * 1000:.0f}ms）')

    # ---- 6. 区间顺序 ----
    for seg, times in begin_by_seg.items():
        if seg in end_by_seg and times and end_by_seg[seg]:
            if end_by_seg[seg][0] <= times[0]:
                problems.append(f'int={seg} 的 hitEnd({end_by_seg[seg][0] * 1000:.0f}ms) 不晚于 hitBegin({times[0] * 1000:.0f}ms)')

    if problems:
        return ERROR, '；'.join(problems), hitters
    if notes:
        return WARN, '；'.join(notes), hitters
    return OK, '', hitters


def describe_events(hitters, begin_by_seg):
    if not hitters:
        return '（无）'
    parts = []
    for t, name, seg in hitters:
        parts.append(f'{name}#{seg}@{t * 1000:.0f}ms')
    return '  '.join(parts)


# --------------------------------------------------------------------- 主流程

def collect(only=None):
    skills = load_config_rows('skill')
    hits = load_config_rows('hit')
    spine_rows = load_config_rows('spine')

    # (charId, slot) → 配置段
    by_skill = {}
    for h in hits:
        key = (h.get('charId'), int(h.get('slot', 0)))
        by_skill.setdefault(key, []).append(h)

    rows = []
    for s in skills:
        char_id = s.get('charId')
        slot = int(s.get('slot', 0))
        if only and char_id != only:
            continue
        anim_name = s.get('anim') or ''
        cfg = by_skill.get((char_id, slot), [])
        if not cfg:
            continue

        skel_path, kind = find_skeleton(char_id, spine_rows)
        if not skel_path:
            rows.append({
                'charId': char_id, 'slot': slot, 'anim': anim_name,
                'duration': 0, 'events': '（找不到骨架）', 'segments': len(cfg),
                'status': ERROR, 'detail': 'spine.json 里的 path 指向的骨架不存在',
            })
            continue

        if kind == 'skel':
            rows.append({
                'charId': char_id, 'slot': slot, 'anim': anim_name,
                'duration': 0, 'events': '（.skel 无法校验）', 'segments': len(cfg),
                'status': WARN, 'detail': '二进制骨架无法脚本校验，建议美术另导一份 JSON 供核对',
            })
            continue

        skel = load_json(skel_path)
        anim = (skel.get('animations') or {}).get(anim_name)
        if not anim:
            rows.append({
                'charId': char_id, 'slot': slot, 'anim': anim_name,
                'duration': 0, 'events': '（骨架里没有这个动作）', 'segments': len(cfg),
                'status': ERROR, 'detail': f'{os.path.basename(skel_path)} 里找不到动画 "{anim_name}"',
            })
            continue

        duration = anim_duration(anim)
        events = anim_events(anim)
        hitters = [e for e in events if e[1] in EVENT_NAMES]
        begin_by_seg = {}
        for t, _, seg in hitters:
            if _ == BEGIN:
                begin_by_seg.setdefault(seg, []).append(t)
        status, detail, _h = check_skill(char_id, slot, anim_name, events, duration, cfg)
        rows.append({
            'charId': char_id, 'slot': slot, 'anim': anim_name,
            'duration': duration,
            'events': describe_events(hitters, begin_by_seg),
            'segments': len(cfg),
            'status': status, 'detail': detail,
        })
    return rows


def print_table(rows):
    w = (10, 5, 16, 9, 46, 5)
    head = ('角色', '槽', '动作', '时长', '骨架事件', '段数')
    print(f'{head[0]:<{w[0]}} {head[1]:<{w[1]}} {head[2]:<{w[2]}} '
          f'{head[3]:>{w[3]}} {head[4]:<{w[4]}} {head[5]:>{w[5]}}  状态')
    print('-' * 118)
    for r in rows:
        dur = f'{r["duration"] * 1000:.0f}ms' if r['duration'] > 0 else '-'
        ev = r['events']
        if len(ev) > w[4]:
            ev = ev[:w[4] - 1] + '…'
        print(f'{r["charId"]:<{w[0]}} {r["slot"]:<{w[1]}} {r["anim"]:<{w[2]}} '
              f'{dur:>{w[3]}} {ev:<{w[4]}} {r["segments"]:>{w[5]}}  {r["status"]}')
    print()
    bad = [r for r in rows if r['status'] == ERROR]
    warn = [r for r in rows if r['status'] == WARN]
    for r in bad:
        print(f'  ✗ {r["charId"]} 槽{r["slot"]} ({r["anim"]})：{r["detail"]}')
    for r in warn:
        print(f'  ! {r["charId"]} 槽{r["slot"]} ({r["anim"]})：{r["detail"]}')
    print()
    print(f'共 {len(rows)} 条：通过 {len(rows) - len(bad) - len(warn)} / '
          f'提示 {len(warn)} / 错误 {len(bad)}')
    return len(bad)


def to_markdown(rows):
    lines = ['# 打击点对账表', '',
             '| 角色 | 槽 | 动作 | 时长 | 骨架事件 | 配置段数 | 状态 | 说明 |',
             '|---|---|---|---|---|---|---|---|']
    for r in rows:
        dur = f'{r["duration"] * 1000:.0f}ms' if r['duration'] > 0 else '-'
        lines.append(
            f'| {r["charId"]} | {r["slot"]} | {r["anim"]} | {dur} | '
            f'{r["events"]} | {r["segments"]} | {r["status"]} | {r["detail"]} |'
        )
    return '\n'.join(lines) + '\n'


def main():
    ap = argparse.ArgumentParser(description='打击点：骨架帧事件 ↔ hit.json 对账')
    ap.add_argument('--check', action='store_true', help='只校验，有问题退出码 1')
    ap.add_argument('--json', action='store_true', help='输出 JSON（机器可读）')
    ap.add_argument('--only', help='只看某个角色 id')
    ap.add_argument('--md', help='另存一份 markdown 表格')
    args = ap.parse_args()

    rows = collect(args.only)
    if not rows:
        print('没有找到任何「配置了打击点」的技能')
        return 0

    if args.json:
        print(json.dumps(rows, ensure_ascii=False, indent=1))
    else:
        bad = print_table(rows)

    if args.md:
        with open(args.md, 'w', encoding='utf-8') as f:
            f.write(to_markdown(rows))
        print(f'已写入 {args.md}')

    if args.check:
        bad = sum(1 for r in rows if r['status'] == ERROR)
        if bad:
            print(f'\n✗ {bad} 条必须修的问题（见上）')
            return 1
        print('\n✔ 全部通过')
    return 0


if __name__ == '__main__':
    sys.exit(main())
