#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""spine-hit-import.py 的自测：证明「增量合并」真的保护了已配数据

    python tools/__probe-test/test-hit-import.py

全部在临时目录里跑：临时配表 + 临时骨架 + 临时状态文件，不碰工程里的真数据。
每条用例都问同一件事 —— **跑完之后，不该变的行有没有变**。
"""

import contextlib
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile

from openpyxl import Workbook, load_workbook

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
MOD = os.path.join(ROOT, 'tools', 'spine-hit-import.py')
SCHEMA = os.path.join(ROOT, 'config-templates', 'script', 'schema.py')


def _load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


m = _load(MOD, 'hit_import')
schema = _load(SCHEMA, 'cfg_schema')
COLS = [c[0] for c in schema.TABLES['hit']['cols']]

passed = 0
failed = []


def ok(name, cond, extra=''):
    global passed
    if cond:
        passed += 1
        print(f'  ✓ {name}')
    else:
        failed.append(name)
        print(f'  ✗ {name}  {extra}')


# ------------------------------------------------------------------ 沙箱

def skel(anim_events, duration=1.5, anim='attack_1'):
    """最小骨架：靠最后一帧关键帧表示时长（spine-events 就是这么推断的）。"""
    return {
        'skeleton': {'spine': '3.8'},
        'events': {'hit': {}, 'hitBegin': {}, 'hitEnd': {}},
        'animations': {
            anim: {
                'bones': {'root': {'rotate': [{'time': 0}, {'time': duration, 'angle': 0}]}},
                'events': anim_events,
            },
        },
    }


def hit(t, seg=0):
    return {'time': t, 'name': 'hit', 'int': seg}


def hbegin(t, seg):
    return {'time': t, 'name': 'hitBegin', 'int': seg}


def hend(t, seg):
    return {'time': t, 'name': 'hitEnd', 'int': seg}


def build_xlsx(path, rows):
    wb = Workbook()
    ws = wb.active
    ws.title = '打击点'
    for i, c in enumerate(COLS, start=1):
        ws.cell(1, i, c)
        ws.cell(2, i, c)
        ws.cell(3, i, 'string')
    for ri, r in enumerate(rows, start=4):
        for ci, c in enumerate(COLS, start=1):
            v = r.get(c)
            ws.cell(ri, ci, None if v in ('', None) else v)
    wb.create_sheet('配置规则')['A1'] = '规则页（应始终保留）'
    wb.save(path)


def read_xlsx(path):
    wb = load_workbook(path, data_only=True)
    ws = wb['打击点']
    rows = list(ws.iter_rows(values_only=True))
    header = [c for c in rows[1]]
    out = []
    for r in rows[3:]:
        if r[0] is None:
            continue
        out.append({header[i]: r[i] for i in range(len(header))})
    return out, wb


def sandbox(skills, spine, skeletons, rows, state=None):
    """造一个隔离环境，把模块的路径全指进去。返回临时目录。"""
    tmp = tempfile.mkdtemp(prefix='hit-import-')
    cfg = os.path.join(tmp, 'config')
    sp = os.path.join(tmp, 'spine')
    os.makedirs(cfg)
    os.makedirs(sp)

    with open(os.path.join(cfg, 'skill.json'), 'w', encoding='utf-8') as f:
        json.dump({'rows': skills}, f, ensure_ascii=False)
    with open(os.path.join(cfg, 'spine.json'), 'w', encoding='utf-8') as f:
        json.dump({'rows': spine}, f, ensure_ascii=False)

    for char_id, (filename, data) in skeletons.items():
        d = os.path.join(sp, char_id)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, filename), 'w', encoding='utf-8') as f:
            if isinstance(data, str):
                f.write(data)
            else:
                json.dump(data, f, ensure_ascii=False)

    build_xlsx(os.path.join(tmp, 'hit.xlsx'), rows)

    m.ROOT = tmp
    m.CONFIG_DIR = cfg
    m.SPINE_DIR = sp
    m.XLSX = os.path.join(tmp, 'hit.xlsx')
    m.STATE = os.path.join(tmp, 'state.json')
    if state is not None:
        with open(m.STATE, 'w', encoding='utf-8') as f:
            json.dump(state, f, ensure_ascii=False)
    return tmp


def run(args):
    """跑一次 main()，返回 (退出码, 全部打印内容)。"""
    old = sys.argv
    sys.argv = ['spine-hit-import.py'] + args
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            code = m.main()
    finally:
        sys.argv = old
    return code, buf.getvalue()


def skill(char_id, slot=1, anim='attack_1', name='测试技能'):
    return {'charId': char_id, 'slot': slot, 'name': name, 'short': name,
            'anim': anim, 'duration': 0, 'energyCost': 0, 'cooldown': 0,
            'range': 0, 'color': '#fff'}


def spine_row(char_id):
    return {'id': char_id, 'bundle': 'spine', 'path': f'{char_id}/{char_id}'}


def cfg(char_id, slot, seg, e1=None, at=None, kind=None):
    return {'charId': char_id, 'slot': slot, 'hit': seg, 'kind': kind,
            'at': at, 'e1': e1}


def _state_has(key, t):
    if not os.path.exists(m.STATE):
        return False
    with open(m.STATE, encoding='utf-8') as f:
        st = json.load(f)
    segs = (st.get('skills', {}).get(key) or {}).get('segments') or []
    return any(abs((s.get('t') or 0) - t) < 1e-6 for s in segs)


# ================================================================== 用例

print('\n[1] 新技能（表里还没有行）：按事件生成，效果留空等策划填')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.9, 2)]))},
    [],
)
code, text = run(['--write'])
rows, _ = read_xlsx(m.XLSX)
ok('生成 2 行', len(rows) == 2, len(rows))
ok('段号 1、2', [r['hit'] for r in rows] == [1, 2], [r['hit'] for r in rows])
ok('kind 全为 instant', {r['kind'] for r in rows} == {'instant'})
ok('at 留空（走帧事件，不落毫秒）', all(r['at'] is None for r in rows), [r['at'] for r in rows])
ok('效果列为空', all(r['e1'] is None for r in rows))
ok('状态文件记录了时刻', _state_has('A|1', 0.3))
shutil.rmtree(tmp, ignore_errors=True)


print('\n[2] 段数不变：时刻跟着动画走，效果一个都不能动')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.31, 1), hit(0.92, 2)]))},
    [cfg('A', 1, 1, 'dmg:100'), cfg('A', 1, 2, 'dmg:200')],
)
run(['--write'])
rows, _ = read_xlsx(m.XLSX)
ok('仍是 2 行', len(rows) == 2, len(rows))
ok('第 1 段效果不变', rows[0]['e1'] == 'dmg:100', rows[0]['e1'])
ok('第 2 段效果不变', rows[1]['e1'] == 'dmg:200', rows[1]['e1'])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[3] 中间插段：按段号顺序继承，多出来的追加在末尾并打 ⚠')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.6, 2), hit(0.9, 3), hit(1.5, 4)]))},
    [cfg('A', 1, 1, 'dmg:100'), cfg('A', 1, 2, 'dmg:200'), cfg('A', 1, 3, 'dmg:300')],
    state={'version': 1, 'skills': {'A|1': {'anim': 'attack_1', 'segments': [
        {'seg': 1, 'kind': 'instant', 't': 0.3},
        {'seg': 2, 'kind': 'instant', 't': 0.9},
        {'seg': 3, 'kind': 'instant', 't': 1.5},
    ]}}, 'orphans': {}},
)
code, text = run(['--write'])
rows, _ = read_xlsx(m.XLSX)
ok('变成 4 行', len(rows) == 4, len(rows))
ok('原段 1、2、3 的效果依次保留', [r['e1'] for r in rows[:3]] == ['dmg:100', 'dmg:200', 'dmg:300'],
   [r['e1'] for r in rows[:3]])
ok('新增的第 4 段效果为空', rows[3]['e1'] is None, rows[3]['e1'])
ok('报告里打了「段数变了」', '段数变了' in text or '段数 3 → 4' in text)
ok('报告里标出了时刻偏移', '时刻 +' in text or '时刻 -' in text, text[-400:])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[4] 减段：保留还在的段，多余的丢弃并原文备份进状态文件')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.9, 2)]))},
    [cfg('A', 1, 1, 'dmg:100'), cfg('A', 1, 2, 'dmg:200'),
     cfg('A', 1, 3, 'dmg:300'), cfg('A', 1, 4, 'dmg:400')],
)
code, text = run(['--write'])
rows, _ = read_xlsx(m.XLSX)
ok('剩 2 行', len(rows) == 2, len(rows))
ok('前两段效果保留', [r['e1'] for r in rows] == ['dmg:100', 'dmg:200'], [r['e1'] for r in rows])
with open(m.STATE, encoding='utf-8') as f:
    st = json.load(f)
orph = (st.get('orphans', {}).get('A|1') or {}).get('rows') or []
ok('被丢弃的 2 行进了 orphans 备份', len(orph) == 2, len(orph))
ok('备份里保留了效果值', [o.get('e1') for o in orph] == ['dmg:300', 'dmg:400'],
   [o.get('e1') for o in orph])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[5] --keep-orphan：不删多余行，只报警')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.9, 2)]))},
    [cfg('A', 1, 1, 'dmg:100'), cfg('A', 1, 2, 'dmg:200'), cfg('A', 1, 3, 'dmg:300')],
)
run(['--write', '--keep-orphan'])
rows, _ = read_xlsx(m.XLSX)
ok('3 行都还在（不删）', len(rows) == 3, len(rows))
ok('第 3 段效果未被清空', rows[2]['e1'] == 'dmg:300', rows[2]['e1'])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[6] 安全门 1：骨架没有 hit 事件 → 一个字都不改')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([]))},
    [cfg('A', 1, 1, 'dmg:100', at=750)],
)
before, _ = read_xlsx(m.XLSX)
run(['--write'])
after, _ = read_xlsx(m.XLSX)
ok('行数不变', len(before) == len(after) == 1)
ok('at 没被清空（仍按毫秒跑）', after[0]['at'] == 750, after[0]['at'])
ok('效果没动', after[0]['e1'] == 'dmg:100', after[0]['e1'])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[6b] 安全门 1 单独成立：事件模式 + 骨架无事件 → 也不能删行')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([]))},
    [cfg('A', 1, 1, 'dmg:100'), cfg('A', 1, 2, 'dmg:200')],
)
before, _ = read_xlsx(m.XLSX)
run(['--write'])
after, _ = read_xlsx(m.XLSX)
ok('行数不变（没被当成「全是孤立段」删掉）', len(before) == len(after) == 2, len(after))
ok('效果没动', [r['e1'] for r in after] == ['dmg:100', 'dmg:200'], [r['e1'] for r in after])
shutil.rmtree(tmp, ignore_errors=True)

print('\n[7] 安全门 2：毫秒模式默认跳过，加 --to-event 才接管')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.9, 2)]))},
    [cfg('A', 1, 1, 'dmg:100', at=300), cfg('A', 1, 2, 'dmg:200', at=900)],
)
code, text = run(['--write'])
rows, _ = read_xlsx(m.XLSX)
ok('默认不接管：at 仍是 300', rows[0]['at'] == 300, rows[0]['at'])
ok('报告写了「毫秒模式」', '毫秒模式' in text, text[-300:])

tmp2 = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.9, 2)]))},
    [cfg('A', 1, 1, 'dmg:100', at=300), cfg('A', 1, 2, 'dmg:200', at=900)],
)
run(['--write', '--to-event'])
rows, _ = read_xlsx(m.XLSX)
ok('--to-event 后 at 清空、切事件模式', all(r['at'] is None for r in rows), [r['at'] for r in rows])
ok('--to-event 也保住了效果', [r['e1'] for r in rows] == ['dmg:100', 'dmg:200'])
shutil.rmtree(tmp, ignore_errors=True)
shutil.rmtree(tmp2, ignore_errors=True)


print('\n[8] sweep：hitBegin/hitEnd 折成一段，begin/end 留空')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hbegin(0.2, 1), hend(0.8, 1)]))},
    [],
)
run(['--write'])
rows, _ = read_xlsx(m.XLSX)
ok('只生成 1 行（hitEnd 不单独占段）', len(rows) == 1, len(rows))
ok('kind = sweep', rows and rows[0]['kind'] == 'sweep', rows[0]['kind'] if rows else None)
ok('begin/end 留空', rows and rows[0]['begin'] is None and rows[0]['end'] is None)
with open(m.STATE, encoding='utf-8') as f:
    st = json.load(f)
ok('状态里记下了区间起点 0.2',
   abs(st['skills']['A|1']['segments'][0]['t'] - 0.2) < 1e-6,
   st['skills']['A|1']['segments'])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[9] 事件 int 参数与顺序不一致 → 报告里点出来')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.9, 3), hit(1.2, 2)]))},
    [],
)
code, text = run([])
ok('提示了 int 不一致', 'int 参数与顺序不一致' in text, text[-400:])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[10] --only：写盘不能碰其它角色的行')
tmp = sandbox(
    [skill('A'), skill('B')],
    [spine_row('A'), spine_row('B')],
    {'A': ('A.json', skel([hit(0.3, 1)])), 'B': ('B.json', skel([hit(0.4, 1), hit(0.8, 2)]))},
    [cfg('B', 1, 1, 'dmg:777'), cfg('B', 1, 2, 'dmg:888')],
)
run(['--write', '--only', 'A'])
rows, _ = read_xlsx(m.XLSX)
ok('A 生成了行', any(r['charId'] == 'A' for r in rows))
ok('B 的 2 行原封不动', len([r for r in rows if r['charId'] == 'B']) == 2)
ok('B 的效果没被清', [r['e1'] for r in rows if r['charId'] == 'B'] == ['dmg:777', 'dmg:888'],
   [r['e1'] for r in rows if r['charId'] == 'B'])
shutil.rmtree(tmp, ignore_errors=True)


print('\n[11] 写盘保真：三行表头与规则页不能被破坏')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1)]))},
    [cfg('A', 1, 1, 'dmg:100')],
)
run(['--write'])
_, wb = read_xlsx(m.XLSX)
ws = wb['打击点']
ok('第 2 行仍是字段名', [ws.cell(2, i).value for i in range(1, 4)] == ['charId', 'slot', 'hit'],
   [ws.cell(2, i).value for i in range(1, 4)])
ok('规则页还在', '配置规则' in wb.sheetnames)
ok('规则页内容没被动', wb['配置规则']['A1'].value == '规则页（应始终保留）')
bak_dir = os.path.join(tmp, 'config-templates', '.backup')
bak_files = []
if os.path.isdir(bak_dir):
    for d in os.listdir(bak_dir):
        p = os.path.join(bak_dir, d)
        if os.path.isdir(p):
            bak_files += [f for f in os.listdir(p) if f.endswith('.xlsx')]
ok('写盘前留了原件备份', bool(bak_files), bak_files)
shutil.rmtree(tmp, ignore_errors=True)


print('\n[12] 幂等：连跑两次，结果完全一致')
tmp = sandbox(
    [skill('A')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1), hit(0.9, 2)]))},
    [cfg('A', 1, 1, 'dmg:100'), cfg('A', 1, 2, 'dmg:200')],
)
run(['--write'])
first, _ = read_xlsx(m.XLSX)
run(['--write'])
second, _ = read_xlsx(m.XLSX)
ok('两次结果一致', first == second)
shutil.rmtree(tmp, ignore_errors=True)


print('\n[13] .skel 角色：有 .events.json 副本就能导入')
tmp = sandbox(
    [skill('S')], [spine_row('S')],
    {'S': ('S.skel', '\x00\x01binary'), 'S': ('S.events.json', skel([hit(0.5, 1)]))},
    [],
)
# sandbox 的 dict 键会覆盖，这里直接补写副本
with open(os.path.join(m.SPINE_DIR, 'S', 'S.skel'), 'w', encoding='utf-8') as f:
    f.write('fake')
run(['--write'])
rows, _ = read_xlsx(m.XLSX)
ok('.events.json 被优先读取', len(rows) == 1, len(rows))
shutil.rmtree(tmp, ignore_errors=True)


print('\n[14] 只有 .skel：明确报错而不是静默跳过')
tmp = sandbox(
    [skill('S')], [spine_row('S')],
    {'S': ('S.skel', 'fake')},
    [cfg('S', 1, 1, 'dmg:100')],
)
code, text = run([])
ok('报了「读不到事件」', '读不到事件' in text, text[-300:])
ok('提示了 .events.json', 'events.json' in text)
rows, _ = read_xlsx(m.XLSX)
ok('原行没被动', rows[0]['e1'] == 'dmg:100')
shutil.rmtree(tmp, ignore_errors=True)


print('\n[15] 骨架里没有这个动作 → 报错，不动行')
tmp = sandbox(
    [skill('A', anim='not_exist')], [spine_row('A')],
    {'A': ('A.json', skel([hit(0.3, 1)], anim='attack_1'))},
    [cfg('A', 1, 1, 'dmg:100')],
)
code, text = run([])
ok('报错并指出动作名', 'not_exist' in text, text[-300:])
ok('退出码 1', code == 1, code)
shutil.rmtree(tmp, ignore_errors=True)


print()
if failed:
    print(f'{len(failed)} 条失败：')
    for f in failed:
        print(f'  - {f}')
    sys.exit(1)
print(f'全部通过（{passed} 条）')
