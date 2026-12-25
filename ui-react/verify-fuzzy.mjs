/**
 * 模糊匹配 + 断点状态 验收（2026-12-22）
 *
 * 用法：node ui-react/verify-fuzzy.mjs
 *
 * 模糊匹配是 Search Everywhere 的核心手感：命中顺序、首字母、驼峰边界
 * 都得对，否则「搜不到想找的文件」比没有搜索更让人恼火。
 *
 * 断点状态是编辑器与调试面板共用的那一份：路径归一化、去重、增删
 * 都要对（Monaco 给的是 fsPath 反斜杠，面板那边可能是正斜杠）。
 */
import assert from 'node:assert/strict'
import { fuzzyMatch, markHits } from './src/lib/fuzzy.js'
import {
  breakpointsFor,
  clearBreakpoints,
  getBreakpoints,
  onBreakpointsChange,
  toggleBreakpoint,
} from './src/lib/debug-state.js'

let failed = 0
const check = (name, fn) => {
  try {
    fn()
    console.log(`✓ ${name}`)
  } catch (e) {
    failed += 1
    console.log(`✗ ${name} — ${String(e && e.message ? e.message : e).split('\n')[0]}`)
  }
}

check('空 query：所有文本都匹配，得分为 0', () => {
  const m = fuzzyMatch('', 'anything')
  assert.deepEqual(m.positions, [])
  assert.equal(m.score, 0)
})

check('顺序不对就不匹配（子序列必须是顺序一致的）', () => {
  assert.equal(fuzzyMatch('ab', 'fooBar'), null, 'a 在 b 后面，不该命中')
  assert.ok(fuzzyMatch('ba', 'fooBar'), '"ba" 顺序正确，应该命中')
  assert.ok(fuzzyMatch('fb', 'fooBar'), '"fb" 应该能命中 fooBar')
})

check('子序列命中：位置是准确的下标', () => {
  const m = fuzzyMatch('fb', 'fooBar')
  assert.deepEqual(m.positions, [0, 3])
})

check('首字符命中比中间命中得分高', () => {
  const head = fuzzyMatch('f', 'foo.ts')
  const mid = fuzzyMatch('o', 'foo.ts')
  assert.ok(head.score > mid.score, `首字符 ${head.score} 应该高于中间 ${mid.score}`)
})

check('驼峰边界加分：fB 比 fb 更贴近 fooBar 的直觉', () => {
  const a = fuzzyMatch('fb', 'fooBar')
  const b = fuzzyMatch('fB', 'fooBar')
  assert.ok(b.score >= a.score, '驼峰边界不应该更差')
})

check('路径分隔符之后加分', () => {
  const a = fuzzyMatch('f', 'src/foo.ts')
  const b = fuzzyMatch('f', 'xfoo.ts')
  assert.ok(a.score > b.score, '分隔符后的 f 应该更值钱')
})

check('连续命中加分', () => {
  const cont = fuzzyMatch('foo', 'foobar.ts')
  const spread = fuzzyMatch('foo', 'f-o-o.ts')
  assert.ok(cont.score > spread.score, `连续 ${cont.score} 应该高于分散 ${spread.score}`)
})

check('同分时短的更相关', () => {
  const short = fuzzyMatch('ab', 'ab.ts')
  const long = fuzzyMatch('ab', 'ab-cdefghijklmnop.ts')
  assert.ok(short.score > long.score, '短文件名应该排在前面')
})

check('分隔符（空格 / . / - / /）在 query 里被忽略', () => {
  assert.ok(fuzzyMatch('f w', 'fooWidget'), '空格当分隔符')
  assert.ok(fuzzyMatch('f.w', 'fooWidget'), '点当分隔符')
})

check('空文本不匹配', () => {
  assert.equal(fuzzyMatch('a', ''), null)
})

check('markHits 把命中的字符标出来', () => {
  const m = fuzzyMatch('fb', 'fooBar')
  const parts = markHits('fooBar', m.positions)
  assert.equal(parts.length, 6)
  assert.equal(parts.filter((p) => p.hit).length, 2)
  assert.equal(parts[0].ch, 'f')
  assert.equal(parts[0].hit, true)
  assert.equal(parts[3].hit, true)
  assert.equal(parts[1].hit, false)
})

/* ── 断点状态 ─────────────────────────────────────────────────────────── */

check('加断点 / 查断点 / 去断点', () => {
  clearBreakpoints()
  toggleBreakpoint('C:\\work\\a.ts', 12)
  assert.equal(breakpointsFor('C:\\work\\a.ts').length, 1)
  assert.equal(getBreakpoints()[0].line, 12)
  toggleBreakpoint('C:\\work\\a.ts', 12)
  assert.equal(breakpointsFor('C:\\work\\a.ts').length, 0)
})

check('路径归一化：正斜杠与反斜杠、大小写不同算同一个文件', () => {
  clearBreakpoints()
  toggleBreakpoint('C:/Work/A.ts', 3)
  assert.equal(breakpointsFor('c:\\work\\a.ts').length, 1, '归一化后应该命中')
  assert.equal(breakpointsFor('C:\\work\\a.ts')[0].line, 3)
})

check('同一个断点不会重复添加', () => {
  clearBreakpoints()
  toggleBreakpoint('a.ts', 5)
  toggleBreakpoint('a.ts', 5)
  toggleBreakpoint('a.ts', 5)
  assert.equal(getBreakpoints().length, 1)
})

check('toggle 来回切换', () => {
  clearBreakpoints()
  toggleBreakpoint('a.ts', 7)
  assert.equal(breakpointsFor('a.ts').length, 1)
  toggleBreakpoint('a.ts', 7)
  assert.equal(breakpointsFor('a.ts').length, 0)
})

check('非法行号 / 空路径不进去', () => {
  clearBreakpoints()
  toggleBreakpoint('a.ts', 0)
  toggleBreakpoint('a.ts', -1)
  toggleBreakpoint('', 3)
  assert.equal(getBreakpoints().length, 0)
})

check('订阅者能收到变化，取消订阅后不再收到', () => {
  clearBreakpoints()
  let hits = 0
  const off = onBreakpointsChange(() => {
    hits += 1
  })
  toggleBreakpoint('a.ts', 1)
  assert.equal(hits, 1)
  off()
  toggleBreakpoint('a.ts', 2)
  assert.equal(hits, 1, '取消订阅后不该再收到通知')
})

check('订阅者抛错不影响别人', () => {
  clearBreakpoints()
  let ok = false
  const off1 = onBreakpointsChange(() => {
    throw new Error('boom')
  })
  const off2 = onBreakpointsChange(() => {
    ok = true
  })
  toggleBreakpoint('a.ts', 1)
  assert.equal(ok, true)
  off1()
  off2()
})

clearBreakpoints()
console.log(`\n${failed === 0 ? '模糊匹配 + 断点状态验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
