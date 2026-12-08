#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打击点导入工具 —— 骨架帧事件 → 打击点表（hit.xlsx / hit打击点.xlsx）

分工
----
    spine-events.py       校验：骨架与配表对不上就拦（只管报告，不改文件）
    spine-hit-import.py   导入：把骨架里的打击点搬进配表（本文件）

两者读同一套事件，骨架解析直接复用 spine-events.py 的实现，不写第二份。

为什么不是「导出覆盖」
----------------------
配表里最贵的不是时刻，是策划填的 e1~e4 / shake / length / targetPolicy。
美术改一次动画节奏就把整组效果冲掉，这个工具没人会用第二次。
所以这里是**增量合并**：主键 (charId, slot, hit)，效果列永远不会凭空消失。

段号是位置，不是身份
--------------------
匹配规则是「第 N 个事件 ↔ 第 N 段」，最容易解释也最容易预测：

    段数变多  → 原段 1..M 原样保留，多出来的追加在末尾、效果留空等策划填
    段数变少  → 保留前 N 段，多余的行丢掉（原文备份进状态文件，可人工捞回）

代价是「中间插段」时，后面各段的效果会整体后移一位。运行时不会报错，肉眼也
很难立刻发现 —— 所以工具会把每段的「时刻从多少变到多少」逐行打印，段数一变
就打 ⚠，让人看得见。这正是 spine-events.py 存在的意义：发现靠工具，判断靠人。

三道安全门（都是为了不动已经配好的数据）
----------------------------------------
1. 骨架里 0 个事件 → 这条技能一个字都不改。
   否则跑一次就把 at 清空、切成事件模式，而骨架又没有事件，技能会退化成
   「动作末尾集中爆伤害」——伤害还在，时机全错，比不导更糟。
2. 当前是毫秒模式（at 有值）→ 默认跳过。
   正在手调时机的技能不该被悄悄接管；确认要切，加 --to-event。
3. 只改「骨架有事件且要导入」的那几条技能。其它角色、其它技能的行原样搬过去。

关于 .skel
----------
二进制骨架读不了（见 spine-events.py 的说明）。这类角色请美术在 Spine 里
「导出 JSON」时顺便存一份到同目录，命名 <角色>.events.json —— runtime 仍然
加载 .skel，这份副本只给工具读。工具会自动优先找它。

用法
----
    python tools/spine-hit-import.py                     # 预览，不写盘
    python tools/spine-hit-import.py --write             # 写入 hit.xlsx
    python tools/spine-hit-import.py --only lvbu         # 只处理一个角色
    python tools/spine-hit-import.py --to-event --write  # 连同毫秒模式的技能一起切
    python tools/spine-hit-import.py --keep-orphan       # 减段时不删多余行（保留报警）
    python tools/spine-hit-import.py --json              # 机器可读

退出码
------
    0  正常（含「没东西可导入」）
    1  有必须处理的错误（骨架缺失 / 动作不存在 / 写盘失败）
