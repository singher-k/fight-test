#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""spine-events.py 的自测：证明校验规则真的会拦住错误，不是摆设

    python tools/__probe-test/test-spine-events.py

只测纯函数（check_skill / anim_duration / anim_events / event_names），
不碰文件系统 —— 文件枚举那部分由 `python tools/spine-events.py` 本身验证。
"""

import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
MOD = os.path.normpath(os.path.join(HERE, '..', 'spine-events.py'))

spec = importlib.util.spec_from_file_location('spine_events', MOD)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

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


def ev(name, t, seg):
    return (t, name, seg)


def cfg_instant(n):
    return [{'kind': 'instant', 'hit': i + 1} for i in range(n)]


def cfg_sweep(n):
    return [{'kind': 'sweep', 'hit': i + 1} for i in range(n)]


def run(events, duration, cfg):
    return m.check_skill('test', 1, 'anim', events, duration, cfg)


print('\n[1] 完全匹配时必须判 OK（否则工具会误报，没人愿意用）')
st, detail, _ = run([ev('hit', 0.5, 1)], 1.0, cfg_instant(1))
ok(f'instant 1 段 + 1 个 hit → OK（实际 {st} {detail}）', st == m.OK)

st, detail, _ = run([ev('hitBegin', 0.3, 1), ev('hitEnd', 0.9, 1)], 1.0, cfg_sweep(1))
ok(f'sweep 1 段 + 配对事件 → OK（实际 {st} {detail}）', st == m.OK)

st, detail, _ = run(
    [ev('hit', 0.2, 1), ev('hit', 0.6, 2), ev('hitBegin', 0.8, 3), ev('hitEnd', 0.95, 3)],
    1.2,
    [{'kind': 'instant', 'hit': 1}, {'kind': 'instant', 'hit': 2}, {'kind': 'sweep', 'hit': 3}],
)
ok(f'instant 与 sweep 混排 → OK（实际 {st} {detail}）', st == m.OK)

print('\n[2] 缺事件必须报 ERROR（这是当前 8 个 JSON 角色的真实状态）')
st, detail, _ = run([], 1.0, cfg_instant(1))
ok('配置 1 段但骨架 0 个 hit → ERROR', st == m.ERROR)
ok('说明里写清了「配置 N 段 / 骨架 M 个」', '配置 1 段' in detail and '0 个' in detail)

st, detail, _ = run([], 1.0, cfg_sweep(2))
ok('sweep 缺 hitBegin → ERROR', st == m.ERROR)

print('\n[3] 区间没成对必须报 ERROR')
st, detail, _ = run([ev('hitBegin', 0.3, 1)], 1.0, cfg_sweep(1))
ok('只有 hitBegin 没有 hitEnd → ERROR', st == m.ERROR)
ok('说明点到「没有配对的 hitEnd」', '配对' in detail)

st, detail, _ = run([ev('hitEnd', 0.3, 1)], 1.0, cfg_sweep(1))
ok('只有 hitEnd 没有 hitBegin → ERROR', st == m.ERROR)

st, detail, _ = run([ev('hitBegin', 0.8, 1), ev('hitEnd', 0.4, 1)], 1.0, cfg_sweep(1))
ok('hitEnd 早于 hitBegin → ERROR', st == m.ERROR)

print('\n[4] 段号必须从 1 连续')
st, detail, _ = run(
    [ev('hitBegin', 0.3, 1), ev('hitEnd', 0.4, 1), ev('hitBegin', 0.6, 3), ev('hitEnd', 0.8, 3)],
    1.0, cfg_sweep(2),
)
ok('段号 1、3（缺 2）→ ERROR', st == m.ERROR)
ok('说明里点出「段号不连续」', '不连续' in detail)

print('\n[5] 时间窗与间隔')
st, detail, _ = run([ev('hit', 0.99, 1)], 1.0, cfg_instant(1))
ok('贴到动作末尾 → ERROR', st == m.ERROR)
st, detail, _ = run([ev('hit', 0.01, 1)], 1.0, cfg_instant(1))
ok('贴到动作开头 → ERROR', st == m.ERROR)
st, detail, _ = run([ev('hit', 0.5, 1), ev('hit', 0.505, 2)], 1.0, cfg_instant(2))
ok('两个 hit 只隔 5ms → ERROR', st == m.ERROR)
ok('说明里标出间隔', '只隔' in detail)

print('\n[6] 骨架多埋了事件要给提示而不是静默通过')
st, detail, _ = run([ev('hit', 0.5, 1)], 1.0, [])
ok('配置没有 instant 段但骨架有 hit → WARN', st == m.WARN)
ok('说明里标「多余」', '多余' in detail)

print('\n[7] Spine JSON 解析：两种 events 写法都要认')
ok('dict 形式', m.event_names({'events': {'hit': {}, 'hitBegin': {}}}) == ['hit', 'hitBegin'])
ok('list 形式', m.event_names({'events': [{'name': 'hit'}]}) == ['hit'])
ok('没有 events 字段 → 空列表', m.event_names({}) == [])

anim = {'events': [{'time': 0.5, 'name': 'hit', 'int': 2}, {'time': 0.3, 'name': 'hit', 'int': 1}]}
parsed = m.anim_events(anim)
ok('事件按时间排序', [p[0] for p in parsed] == [0.3, 0.5])
ok('读得到 int 段号', [p[2] for p in parsed] == [1, 2])

print('\n[8] 时长推断：取所有轨道最后一帧')
a = {'bones': {'root': {'rotate': [{'time': 0}, {'time': 1.5, 'angle': 0}]}}}
ok('骨骼轨道 → 1.5s', abs(m.anim_duration(a) - 1.5) < 1e-9)
b = {'slots': {'body': {'attachment': [{'time': 0}, {'time': 2.25, 'name': None}]}}}
ok('slot 轨道 → 2.25s', abs(m.anim_duration(b) - 2.25) < 1e-9)
c = {'events': [{'time': 3.0, 'name': 'hit'}]}
ok('只有事件轨道也能推出时长', abs(m.anim_duration(c) - 3.0) < 1e-9)
ok('空动画 → 0', m.anim_duration({}) == 0)

print(f'\n===== {passed} PASS / {len(failed)} FAIL =====')
if failed:
    print('失败项：\n  ' + '\n  '.join(failed))
    sys.exit(1)
