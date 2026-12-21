/**
 * 小修 owner 路由单测（2026-11-26）
 *
 * 用法：node --experimental-strip-types backend-ts/verify-owner-route.mjs
 */
import { chooseFastFixOwner, extractErrorFiles, extractVerifyCommand, roleForFile, splitErrorIssues } from './core/ownerRoute.ts'
import { isVerificationAsk, planTasks } from './core/taskplan.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const members = [
  { name: 'deepseek', role: '负责人' },
  { name: 'GLM', role: '后端' },
  { name: 'Qwen', role: '前端' },
  { name: 'Kimi', role: '测试' },
]

// 1) Java 堆栈 → 文件
const java = 'org.mybatis... at com.demo.VendorMapper.insert(VendorMapper.java:46)\nCaused by: ...'
check('抽出 Java 堆栈文件', extractErrorFiles(java).includes('vendormapper.java'), JSON.stringify(extractErrorFiles(java)))

// 2) 带目录路径 / Windows 路径
const win = String.raw`报错在 D:\proj\backend\src\main\java\VendorMapper.java:46`
check('抽出 Windows 路径', extractErrorFiles(win).some((f) => f.endsWith('vendormapper.java')), JSON.stringify(extractErrorFiles(win)))

// 3) 角色推断
check('java → 后端', roleForFile('backend/src/main/java/A.java') === '后端')
check('vue → 前端', roleForFile('frontend/src/views/A.vue') === '前端')
check('spec.ts → 测试', roleForFile('frontend/src/a.spec.ts') === '测试')
check('通用 TS 后端目录 → 后端', roleForFile('src/api/user.ts') === '后端')
check('通用 TS 前端目录 → 前端', roleForFile('src/views/User.ts') === '前端')

// 4) 工单里改过这个文件的非负责人优先
{
  const r = chooseFastFixOwner({
    text: java,
    host: 'deepseek',
    members,
    tickets: [{ assignee: 'GLM', files: ['backend/src/main/java/com/demo/VendorMapper.java'], updatedAt: '2026-11-26T10:00:00Z' }],
  })
  check('工单文件命中 → GLM', r.owner === 'GLM' && r.reason === 'exact-ticket', JSON.stringify(r))
}

// 5) 没工单时按角色找非负责人
{
  const r = chooseFastFixOwner({ text: java, host: 'deepseek', members })
  check('没工单时按角色 → GLM', r.owner === 'GLM' && r.reason === 'role', JSON.stringify(r))
}

// 6) 前端文件 → 前端
{
  const r = chooseFastFixOwner({
    text: 'Uncaught TypeError at src/views/VendorList.vue:88',
    host: 'deepseek',
    members,
  })
  check('前端文件 → Qwen', r.owner === 'Qwen', JSON.stringify(r))
}

// 6b) 没有角色标签时，用历史工单标题/交付物推断（不要求用户手工标角色）
{
  const noRoleMembers = members.map((m) => ({ name: m.name }))
  const r = chooseFastFixOwner({
    text: 'The getKey method should only be used when a single key is returned. multiple keys',
    host: 'deepseek',
    members: noRoleMembers,
    tickets: [
      { assignee: 'GLM', title: '实现 VendorMapper 后端接口', files: ['backend/src/VendorMapper.java'], updatedAt: '2026-11-25T10:00:00Z' },
      { assignee: 'Qwen', title: '实现 VendorList 前端页面', files: ['frontend/src/VendorList.vue'], updatedAt: '2026-11-25T11:00:00Z' },
    ],
  })
  check('无角色标签时按历史 → GLM', r.owner === 'GLM' && r.reason === 'history', JSON.stringify(r))
}

// 7) 测试文件 → 测试
{
  const r = chooseFastFixOwner({
    text: 'FAIL src/vendor.spec.ts > should create vendor',
    host: 'deepseek',
    members,
  })
  check('测试文件 → Kimi', r.owner === 'Kimi', JSON.stringify(r))
}

// 8) 工单 owner 是负责人，但团队里有对应角色 → 不把活又塞回负责人
{
  const r = chooseFastFixOwner({
    text: java,
    host: 'deepseek',
    members,
    tickets: [{ assignee: 'deepseek', files: ['VendorMapper.java'], updatedAt: '2026-11-26T10:00:00Z' }],
  })
  check('负责人是旧 owner 时仍优先角色成员', r.owner === 'GLM', JSON.stringify(r))
}

