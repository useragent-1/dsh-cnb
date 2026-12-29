import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const requests = []
let client
runInNewContext(source.replace('return { inject, apply, Panel', 'return { callApi, inject, apply, Panel'), {
  window: { __ModuleLoader__: { load: ({ factory }) => { client = factory(() => ({})) } } },
  document: { baseURI: 'https://example.test/dsh/' },
  URL,
  async fetch(url) {
    requests.push(url)
    return requests.length === 1 ? new Response('', { status: 404 }) : Response.json({ ok: true, result: 'done' })
  },
})

for (const modern of [false, true]) {
  const names = []
  client.apply({
    layout: modern ? { selectPanel() {} } : {},
    slots: {
      inject: (_, register) => register(),
      register: ({ name }) => names.push(name),
    },
  })
  assert.deepEqual(names, modern
    ? ['sidebar.panellist', 'main', 'conversation.input.right']
    : ['sidebar.footer.action', 'conversation.input.right'])
}

assert.equal(await client.callApi('market.job?id=a%2Fb'), 'done')
assert.deepEqual(requests, [
  '/dsh/api/dsh-cnb.api?op=market.job&id=a%2Fb',
  '/dsh/dsh-cnb/api/market.job?id=a%2Fb',
])
