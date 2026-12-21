import { looksLikeBugReport, looksLikeQuestionAboutError } from './core/workintent.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check(
  '新功能需求不会自动走小修',
  !looksLikeBugReport('做一个大模型余额看板，要能对接真实的余额'),
)
check(
  '带“失败提示”的新功能仍不会自动走小修',
  !looksLikeBugReport('实现余额看板：请求失败时要显示错误提示'),
)
check(
  '真实报错仍可自动走小修',
  looksLikeBugReport('登录时报错：TypeError: undefined is not a function'),
)
check(
  '明确的小修请求不受影响',
  looksLikeBugReport('帮我修一下这个报错：vendor_id is null'),
)
check(
  '询问报错原因仍识别为问题',
  looksLikeQuestionAboutError('这个报错为什么会出现？'),
)

console.log(`\n${failures === 0 ? '工作意图分类校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