// 9) 完全没线索 → 负责人兜底
{
  const r = chooseFastFixOwner({ text: '有点卡，帮我看看', host: 'deepseek', members })
  check('无线索 → 负责人兜底', r.owner === 'deepseek' && r.reason === 'fallback-host', JSON.stringify(r))
}

// 9b) 裸文件名命中多个 owner 时不能按"谁最新"猜，回退负责人
{
  const r = chooseFastFixOwner({
    text: 'Error at index.ts:10',
    host: 'deepseek',
    members: members.map((m) => ({ name: m.name })),
    tickets: [
      { assignee: 'GLM', files: ['src/api/index.ts'], updatedAt: '2026-11-25T10:00:00Z' },
      { assignee: 'Qwen', files: ['src/web/index.ts'], updatedAt: '2026-11-26T10:00:00Z' },
    ],
  })
  check('同名裸文件不误派', r.owner === 'deepseek' && r.reason === 'fallback-host', JSON.stringify(r))
}

// 9c) 带目录的路径可以唯一命中 owner
{
  const r = chooseFastFixOwner({
    text: 'Error at src/api/index.ts:10',
    host: 'deepseek',
    members: members.map((m) => ({ name: m.name })),
    tickets: [
      { assignee: 'GLM', files: ['src/api/index.ts'], updatedAt: '2026-11-25T10:00:00Z' },
      { assignee: 'Qwen', files: ['src/web/index.ts'], updatedAt: '2026-11-26T10:00:00Z' },
    ],
  })
  check('完整路径命中对应 owner', r.owner === 'GLM' && r.reason === 'exact-ticket', JSON.stringify(r))
}

// 10) 验收命令：只认单条测试/构建命令，拒绝 shell 组合
check('抽 npm test', extractVerifyCommand('复现步骤：\nnpm test\n') === 'npm test')
check('抽 mvn test', extractVerifyCommand('验证：mvn -q test') === 'mvn -q test')
check('shell 组合拒绝', extractVerifyCommand('npm test && rm -rf /') === '')
check('普通描述不误判', extractVerifyCommand('这个地方有点慢') === '')

// 11) 批量问题拆分：编号 / 分隔线 / 单条堆栈不误拆
{
  const two = '1. VendorMapper.java:46 报错 Exception: multiple keys\n2. VendorList.vue:88 Error: undefined'
  const got = splitErrorIssues(two)
  check('编号列表拆成 2 条', got.length === 2 && got[0].includes('VendorMapper'), JSON.stringify(got))
  const sep = 'Exception: A\n---\nError: B'
  check('分隔线拆成 2 条', splitErrorIssues(sep).length === 2, JSON.stringify(splitErrorIssues(sep)))
  const one = 'Exception: only one\n  at com.x.A(A.java:1)\n  at com.x.B(B.java:2)'
  check('单条堆栈不误拆', splitErrorIssues(one).length === 1, JSON.stringify(splitErrorIssues(one)))
  const prose = '1. 先打开页面\n2. 再点保存'
  check('无语义编号不误拆', splitErrorIssues(prose).length === 1, JSON.stringify(splitErrorIssues(prose)))
}

// 12) 验收步骤识别：起服务/登录/POST → phase=test（交给 runSmoke，不派模型）
{
  const verifyAsk = '起后端(8080)，登录拿 token 后 POST /api/v1/vendors，确认返回 200'
  check('验收步骤识别', isVerificationAsk(verifyAsk))
  check('开发任务不误判', !isVerificationAsk('实现 POST /api/v1/vendors 接口并补单测'))
  check(
    '接口清单型后端实现不误判为验收',
    !isVerificationAsk('后端：JWT 登录鉴权 + 商品管理，接口 POST /api/v1/auth/login、GET/POST /api/v1/products、GET/PUT/DELETE /api/v1/products/{id}'),
  )
  check('样式调整不误判', !isVerificationAsk('登录页样式调整'))
  const planned = planTasks([{ to: 'GLM', ask: verifyAsk }], () => 'GLM')
  check('验收步骤自动进 test 阶段', planned.tasks[0]?.phase === 'test', JSON.stringify(planned.tasks[0]))
  const dev = planTasks([{ to: 'GLM', ask: '实现 POST /api/v1/vendors 接口' }], () => 'GLM')
  check('开发任务保持 dev 阶段', dev.tasks[0]?.phase === 'dev', JSON.stringify(dev.tasks[0]))
}

console.log(`\n${failures === 0 ? '小修 owner 路由校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
