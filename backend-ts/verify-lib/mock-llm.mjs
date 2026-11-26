/**
 * 假 OpenAI 兼容网关（2026-11-24）
 *
 * 以前 16 个 verify-*.mjs 各自重写一遍：读 body、writeHead、拼 `data: {...}\n\n`、
 * 最后写 `[DONE]`。这里收成一份，脚本只写"这一轮回什么"。
 *
 * 用法：
 *   const mock = await startMockLlm(({ text, toolCall, end, fail, n, body }) => {
 *     if (n === 1) { toolCall('write', { file_path: 'a.txt', content: 'hi' }); end(); return }
 *     text('done'); end()
 *   })
 *   // mock.url / mock.port / mock.calls() / await mock.close()
 */
import { createServer } from 'node:http'

export function startMockLlm(handler, options = {}) {
  let calls = 0
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (b) => (raw += b))
    req.on('end', async () => {
      calls += 1
      let body = {}
      try {
        body = JSON.parse(raw)
      } catch {
        res.writeHead(400, { 'content-type': 'text/plain' }).end('bad json')
        return
      }
      let started = false
      const sseStart = () => {
        if (started) return
        started = true
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          ...(options.headers ?? {}),
        })
      }
      const send = (obj) => {
        sseStart()
        res.write(`data: ${JSON.stringify(obj)}\n\n`)
      }
      const finish = () => {
        sseStart()
        res.write('data: [DONE]\n\n')
        res.end()
      }
      const text = (t, opts = {}) => {
        send({ choices: [{ index: 0, delta: { content: String(t) } }] })
        send({
          choices: [{ index: 0, delta: {}, finish_reason: opts.finish ?? 'stop' }],
          ...(opts.usage ? { usage: opts.usage } : {}),
        })
      }
      const toolCall = (name, args, id = 'call_1') => {
        send({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    type: 'function',
                    function: { name, arguments: JSON.stringify(args ?? {}) },
                  },
                ],
              },
            },
          ],
        })
        send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      }
      const fail = (code, message) => {
        if (started) {
          res.end()
          return
        }
        started = true
        res.writeHead(code, { 'content-type': 'text/plain' }).end(String(message ?? ''))
      }
      const ctx = {
        body,
        raw,
        chars: raw.length,
        req,
        res,
        send,
        end: finish,
        text,
        toolCall,
        fail,
        n: calls,
        calls: () => calls,
        messages: Array.isArray(body.messages) ? body.messages : [],
        tools: Array.isArray(body.tools) ? body.tools : [],
        hasToolResult: (Array.isArray(body.messages) ? body.messages : []).some(
          (m) => m.role === 'tool' || (Array.isArray(m.tool_calls) && m.tool_calls.length > 0),
        ),
      }
      try {
        await handler(ctx)
      } catch (e) {
        try {
          fail(500, `mock handler error: ${String(e?.message ?? e)}`)
        } catch {
          /* 已经结束就忽略 */
        }
      }
    })
  })
  return new Promise((ok) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      let closed = false
      ok({
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        calls: () => calls,
        // 幂等关闭：脚本里重复调 close() 不会报错；顺手断开 keep-alive，
        // 否则 server.close() 会一直等那些连接（实测能把用例挂住）。
        close: () =>
          new Promise((done) => {
            if (closed) return done()
            closed = true
            server.close(() => done())
            server.closeAllConnections?.()
          }),
      })
    })
  })
}
