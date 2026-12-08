#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""枚举列的自测：schema 的联合类型 → Excel 下拉框 → 导出校验，三处同源

    python tools/__probe-test/test-enum.py

为什么值得单测：kind 拼成 "swep" 时运行时只当缺省的 instant，
不报错、伤害照出，只有「扫射没生效」这种异步的怪现象 —— 三处必须一致。
测试全在临时目录里跑，不碰工程里的真配表。
"""

import importlib.util
import os
import sys
import tempfile

from openpyxl import load_workbook

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
SCRIPT = os.path.join(ROOT, 'config-templates', 'script')
SCHEMA = os.path.join(SCRIPT, 'schema.py')
EXPORT = os.path.join(SCRIPT, 'export-config.py')
GEN = os.path.join(SCRIPT, 'gen-templates.py')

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


def _load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


schema = _load(SCHEMA, 'enum_schema')
export = _load(EXPORT, 'enum_export')

# gen-templates.py 末尾直接 sys.exit(main())，import 会真的去写表。
# 只执行到 main 之前的定义部分，拿到 build_xlsx 就够了。
_src = open(GEN, encoding='utf-8').read().split('def main(')[0]
sys.path.insert(0, os.path.dirname(GEN))
gen = {'__name__': 'enum_gen', '__file__': GEN}
exec(compile(_src, GEN, 'exec'), gen)


# ---------------------------------------------------------------- 解析
print('\n[1] 联合类型 → 可选项')

ok('别名 HitKind', schema.enum_options('HitKind') == ['instant', 'sweep'],
   schema.enum_options('HitKind'))
ok('别名 HitTargetPolicy', schema.enum_options('HitTargetPolicy') == ['once', 'repeat'])
ok('别名 AnimKind 四项', schema.enum_options('AnimKind') == ['idle', 'run', 'hurt', 'attack'])
ok('内联字面量', schema.enum_options("'self' | 'enemy'") == ['self', 'enemy'])
ok('双引号也认', schema.enum_options('"a" | "b"') == ['a', 'b'])

print('\n[2] 不是枚举的类型一律返回 None')

for bad in ['string', 'int', 'ms', 'wf', 'bool', 'boolean | number',
            '-1 | 0 | 1', '{ atk?: number }', '', 'HitKinds']:
    ok(f'{bad!r} → None', schema.enum_options(bad) is None, schema.enum_options(bad))
ok("混了裸标识符 → None", schema.enum_options("'a' | Foo") is None)
ok("带逗号的项 → None（会被 Excel 切碎）", schema.enum_options("'a,b' | 'c'") is None)


# ---------------------------------------------------------------- 派生
print('\n[3] 各表的枚举列')

hit_enums = schema.enum_cols('hit')
ok('hit 只有 kind / targetPolicy', set(hit_enums) == {'kind', 'targetPolicy'}, hit_enums)
ok('hit.kind 选项', hit_enums.get('kind') == ['instant', 'sweep'])
ok('hit.targetPolicy 选项', hit_enums.get('targetPolicy') == ['once', 'repeat'])
for c in ('at', 'begin', 'end', 'length', 'width', 'interval', 'shake'):
    ok(f'hit.{c} 不是枚举列', c not in hit_enums)

ok('buff.control 是枚举列', 'control' in schema.enum_cols('buff'))
ok('anim.kind 是枚举列', 'kind' in schema.enum_cols('anim'))
ok('character 没有枚举列', schema.enum_cols('character') == {})

print('\n[3.1] 类型行怎么显示')
# 类型行只回答「格子里填什么形状」：string / int / bool（必要时一句括号注解）。
# 别名、联合类型、对象字面量这些写给程序看的东西，一律不许出现在表里。
ok('xlsx_type(别名) → string', schema.xlsx_type('HitKind') == 'string', schema.xlsx_type('HitKind'))
ok('xlsx_type(内联联合) → string', schema.xlsx_type("'self' | 'enemy'") == 'string')
ok('xlsx_type(数字联合) → int', schema.xlsx_type('-1 | 0 | 1') == 'int', schema.xlsx_type('-1 | 0 | 1'))
ok('xlsx_type(布尔并数字) → bool', schema.xlsx_type('boolean | number') == 'bool')
ok('xlsx_type(对象) → string(JSON)', schema.xlsx_type('{ atk?: number }') == 'string(JSON)')
ok('xlsx_type(list 老写法) → int[]', schema.xlsx_type('list') == 'int[]')
ok('xlsx_type(int[]) → int[]', schema.xlsx_type('int[]') == 'int[]')
ok('xlsx_type(string[]) → string[]', schema.xlsx_type('string[]') == 'string[]')
ok('xlsx_type(ms) → int', schema.xlsx_type('ms') == 'int')

ok('规则页列可选值', schema.doc_type('HitKind') == 'instant / sweep', schema.doc_type('HitKind'))
ok('规则页数字联合列成 /', schema.doc_type('-1 | 0 | 1') == '-1 / 0 / 1')
ok('规则页布尔说清楚', schema.doc_type('boolean | number') == 'true / false')
ok('规则页毫秒仍标清楚', schema.doc_type('ms') == 'int(毫秒)')
ok('规则页 int[] 说清分隔符', '逗号' in schema.doc_type('int[]'), schema.doc_type('int[]'))
ok('规则页 string[] 说清分隔符', '竖线' in schema.doc_type('string[]'), schema.doc_type('string[]'))


print('\n[3.2] 键值对类型 {k,v}')
ok('解析 {k:int,v:string}', schema.kv_pair_type('{k:int,v:string}') == ('int', 'string'))
ok('解析 {k:string,v:int}', schema.kv_pair_type('{k:string,v:int}') == ('string', 'int'))
ok('空格也认', schema.kv_pair_type('{ k : string , v : int }') == ('string', 'int'))
ok('v 不许配数组', schema.kv_pair_type('{k:string,v:string[]}') is None)
ok('未知标量类型 → None', schema.kv_pair_type('{k:foo,v:int}') is None)
ok('TS 对象语法不是键值对', schema.kv_pair_type('{ atk?: number }') is None)
ok('类型行原样显示', schema.xlsx_type('{k:string,v:int}') == '{k:string,v:int}')
ok('TS 类型是数组', schema.ts_type('{k:string,v:int}') == '{ k: string; v: number }[]',
   schema.ts_type('{k:string,v:int}'))
ok('TS 类型跟 k 的类型走', schema.ts_type('{k:int,v:string}') == '{ k: number; v: string }[]')
ok('pair_cols 只认 buff.stats',
   schema.pair_cols('buff') == {'stats': ('string', 'int')}, schema.pair_cols('buff'))
ok('stats 不再算 JSON 列', 'stats' not in schema.json_cols('buff'))
ok('battle.speedOptions 是 int[]', schema.kv_lists('battle') == {'speedOptions'})
ok('int[] 的每项仍是万分比', schema.kv_list_wf('battle') == {'speedOptions'})


def 有不明类型(shown):
    """策划看不出来的东西：类型别名、裸联合、对象语法、list。"""
    if shown.startswith('{k:') and shown.endswith('}'):
        return False          # 键值对声明原样显示，k/v 的类型就是要给人看见的
    return any(k in shown for k in ('|', '{', 'Kind', 'list', 'boolean', 'number')) \
        or shown not in ALLOWED


ALLOWED = {'string', 'int', 'bool', 'string(JSON)', 'int[]', 'string[]'}

bad = []
for t in schema.xlsx_tables():
    for c in schema.TABLES[t]['cols']:
        shown = schema.xlsx_type(c[1])
        if 有不明类型(shown):
            bad.append(f'{t}.{c[0]} → {shown}')
for t in schema.kv_tables():
    for k in schema.KV_TABLES[t]['keys']:
        shown = schema.xlsx_type(k[1])
        if 有不明类型(shown):
            bad.append(f'{t}.{k[0]} → {shown}')
ok('所有表都没有不明类型', not bad, bad)


# ---------------------------------------------------------------- 导出校验
print('\n[4] 导出时拦掉拼错的值（Excel 下拉能粘贴绕过）')


def build(raw):
    errs, warns = [], []
    rows = export.build_rows('hit', [raw], errs, warns)
    return rows, errs


BASE = {'charId': 'E200004', 'slot': 1, 'hit': 1, 'e1': 'dmg:16000'}

rows, errs = build({**BASE, 'kind': 'swep'})
# 有错误就一定中止、一个字节都不写（见 export-config 的入口说明），
# 所以这里只验「报错且这个字段没被当成合法值收下」
ok('kind=swep 被拦', bool(errs) and 'kind' not in rows[0], errs)
ok('错误里列出了合法值', errs and 'instant / sweep' in errs[0], errs)

rows, errs = build({**BASE, 'kind': 'Sweep'})
ok('大小写写错也被拦', bool(errs), errs)

rows, errs = build({**BASE, 'kind': 'sweep'})
ok('kind=sweep 放行', not errs and rows[0]['kind'] == 'sweep', errs)

rows, errs = build(BASE)
ok('kind 留空放行（缺省 instant）', not errs and 'kind' not in rows[0], errs)

rows, errs = build({**BASE, 'targetPolicy': 'oops'})
ok('targetPolicy 拼错被拦', errs and 'once / repeat' in errs[0], errs)

rows, errs = build({**BASE, 'targetPolicy': 'repeat'})
ok('targetPolicy=repeat 放行', not rows[0].get('targetPolicy') == 'oops' and not errs)

rows, errs = build({**BASE, 'e1': 'dmg:16000', 'kind': 'instant'})
ok('kind=instant 放行', not errs)


# ---------------------------------------------------------------- 键值对导出
print('\n[4.1] 键值对列导出成 [{k,v}] 数组')


def build_buff(raw):
    errs, warns = [], []
    rows = export.build_rows('buff', [raw], errs, warns)
    return rows, errs, warns


BB = {'id': 'atkUp', 'name': '攻击提升', 'buffType': 'buff'}

rows, errs, warns = build_buff({**BB, 'stats': 'atk:3000,moveSpeed:-4000'})
ok('两组键值对', not errs and rows[0].get('stats') == [
    {'k': 'atk', 'v': 3000}, {'k': 'moveSpeed', 'v': -4000}], (rows, errs))

rows, errs, warns = build_buff({**BB, 'stats': 'atk:3000'})
ok('单个键值对', not errs and rows[0].get('stats') == [{'k': 'atk', 'v': 3000}], errs)

rows, errs, warns = build_buff({**BB, 'stats': 'atk：3000，def：-2000'})
ok('全角冒号逗号也认', not errs and len(rows[0]['stats']) == 2, (rows, errs))

rows, errs, warns = build_buff({**BB, 'stats': 'atk:3000,'})
ok('结尾多打逗号不算错', not errs and len(rows[0]['stats']) == 1, errs)

rows, errs, warns = build_buff({**BB, 'stats': 'atk'})
ok('缺冒号 → 报错', bool(errs) and 'stats' not in rows[0], errs)

rows, errs, warns = build_buff({**BB, 'stats': 'atk:abc'})
ok('v 不是数字 → 报错', bool(errs), errs)

rows, errs, warns = build_buff({**BB, 'stats': 'atk:0.3'})
ok('v 填小数 → 报错并给出万分比换算',
   bool(errs) and '3000' in errs[0], errs)

rows, errs, warns = build_buff({**BB, 'stats': 'foo:100'})
ok('k 不在白名单 → 告警但不拦', not errs and any('foo' in w for w in warns), warns)

rows, errs, warns = build_buff({**BB, 'stats': 'atk:1,atk:2'})
ok('k 重复 → 告警', not errs and any('两次' in w for w in warns), warns)

ok('导出后 stats 是数组', isinstance(rows[0].get('stats'), list))


# ---------------------------------------------------------------- xlsx 下拉
print('\n[5] 生成的 xlsx 真的带下拉框')

tmp = tempfile.mkdtemp(prefix='enum-dv-')
out = os.path.join(tmp, 'hit.xlsx')
rows_in = [
    {'charId': 'E200004', 'slot': 1, 'hit': 1, 'kind': 'sweep',
     'begin': 200, 'end': 900, 'targetPolicy': 'once', 'e1': 'dmg:16000'},
    {'charId': 'E200004', 'slot': 1, 'hit': 2, 'kind': 'instant',
     'at': 700, 'e1': 'dmg:2000'},
]
gen['build_xlsx'](out, 'hit', rows_in)

wb = load_workbook(out)
ws = wb[schema.TABLES['hit']['sheet']]
dvs = list(ws.data_validations.dataValidation)
ok('挂了 2 个下拉', len(dvs) == 2, [str(d.sqref) for d in dvs])

by_col = {}
for d in dvs:
    ref = str(d.sqref).split(':')[0]
    by_col[''.join(ch for ch in ref if ch.isalpha())] = d

ok('kind 列（D）有下拉', 'D' in by_col)
ok('targetPolicy 列（J）有下拉', 'J' in by_col)
ok('kind 下拉内容', by_col.get('D') and by_col['D'].formula1 == '"instant,sweep"',
   by_col.get('D') and by_col['D'].formula1)
ok('targetPolicy 下拉内容', by_col.get('J') and by_col['J'].formula1 == '"once,repeat"',
   by_col.get('J') and by_col['J'].formula1)
ok('越界即拒绝（errorStyle=stop）', all(d.errorStyle == 'stop' for d in dvs))
ok('留空合法（allow_blank）', all(d.allow_blank for d in dvs))
ok('范围从数据首行开始', all(str(d.sqref).split(':')[0].endswith('4') for d in dvs))

data = list(ws.iter_rows(min_row=4, max_row=5, values_only=True))
ki = [c[0] for c in schema.TABLES['hit']['cols']].index('kind')
ok('数据没被下拉影响', data[0][ki] == 'sweep' and data[1][ki] == 'instant', data)

TYPES = {ws.cell(2, i).value: ws.cell(3, i).value for i in range(1, ws.max_column + 1)}
ok('kind 列类型行 = string', TYPES.get('kind') == 'string', TYPES.get('kind'))
ok('targetPolicy 列类型行 = string', TYPES.get('targetPolicy') == 'string', TYPES.get('targetPolicy'))
ok('at 列类型行仍是 int', TYPES.get('at') == 'int', TYPES.get('at'))


# ---------------------------------------------------------------- 写回不丢
print('\n[6] 导入工具重写数据后，下拉还在')

# 打击点导入是 load_workbook → 删数据行 → 重写 → save 的原地修改，
# workbook 级的 dataValidation 会跟着保留下来。这里钉住这个前提：
# 哪天它改成「新建 Workbook」重建，下拉就会被悄悄抹掉，没人会发现。
imp = _load(os.path.join(ROOT, 'tools', 'spine-hit-import.py'), 'enum_import')
imp.XLSX = out
imp.write_hit_sheet(rows_in, [c[0] for c in schema.TABLES['hit']['cols']])

ws2 = load_workbook(out)[schema.TABLES['hit']['sheet']]
dvs2 = list(ws2.data_validations.dataValidation)
ok('写回后仍有 2 个下拉', len(dvs2) == 2, [str(d.sqref) for d in dvs2])
ok('kind 下拉还在', any(d.formula1 == '"instant,sweep"' for d in dvs2),
   [d.formula1 for d in dvs2])
ok('数据行数没丢', ws2.max_row - 3 == len(rows_in), f'{ws2.max_row - 3} 行')


print('\n[7] 表文件名：中文后缀给人看，程序只认英文前缀')

import tempfile

_d = tempfile.mkdtemp()


def _touch(name):
    open(os.path.join(_d, name), 'wb').close()


_touch('hit打击点.xlsx')
ok('hit打击点.xlsx 认成 hit',
   [os.path.basename(x) for x in schema.xlsx_candidates(_d, 'hit')] == ['hit打击点.xlsx'],
   schema.xlsx_candidates(_d, 'hit'))
ok('xlsx_path 拿到中文名', os.path.basename(schema.xlsx_path(_d, 'hit') or '') == 'hit打击点.xlsx')
ok('目录里没有这张表 → 候选为空', schema.xlsx_candidates(_d, 'buff') == [])
_touch('buff.xlsx')
ok('buff.xlsx 精确命中', os.path.basename(schema.xlsx_path(_d, 'buff') or '') == 'buff.xlsx')
_touch('buff增益.xlsx')
ok('两份都像正表 → xlsx_path 返回 None（不猜）', schema.xlsx_path(_d, 'buff') is None,
   schema.xlsx_candidates(_d, 'buff'))
ok('候选能列出来给用户看', len(schema.xlsx_candidates(_d, 'buff')) == 2)
_touch('hitbox.xlsx')
ok('hitbox.xlsx 不算 hit（前缀后是 ASCII）',
   len(schema.xlsx_candidates(_d, 'hit')) == 1, schema.xlsx_candidates(_d, 'hit'))
_touch('hit-old.xlsx')
ok('hit-old.xlsx 也不算', len(schema.xlsx_candidates(_d, 'hit')) == 1)
_touch('~$hit打击点.xlsx')
ok('~$ 锁文件不会被当成表', len(schema.xlsx_candidates(_d, 'hit')) == 1)
ok('锁文件能被识别出来',
   os.path.basename(schema.xlsx_lock(_d, os.path.join(_d, 'hit打击点.xlsx')) or '') == '~$hit打击点.xlsx')
ok('没锁的表返回 None', schema.xlsx_lock(_d, os.path.join(_d, 'anim动画.xlsx')) is None)
ok('报告里用英文名', schema.xlsx_label('hit') == 'hit.xlsx', schema.xlsx_label('hit'))

# 英文名与中文之间的分隔符允许：hit_打击点.xlsx / hit-打击点.xlsx
_s = tempfile.mkdtemp()
open(os.path.join(_s, 'hit_打击点.xlsx'), 'wb').close()
ok('下划线分隔也认', len(schema.xlsx_candidates(_s, 'hit')) == 1)
open(os.path.join(_s, 'hit-old.xlsx'), 'wb').close()
ok('hit-old.xlsx 在分隔符后仍是 ASCII → 不算', len(schema.xlsx_candidates(_s, 'hit')) == 1,
   schema.xlsx_candidates(_s, 'hit'))
open(os.path.join(_s, 'hit-打击点.xlsx'), 'wb').close()
ok('两种分隔符各一份 → 歧义', schema.xlsx_path(_s, 'hit') is None)


# ---------------------------------------------------------------- 汇总
print('')
if failed:
    print(f'===== {passed} PASS / {len(failed)} FAIL =====')
    for f in failed:
        print(f'  ✗ {f}')
    sys.exit(1)
print(f'===== {passed} PASS / 0 FAIL =====')
