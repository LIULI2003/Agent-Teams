import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { decryptKeys } from '../core/dpapi.ts'

const caseFile = JSON.parse(readFileSync('.run/rs_key_case.json', 'utf8')) as { aid: string; key: string }
const db = new DatabaseSync(resolve('Release/data/agentteams.db'))
const row = db.prepare('SELECT api_key FROM agents WHERE id=?1').get(caseFile.aid) as { api_key?: string }
const blob = String(row?.api_key ?? '')
const plain = await decryptKeys({ x: blob })
const got = plain.get('x') ?? ''
console.log('  blob 前缀:', blob.slice(0, 10), '| 长度', blob.length)
console.log('  TS 解出:', got.slice(0, 6) + '…' + got.slice(-4), '| 与明文一致:', got === caseFile.key)