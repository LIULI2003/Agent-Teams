/**
 * DPAPI 解密自检：读库里每个成员的 api_key 密文，解密并打印长度与前缀/尾缀。
 *
 * 什么时候用：怀疑"密钥存进去解不出来"（换机器、换 Windows 用户后最常见）。
 * 用法：node backend-ts/probe/dpapi-check.ts
 * 安全：只打印长度和首尾 4-6 位，不输出完整密钥。
 */
import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { decryptKeys } from '../core/dpapi.ts'

const ROOT = resolve(process.env.AT_ROOT ?? resolve(process.cwd(), '..'))
const db = new DatabaseSync(resolve(ROOT, 'Release/data/agentteams.db'))
const rows = db.prepare('SELECT id, name, api_key FROM agents').all() as Array<{ id: string; name: string; api_key: string }>
const blobs: Record<string, string> = {}
for (const r of rows) blobs[r.id] = r.api_key
const t0 = Date.now()
const plain = await decryptKeys(blobs)
console.log('解密耗时', Date.now() - t0, 'ms')
for (const r of rows) {
  const k = plain.get(r.id) ?? ''
  console.log(`  ${r.name.padEnd(10)} len=${String(k.length).padStart(3)} prefix=${k.slice(0, 6)} tail=${k.slice(-4)}`)
}