"""

import argparse
import importlib.util
import json
import os
import shutil
import sys
from copy import copy
from datetime import datetime

try:
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter
except ImportError:  # 交给 main 给出人话提示
    load_workbook = None
    get_column_letter = None

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_DIR = os.path.join(ROOT, 'assets', 'resources', 'config')
SPINE_DIR = os.path.join(ROOT, 'assets', 'spine')
TPL_DIR = os.path.join(ROOT, 'config-templates')
STATE = os.path.join(TPL_DIR, 'spine-hit-state.json')

# 表文件名可能是 hit.xlsx，也可能是 hit打击点.xlsx（中文后缀给人看，程序认前缀）。
# 路径解析复用 schema.py 的规则，免得两个工具各有一套「哪份才算正表」的判断。
sys.path.insert(0, os.path.join(TPL_DIR, 'script'))
import schema  # noqa: E402

_HIT_HITS = schema.xlsx_candidates(TPL_DIR, 'hit')
XLSX = _HIT_HITS[0] if _HIT_HITS else os.path.join(TPL_DIR, 'hit' + schema.XLSX_EXT)
#: 有两份都像打击点表时不在 import 阶段炸（测试会替换 XLSX），由 main 报清楚
XLSX_AMBIGUOUS = _HIT_HITS[1:]

HIT = 'hit'
BEGIN = 'hitBegin'
END = 'hitEnd'

DATA_START = 4        # 三行表头之后
HEADER_NAME_ROW = 2   # 第 2 行是字段名

#: 身份与时刻列由工具决定；其余列是策划的，合并时一律原样继承
IDENTITY = ('charId', 'slot', 'hit', 'kind', 'at', 'begin', 'end')

#: 新旧时刻差超过这个值就提示（毫秒）。低于它的抖动是「美术微调节奏」，正常
SHIFT_WARN_MS = 150


def _load_spine_events():
    """按路径加载同目录的 spine-events.py（文件名带连字符，不能直接 import）。

    只取它的骨架解析与时长推断，避免两份实现慢慢分叉。
    """
    path = os.path.join(HERE, 'spine-events.py')
    spec = importlib.util.spec_from_file_location('spine_events', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


SE = _load_spine_events()


# --------------------------------------------------------------------- IO

def load_json(path):
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def load_rows(name):
    p = os.path.join(CONFIG_DIR, name + '.json')
    if not os.path.exists(p):
        sys.exit(f'缺少配置：{p}')
    return load_json(p).get('rows', [])


def blank(v):
    return v is None or str(v).strip() == ''


def as_int(v, default=0):
    if blank(v):
        return default
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return default


# ----------------------------------------------------------------- 骨架定位

def find_skeleton(char_id, spine_rows):
    """返回 (路径, 类型)。类型：json / events-json / skel / None

    .events.json 优先于 .skel：它是美术为工具额外导的副本，内容与骨架一致；
    runtime 那边仍然加载 .skel，这里只读事件。
    """
    row = next((r for r in spine_rows if r.get('id') == char_id), None)
    if not row:
        return None, None
    rel = row.get('path') or f'{char_id}/{char_id}'
    base = os.path.join(SPINE_DIR, *rel.split('/'))
    for suffix, kind in (('.json', 'json'), ('.events.json', 'events-json')):
        if os.path.exists(base + suffix):
            return base + suffix, kind
    if os.path.exists(base + '.skel'):
        return base + '.skel', 'skel'
    return None, None


# --------------------------------------------------------------- 事件 → 段

def parse_segments(events):
    """把时间序事件折成「段」列表。

    hit        → 一个 instant 段
    hitBegin   → 一个 sweep 段（段时刻 = begin 时刻）
    hitEnd     → 只闭合对应的 sweep 段，不产生新段

    配对优先用 int 参数（美术填的段号），没填就按出现顺序配。
    配不上的 hitEnd 单独记下来，由调用方报出来 —— 它是「区间没开头」的硬错误。
    """
    segs = []
    open_by_key = {}
    unkeyed = []
    dangling_end = []

    for t, name, key in events:
        if name == HIT:
            segs.append({'kind': 'instant', 't': t, 't_end': None, 'int': key})
        elif name == BEGIN:
            s = {'kind': 'sweep', 't': t, 't_end': None, 'int': key}
            segs.append(s)
            if key:
                open_by_key.setdefault(key, s)
            else:
                unkeyed.append(s)
        elif name == END:
            target = open_by_key.pop(key, None) if key else None
            if target is None and unkeyed:
                target = unkeyed.pop(0)
            if target is None and len(open_by_key) == 1:
                # 只剩一个没闭合的，int 对不上也认它（美术漏填 int 的常见情况）
                target = next(iter(open_by_key.values()))
                open_by_key.clear()
            if target is None:
                dangling_end.append((t, key))
            else:
                target['t_end'] = t

    segs.sort(key=lambda s: s['t'])
    return segs, dangling_end


# ------------------------------------------------------------------- 合并

def is_ms_mode(rows):
    """至少有一行填了 at → 这个技能还在静态毫秒模式。"""
    return any(not blank(r.get('at')) for r in rows)


def merge_skill(char_id, slot, old_rows, segs, state_segs, keep_orphan):
    """按顺序匹配合并一条技能。返回 (新行列表, 说明列表, 被丢掉的行)。"""
    notes = []
    out = []

    for i, seg in enumerate(segs):
        from_old = i < len(old_rows)
        if from_old:
            row = dict(old_rows[i])
            origin = f'原段{as_int(old_rows[i].get("hit"), i + 1)}'
        else:
            row = {'charId': char_id, 'slot': slot}
            origin = '新增'

        row['charId'] = char_id
        row['slot'] = slot
        row['hit'] = i + 1
        row['kind'] = seg['kind']
        # 事件模式下时刻不落表：at / begin / end 全部留空，
        # 运行时按帧事件顺序配对。表里填了反而会切回毫秒模式。
        row['at'] = None
        row['begin'] = None
        row['end'] = None

        old_hit = as_int(old_rows[i].get('hit'), 0) if from_old else 0
        old_at = old_rows[i].get('at') if from_old else None
        old_ms = _old_ms(old_hit, old_at, state_segs)
        new_ms = seg['t'] * 1000.0
        shift = None if old_ms is None else new_ms - old_ms
        notes.append({
            'seg': i + 1,
            'kind': seg['kind'],
            'ms': new_ms,
            'end_ms': None if seg['t_end'] is None else seg['t_end'] * 1000.0,
            'origin': origin,
            'shift': shift,
            'int': seg['int'],
            'effects': _effects_text(row),
        })
        out.append(row)

    # 骨架段数比配置少：多出来的行怎么办？
    #   默认丢弃，但原文存进状态文件的 orphans —— 配表里的效果是人手填的，
    #   删掉容易，重新想出来很难。想整体保留就带 --keep-orphan。
    extra = list(old_rows[len(segs):])
    dropped = [] if keep_orphan else extra
    for r in extra:
        notes.append({
            'seg': as_int(r.get('hit')),
            'kind': None,
            'ms': None,
            'end_ms': None,
            'origin': '保留（骨架已无此段）' if keep_orphan else '丢弃（骨架已无此段）',
            'shift': None,
            'int': None,
            'effects': _effects_text(r),
        })
        if keep_orphan:
            kept = dict(r)
            kept['charId'] = char_id
            kept['slot'] = slot
            out.append(kept)
    return out, notes, dropped


def _old_ms(seg_no, at_cell, state_segs):
    """这一段的「上一次时刻」：优先状态快照，其次表里的 at（毫秒模式）。"""
    for s in state_segs or []:
        if as_int(s.get('seg')) == seg_no and not blank(s.get('t')):
            return float(s['t']) * 1000.0
    if not blank(at_cell):
        return float(as_int(at_cell))
    return None


def _effects_text(row):
    parts = [str(row[f'e{i}']) for i in range(1, 5) if not blank(row.get(f'e{i}'))]
    return ' '.join(parts) if parts else '—'


# ------------------------------------------------------------------ 读 xlsx

def read_hit_sheet():
    """返回 (行列表, 表头字段名列表)。行是 dict，键为字段名。"""
    if load_workbook is None:
        sys.exit('需要 openpyxl：python -m pip install openpyxl')
    if not os.path.exists(XLSX):
        sys.exit(f'找不到配表：{XLSX}')
    wb = load_workbook(XLSX, data_only=True)
    ws = wb[wb.sheetnames[0]]
    rows = list(ws.iter_rows(values_only=True))
    if len(rows) < HEADER_NAME_ROW:
        sys.exit(f'{os.path.basename(XLSX)} 不像三行表头的模板，请先跑「生成模板.bat」')

    header = [str(c).strip() if c is not None else '' for c in rows[HEADER_NAME_ROW - 1]]
    while header and header[-1] == '':
        header.pop()

    out = []
    for r in rows[DATA_START - 1:]:
        rec = {header[i]: (r[i] if i < len(r) else None) for i in range(len(header))}
        if blank(rec.get('charId')):
            continue
        out.append(rec)
    return out, header


def write_hit_sheet(rows, header):
    """重写数据区，表头与样式原样保留。

    不用 gen-templates 重建整本：那会把规则页、列宽、人工调过的格式一起重置。
    这里只动第 4 行往下，其余一概不碰。
    """
    wb = load_workbook(XLSX)
    ws = wb[wb.sheetnames[0]]
    ncol = len(header)

    # 删行会把样式一起删掉，先把第 4 行（数据首行）的样式拷出来当模板
    tpl = None
    if ws.max_row >= DATA_START:
        tpl = [copy(ws.cell(DATA_START, c)._style) for c in range(1, ncol + 1)]
    if ws.max_row >= DATA_START:
        ws.delete_rows(DATA_START, ws.max_row - DATA_START + 1)

    for i, r in enumerate(rows):
        rr = DATA_START + i
        for ci, name in enumerate(header, start=1):
            v = r.get(name)
            cell = ws.cell(row=rr, column=ci, value=None if blank(v) else v)
            if tpl:
                cell._style = copy(tpl[ci - 1])

    last = DATA_START + len(rows) - 1
    if last >= DATA_START:
        ws.auto_filter.ref = f'A{HEADER_NAME_ROW}:{get_column_letter(ncol)}{last}'
    wb.save(XLSX)


# ------------------------------------------------------------------ 状态

def load_state():
    if not os.path.exists(STATE):
        return {'version': 1, 'skills': {}, 'orphans': {}}
    try:
        d = load_json(STATE)
    except Exception:
        return {'version': 1, 'skills': {}, 'orphans': {}}
    d.setdefault('version', 1)
    d.setdefault('skills', {})
    d.setdefault('orphans', {})
    return d


def save_state(state):
    with open(STATE, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write('\n')


def backup_xlsx():
    """写盘前留一份原件。

    配表是多人共用的，一次误操作可能把几周的效果冲掉。备份文件名带时间戳、
    与项目里既有的 .backup 目录同规格，出问题时直接 cp 回来即可。
    """
    ts = datetime.now().strftime('%Y%m%d-%H%M%S')
    d = os.path.join(ROOT, 'config-templates', '.backup', f'{ts}-hit-import')
    os.makedirs(d, exist_ok=True)
    shutil.copy2(XLSX, os.path.join(d, os.path.basename(XLSX)))
    return d


# ------------------------------------------------------------------ 主流程

def collect(args):
    skills = load_rows('skill')
    spine_rows = load_rows('spine')
    existing, header = read_hit_sheet()
    state = load_state()

    by_skill = {}
    for r in existing:
        by_skill.setdefault((r.get('charId'), as_int(r.get('slot'))), []).append(r)
    for k in by_skill:
        by_skill[k].sort(key=lambda r: as_int(r.get('hit')))

    results = []
    for s in skills:
        char_id = s.get('charId')
        slot = as_int(s.get('slot'))
        if args.only and char_id != args.only:
            continue
        anim = (s.get('anim') or '').strip()
        if not anim:
            continue

        old = by_skill.get((char_id, slot), [])
        item = {
            'charId': char_id, 'slot': slot, 'anim': anim,
            'name': s.get('name') or '', 'old': old,
            'status': 'skip', 'message': '', 'notes': [], 'dropped': [],
        }

        path, kind = find_skeleton(char_id, spine_rows)
        if not path:
            item.update(status='error', message='spine.json 指向的骨架不存在')
            results.append(item)
            continue
        if kind == 'skel':
            item.update(
                status='error',
                message='骨架是 .skel，读不到事件；请美术另导一份 '
                        f'{os.path.basename(path)[:-5]}.events.json 到同目录',
            )
            results.append(item)
            continue

        skel = load_json(path)
        anim_data = (skel.get('animations') or {}).get(anim)
        if not anim_data:
            item.update(status='error',
                        message=f'{os.path.basename(path)} 里没有动作 "{anim}"')
            results.append(item)
            continue

        duration = SE.anim_duration(anim_data)
        events = [e for e in SE.anim_events(anim_data) if e[1] in (HIT, BEGIN, END)]
        if not events:
            # 安全门 1：骨架没事件，一个字都不改
            item.update(status='no-event',
                        message=f'骨架里没有 hit 事件（动作 {duration * 1000:.0f}ms）')
            results.append(item)
            continue

        segs, dangling = parse_segments(events)
        if not segs:
            item.update(status='error', message='只有 hitEnd，没有 hitBegin／hit —— 区间没开头')
            results.append(item)
            continue
        if dangling:
            item['message'] = '存在没有配对的 hitEnd：' + \
                '、'.join(f'{t * 1000:.0f}ms' for t, _ in dangling)

        # 安全门 2：毫秒模式的技能默认不接管
        if old and is_ms_mode(old) and not args.to_event:
            item.update(status='skip-ms',
                        message='当前是毫秒模式（at 有值），要切成帧事件请加 --to-event')
            results.append(item)
            continue

        key = f'{char_id}|{slot}'
        state_segs = (state['skills'].get(key) or {}).get('segments')
        new_rows, notes, dropped = merge_skill(
            char_id, slot, old, segs, state_segs, args.keep_orphan)
        item.update(status='import', notes=notes, dropped=dropped, _rows=new_rows,
                    segments=[{'seg': s + 1, 'kind': v['kind'], 't': v['t']}
                              for s, v in enumerate(segs)],
                    duration=duration, n_old=len(old), n_new=len(segs))
        # 事件里的 int 与顺序对不上：美术可能复制了上一段的 key 忘了改
        bad_int = [n for n in notes if n['int'] and n['int'] != n['seg']]
        if bad_int:
            extra = '事件 int 参数与顺序不一致：' + \
                '、'.join(f'int={n["int"]} 实际第 {n["seg"]} 个' for n in bad_int)
            item['message'] = (item['message'] + '；' if item['message'] else '') + extra
        results.append(item)

    return results, header, state, existing


def print_report(results, wrote):
    def dur(ms):
        return f'{ms:.0f}ms'

    todo = [r for r in results if r['status'] == 'import']
    changed = [r for r in todo if _is_changed(r)]
    no_event = [r for r in results if r['status'] == 'no-event']
    skipped = [r for r in results if r['status'] == 'skip-ms']
    errors = [r for r in results if r['status'] == 'error']

    print(f'扫描 {len(results)} 条技能')
    print(f'  可导入 {len(todo)}  其中段数变化 {len(changed)}  '
          f'骨架无事件 {len(no_event)}  毫秒模式跳过 {len(skipped)}  错误 {len(errors)}')
    print()

    for r in todo:
        flag = '  ⚠ 段数变了' if _is_changed(r) else ''
        changed_skill = _is_changed(r)
        print(f'[{r["charId"]} 槽{r["slot"]} {r["name"]}] 动作 {r["anim"]}  '
              f'{dur(r["duration"] * 1000)}{flag}')
        if changed_skill:
            print(f'    段数 {r["n_old"]} → {r["n_new"]}')
        for n in r['notes']:
            if n['ms'] is None:
                print(f'    段{n["seg"]}  {n["origin"]}  原效果 {n["effects"]}')
                continue
            shift = ''
            # 段数一变，所有非零偏移都要摆出来：正是这些「看起来只差一点点」的
            # 段，最容易被当成没问题而漏掉核对。
            if n['shift'] is not None and (abs(n['shift']) >= SHIFT_WARN_MS or changed_skill):
                if abs(n['shift']) >= 1:
                    shift = f'  时刻 {n["shift"]:+.0f}ms'
            t = dur(n['ms'])
            if n['end_ms'] is not None:
                t = f'{dur(n["ms"])}~{dur(n["end_ms"])}'
            kind = 'sweep' if n['kind'] == 'sweep' else ''
            print(f'    段{n["seg"]}  {t:<16}{kind:<6}{n["origin"]:<22}'
                  f'效果 {n["effects"]}{shift}')
        if r['message']:
            print(f'    ! {r["message"]}')
        print()

    if changed:
        print('⚠ 以下技能的段数变了。效果按「段号顺序」继承，中间插段会让后面各段'
              '整体后移一位，请逐行核对上面的时刻变化：')
        for r in changed:
            print(f'    {r["charId"]} 槽{r["slot"]} {r["name"]}：{r["n_old"]} → {r["n_new"]} 段')
        print()

    for r in skipped:
        print(f'  - {r["charId"]} 槽{r["slot"]} {r["name"]}：{r["message"]}')
    for r in errors:
        print(f'  ✗ {r["charId"]} 槽{r["slot"]} {r["name"]}：{r["message"]}')

    if no_event:
        print()
        print(f'  {len(no_event)} 条技能的骨架里一个 hit 事件都没有，未改动。')
        print('  这些技能仍按表里的 at 毫秒运行；等美术埋好事件再跑一次本工具即可切换。')

    print()
    if wrote:
        print(f'✔ 已写入 {os.path.relpath(XLSX, ROOT)}')
        print('  下一步：python config-templates/script/export-config.py --only hit   （先预览）')
    else:
        print('预览模式，未写入。确认无误后加 --write 落盘。')


def _is_changed(r):
    return r.get('n_old') != r.get('n_new')


def main():
    ap = argparse.ArgumentParser(description='打击点导入：骨架帧事件 → 打击点表（增量合并）')
    ap.add_argument('--write', action='store_true', help='写入打击点表（默认只预览）')
    ap.add_argument('--only', help='只处理某个角色 id')
    ap.add_argument('--to-event', action='store_true',
                    help='连毫秒模式（at 有值）的技能也切成帧事件；默认跳过')
    ap.add_argument('--keep-orphan', action='store_true',
                    help='骨架段数变少时保留多余的行（默认丢弃并备份到状态文件）')
    ap.add_argument('--json', action='store_true', help='输出 JSON（机器可读）')
    args = ap.parse_args()

    if XLSX_AMBIGUOUS:
        names = ' / '.join(os.path.basename(p) for p in [XLSX] + XLSX_AMBIGUOUS)
        sys.exit(f'config-templates 里有 {1 + len(XLSX_AMBIGUOUS)} 份打击点表：{names}\n'
                 f'  只留一份（hit.xlsx 或 hit中文.xlsx）再跑，否则改哪份都不确定')

    results, header, state, existing = collect(args)

    if args.json:
        slim = []
        for r in results:
            c = {k: v for k, v in r.items() if k not in ('old', 'dropped')}
            slim.append(c)
        print(json.dumps(slim, ensure_ascii=False, indent=1))
    else:
        print_report(results, args.write)

    errors = [r for r in results if r['status'] == 'error']
    todo = [r for r in results if r['status'] == 'import']

    if args.write and todo:
        new_rows = _assemble(results, existing)
        bak = backup_xlsx()
        write_hit_sheet(new_rows, header)
        _touch_state(state, results)
        save_state(state)
        if not args.json:
            print(f'\n已重排 {len(new_rows)} 行，其中 {len(todo)} 条技能由骨架重建。')
            print(f'原件已备份到 {os.path.relpath(bak, ROOT)}')

    return 1 if errors else 0


def _assemble(results, existing):
    """导入的技能换成新行，其余所有行原样保留，按 (charId, slot, hit) 排序。

    ★ 必须从**完整原表**出发再剔除，不能只遍历 results：
      带 --only 时 results 里没有别的角色，照着拼会把它们整片删掉。
    """
    rebuilt = {(r['charId'], as_int(r['slot'])): r['_rows']
               for r in results if r['status'] == 'import'}

    out = []
    for row in existing:
        key = (row.get('charId'), as_int(row.get('slot')))
        if key in rebuilt:
            continue
        out.append(row)
    for rows in rebuilt.values():
        out.extend(rows)

    out.sort(key=lambda x: (str(x.get('charId')), as_int(x.get('slot')), as_int(x.get('hit'))))
    return out


def _touch_state(state, results):
    now = datetime.now().isoformat(timespec='seconds')
    for r in results:
        if r['status'] != 'import':
            continue
        key = f'{r["charId"]}|{r["slot"]}'
        state['skills'][key] = {
            'anim': r['anim'],
            'importedAt': now,
            'segments': r.get('segments', []),
        }
        if r['dropped']:
            state['orphans'][key] = {
                'anim': r['anim'],
                'at': now,
                'rows': [{k: (None if blank(v) else v) for k, v in row.items()}
                         for row in r['dropped']],
            }
        elif key in state['orphans']:
            state['orphans'].pop(key)


if __name__ == '__main__':
    try:
        from openpyxl import load_workbook  # noqa: F401
    except ImportError:
        load_workbook = None
    sys.exit(main())
