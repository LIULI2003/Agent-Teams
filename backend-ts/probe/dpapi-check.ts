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