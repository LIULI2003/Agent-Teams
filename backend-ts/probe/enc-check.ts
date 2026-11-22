import { encryptKey, decryptKeys } from '../core/dpapi.ts'
const plain = 'sk-test-1234567890'
const blob = await encryptKey(plain)
console.log('blob:', blob ? blob.slice(0, 16) + '… len=' + blob.length : 'null')
if (blob) {
  const back = await decryptKeys({ t: blob })
  console.log('解回:', JSON.stringify(back.get('t')), '| 一致:', back.get('t') === plain)
}