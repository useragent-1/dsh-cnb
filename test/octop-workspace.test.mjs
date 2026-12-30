import assert from 'node:assert/strict'
import { createOctopWorkspace } from '../lib/octop-workspace.js'

const fetchOriginal = globalThis.fetch
const space = { enabled: true, octop: true, status: 'running', sn: 'one', businessId: 'test' }
let logins = 0
const work = createOctopWorkspace({ credentials: async () => ({ username: 'admin', password: 'test' }) })
const run = (command, path, args) => work(space, { command, path, ...args })
try {
  globalThis.fetch = async (url, opts) => {
    const { origin, pathname, searchParams } = new URL(url)
    assert.equal(origin, 'https://test-8088.cnb.run')
    assert.equal(opts.redirect, 'error')
    if (pathname === '/api/auth/login') {
      logins++
      assert.equal(opts.headers.authorization, undefined)
      return Response.json({ access_token: 'temporary' })
    }
    assert.equal(opts.headers.authorization, 'Bearer temporary')
    if (pathname === '/api/agents') return Response.json([
      { owner_username: 'admin', user_id: 1, agent_id: 'other' },
      { owner_username: 'dsh', user_id: 2, agent_id: 'dot' },
    ])
    assert.equal(searchParams.get('as_user'), '2')
    assert.equal(searchParams.get('from_workspace'), 'true')
    assert.ok(pathname.startsWith('/api/agents/dot/'))
    switch (pathname.slice('/api/agents/dot/'.length)) {
      case 'workspace/tree':
        return Response.json([{ path: '.secret' }, { path: 'USER.md' }, { path: 'outbound', is_dir: true }])
      case 'workspace/file':
        assert.equal(searchParams.get('path'), 'USER.md')
        if (opts.method === 'PUT') assert.deepEqual(JSON.parse(opts.body), { content: 'after' })
        return Response.json({ content: 'before' })
      case 'workspace/upload':
        assert.equal(await opts.body.get('file').text(), 'abcdef')
        return Response.json({})
      case 'workspace/download':
        if (searchParams.get('path') === 'picture.png') return new Response(Uint8Array.of(137, 80, 78, 71))
        if (searchParams.get('path') === 'large.txt') return new Response('a'.repeat(20000))
        return new Response('abc')
      case 'skills/hello/enable':
        assert.equal(opts.method, 'POST')
        return Response.json({})
      default: assert.fail(pathname)
    }
  }
  const tree = await run('tree', '', { as_user: 1, agent_id: 'other' })
  assert.deepEqual(tree.items.map(item => item.path), ['outbound'])
  for (const path of ['../USER.md', 'dir/.hidden', 'x/../y', 'a\\b', '/etc/test']) {
    await assert.rejects(run('read', path), /文件路径无效/)
  }
  await assert.rejects(run('save', 'USER.md', { original: 'stale', text: 'after' }), /云端内容已变更/)
  assert.ok((await run('save', 'USER.md', { original: 'before', text: 'after' })).saved)
  assert.ok((await run('skill', null, { slug: 'hello', enabled: true })).enabled)
  await assert.rejects(run('skill', null, { slug: '../hello', enabled: true }), /无效技能/)
  const upload = { name: 'a.txt', size: 6, offset: 0, content: 'YWJj' }
  const { uploadId } = await run('upload', null, upload)
  await assert.rejects(run('upload', null, { ...upload, offset: 3 }), /上传已失效/)
  const { path } = await run('upload', null, { ...upload, offset: 3, uploadId, content: 'ZGVm' })
  assert.match(path, /^uploads\/[a-f0-9-]+-a\.txt$/)
  assert.equal((await run('download', path)).content, 'YWJj')
  assert.deepEqual(await run('attachment', path), { path, text: 'abc' })
  for (const name of ['picture.png', 'large.txt']) assert.deepEqual(await run('attachment', name), { path: name })
  await assert.rejects(run('attachment', '../out'), /文件路径无效/)
  assert.equal(logins, 1)
  space.sn = 'two'
  await run('tree', '')
  assert.equal(logins, 2)
  space.enabled = false
  await assert.rejects(run('tree', ''), /请先启动/)
  console.log('Octop workspace OK · agent scoping, path restrictions, files, edits, skills, sessions')
} finally {
  globalThis.fetch = fetchOriginal
}
