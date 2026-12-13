/** Exercise both HTTP hops with no external network, tokens or model usage. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { apply } from '../lib/index.js'
import { GatewayProxy, aggregateSse, completionToSse } from '../lib/gateway-proxy.js'

const sent = []
let respond
const upstream = createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  sent.push(JSON.parse(text))
  respond(res)
})
upstream.listen(0, '127.0.0.1')
await once(upstream, 'listening')
const proxy = new GatewayProxy({
  port: 0, apiKey: 'demo-key',
  resolve: async () => ({ repo: 'example/test', token: 'test-only' }),
  upstream: () => 'http://127.0.0.1:' + upstream.address().port,
})
const messages = [
  { role: 'system', content: 'Write plainly.' },
  { role: 'user', content: '请帮忙检查代码' },
  { role: 'assistant', content: '好的' },
  { role: 'user', content: '继续' },
]
const post = (stream = false) => fetch(proxy.baseUrl + '/chat/completions', {
  method: 'POST', signal: AbortSignal.timeout(5000),
  headers: { authorization: 'Bearer demo-key', 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'demo', messages, stream, max_completion_tokens: 123, store: false }),
})
const json = (status, obj, headers = {}) => res => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(obj))
}
const sse = res => res.writeHead(200, { 'content-type': 'text/event-stream' })
const event = obj => 'data: ' + JSON.stringify(obj) + '\r\n\r\n'
const choice = (index, delta, finish_reason = null) => ({ index, delta, finish_reason })
const delta = (index, id, name, args) => ({ index, id, function: { name, arguments: args } })
try {
  await proxy.start()
  /**
   * 指纹类拦截（11128 / 11288 / "Unapproved channel"）现在会**换形态再试一级**，
   * 所以上游看到的往返次数不再是 1。
   *
   * 为什么这是对的：上游对请求体做内容指纹风控，命中就确定性拒绝 —— 同一份
   * body 原样重发 N 次全拦。唯一有效的动作是换形态（折 system → 逐词打散），
   * 三级都保留语义。原样重发才该被视为 bug。
   *
   * 断言因此变成：至少发过一次；最后一次仍是完整的 messages、stream 为 true、
   * 预算原样；且若发生了重试，第二次的形态必须**与前一次不同**（证明走了阶梯
   * 而不是原样重发）。
   */
  for (const [body, code] of [
    [{ code: 11128 }, '11128'],
    [{ error: { code: '11288', message: 'denied' } }, '11288'],
    [{ msg: 'Unapproved channel' }, 'fingerprint'],
  ]) {
    const before = sent.length
    respond = json(400, body)
    const r = await post(true)
    assert.equal(r.status, 400)
    const { error } = await r.json()
    assert.equal(error.code, code)
    assert.match(error.message, /渠道/)
    assert.ok(sent.length > before, 'at least one upstream call was made')
    const attempts = sent.slice(before)
    /**
     * 语义必须在，但**形状可以不原样**：1 级会把 system 折进首条 user
     * （`System instructions:\n<system>\n\n<user>`），2 级还会逐个打散非 user
     * 文本。所以这里校验的是「system 与 user 的文字都还在、条数没丢」，
     * 而不是逐字相等 —— 逐字相等恰恰是原样重发才会满足的条件。
     */
    const flat = JSON.stringify(attempts.at(-1).messages)
    assert.ok(flat.includes('Write plainly.'), 'system 文本必须保留')
    assert.ok(flat.includes('请帮忙检查代码'), 'user 文本必须保留')
    assert.ok(flat.includes('好的') && flat.includes('继续'), '后续轮次必须保留')
    assert.equal(attempts.at(-1).stream, true)
    assert.equal(attempts.at(-1).max_tokens, 123)
    assert.equal(attempts.at(-1).store, undefined)
    if (attempts.length > 1) {
      assert.notDeepEqual(
        attempts.at(-1), attempts.at(-2),
        'a retry must change the request shape, never resend the same body',
      )
    }
  }
  const denied = { error: { code: 'limit', type: 'rate_limit_error', message: 'try later', param: null } }
  respond = json(429, denied, { 'retry-after': '5' })
  const failure = await post()
  assert.equal(failure.status, 429)
  assert.equal(failure.headers.get('retry-after'), '5')
  assert.deepEqual(await failure.json(), denied)
  const multi = [
    ': ping\r\n',
    event({ id: 'abc', model: 'real', choices: [
      choice(1, { content: '第二项' }), choice(0, { reasoning_content: '思考' }),
    ] }),
    event({ choices: [choice(0, { tool_calls: [delta(1, 'a', 'read', '{"x":'), delta(0, 'z', 'get', '{')] })] }),
    event({ choices: [
      choice(0, { tool_calls: [delta(0, undefined, 'File', '}'), delta(1, undefined, '', '1}')] }, 'tool_calls'),
      choice(1, { content: '🙂' }, 'length'),
    ] }),
    event({ choices: [], usage: { total_tokens: 14 } }),
    'data: [DONE]',
  ].join('')
  respond = res => {
    sse(res)
    const bytes = Buffer.from(multi)
    const split = bytes.indexOf('🙂') + 1
    res.write(bytes.subarray(0, split))
    setTimeout(() => res.end(bytes.subarray(split)), 10)
  }
  const result = await (await post()).json()
  assert.deepEqual(result, aggregateSse(multi, { model: 'demo' }))
  assert.equal(result.usage.total_tokens, 14)
  assert.equal(result.choices[1].message.content, '第二项🙂')
  assert.equal(result.choices[1].finish_reason, 'length')
  const first = result.choices[0].message
  assert.deepEqual(first.tool_calls.map(t => t.id), ['z', 'a'])
  assert.equal(first.tool_calls[0].function.name, 'getFile')
  assert.equal(first.tool_calls[1].function.arguments, '{"x":1}')
  assert.equal(first.reasoning_content, '思考')
  const roundtrip = completionToSse(result)
  assert.match(roundtrip, /chat\.completion\.chunk/)
  assert.equal(roundtrip.match(/"usage"/g).length, 1)
  assert.deepEqual(aggregateSse(roundtrip), result)
  respond = json(200, result)
  assert.equal(await (await post(true)).text(), roundtrip)

  // No tail is sent until the client actually receives the first event.
  const head = event({ choices: [choice(0, { content: 'first' })] })
  let end
  respond = res => {
    sse(res)
    res.write(head)
    end = () => res.end('data: [DONE]\n\n')
  }
  const reader = (await post(true)).body.getReader()
  const decoder = new TextDecoder()
  assert.equal(decoder.decode((await reader.read()).value), head)
  end()
  assert.equal(decoder.decode((await reader.read()).value), 'data: [DONE]\n\n')
  assert.ok((await reader.read()).done)

  // Closing the client must release the model connection, even with no new data.
  let closed
  respond = res => {
    closed = once(res, 'close', { signal: AbortSignal.timeout(3000) })
    sse(res)
    res.write(head)
  }
  const cancelled = (await post(true)).body.getReader()
  await cancelled.read()
  await cancelled.cancel()
  await closed
  for (const text of ['', head, 'data: {malformed}\n\ndata: [DONE]']) {
    respond = res => { sse(res); res.end(text) }
    assert.equal((await post()).status, 502)
  }
  respond = res => { sse(res); res.end(event({ error: { code: '11288', message: 'denied' } })) }
  assert.equal((await post()).status, 400)

  const host = apply({ effect() {}, inject() {}, get() {} }, {})
  const verify = () => host.verifyCloudGateway({ url: proxy.baseUrl, key: 'demo-key', model: 'demo' })
  respond = json(400, { errcode: '11288' })
  const report = await verify()
  assert.equal(report.ok, false)
  assert.equal(report.code, 11288)
  assert.equal(report.kind, 'fingerprint')
  respond = json(200, { choices: [{ message: { content: '' } }] })
  assert.equal((await verify()).ok, false)
  respond = json(200, { model: 'actual', choices: [{ message: { content: 'OK' } }] })
  const valid = await verify()
  assert.ok(valid.ok && valid.elapsedMs >= 0)
  /**
   * `model` 是**请求的**那个 id，`served` 是上游**实际回的**那个。
   *
   * 两者分开记，才能表达「链路通、但你选的模型没被用」这种状态 ——
   * v1 端点忽略 model 字段时，`model` 仍然等于 `demo`、`served` 却是别的。
   * 合成一个字段会让这种最贵的故障看不出来。
   */
  assert.equal(valid.model, 'demo')
  assert.equal(valid.served, 'actual')
  assert.equal(valid.requested, 'demo')
  assert.equal(valid.routedElsewhere, 'actual', 'a different served model is surfaced as a warning')
  console.log('gateway-http OK · single request, SSE, tool order, usage, errors, verification')
} finally {
  proxy.server?.closeAllConnections()
  upstream.closeAllConnections()
  upstream.close()
  await proxy.stop()
}
