import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = readFileSync(join(import.meta.dirname, 'server.ts'), 'utf8')
const fileRpc = readFileSync(join(import.meta.dirname, 'rpc/file.ts'), 'utf8')

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('聊天消息不再硬编码拦截“运行”', !src.includes('/^(运行|run|\\/run)\\s*$/i'))
check('聊天消息不再存在运行专用并发锁', !src.includes('RUN_COMMAND_RUNNING'))
check('不再在聊天层写死启动回执', !src.includes('项目没有启动成功：'))
check('工作区运行按钮仍调用 fileRun', fileRpc.includes('fileRun: async (body: Row)'))
check('普通消息仍进入统一发送路径', src.includes('} else if (!approvedPlan) {') && src.includes('insertMessage(gid, 1, null, null, text)'))

console.log(`\n${failures === 0 ? '聊天运行硬编码校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
