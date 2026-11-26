/**
 * API Key 加密（DPAPI）往返测试
 *
 * 用法：node backend-ts/verify-dpapi.mjs
 *
 * 从 `probe/enc-check.ts` 收编（2026-11-25）。以前它只是个"跑一下看看打印"的探针，
 * 现在改成有断言的用例：加密 → 解密 → 必须拿回原文；空值/坏值不能炸。
 */
import { decryptKeys, encryptKey } from './core/dpapi.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const plain = 'sk-verify-1234567890-abcdefghijklmn'

const blob = await encryptKey(plain)
check('加密返回非空', typeof blob === 'string' && blob.length > 0, String(blob))
check('密文不是明文', blob !== plain)
check('密文可重复前缀稳定（base64-ish）', /^[A-Za-z0-9+/=_-]+$/.test(String(blob).slice(0, 16)))

if (blob) {
  const back = await decryptKeys({ probe: blob })
  check('解密拿回原文', back.get('probe') === plain, String(back.get('probe')))
}

// 同一明文两次加密应得到不同密文（DPAPI 每次带随机熵），但都能解回原文
const blob2 = await encryptKey(plain)
if (blob && blob2) {
  check('两次加密密文不同', blob !== blob2)
  const pair = await decryptKeys({ a: blob, b: blob2 })
  check('两条密文都解回原文', pair.get('a') === plain && pair.get('b') === plain)
}

// 坏输入不能抛
const empty = await decryptKeys({})
check('空输入返回空表', empty.size === 0)
const junk = await decryptKeys({ bad: 'not-a-real-blob' })
check('坏密文返回空/缺省，不抛异常', !junk.get('bad') || typeof junk.get('bad') === 'string')
const nul = await encryptKey('')
check('空串加密不抛（返回 null 或空串）', nul === null || typeof nul === 'string')

console.log(`\n${failures === 0 ? 'DPAPI 往返校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
