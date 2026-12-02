/**
 * 「往列表里再加一个账号」与「切换过去用」是两件事，必须能分开。
 *
 * 一次扫码天然意味着「现在起用这个账号」—— 但那正是添加账号时**不该**发生的事：
 * 用户正在看自己的仓库，加个小号之后列表突然换成别人的，看起来像数据丢了。
 *
 * 这些用例钉住三件事：
 *
 *  1. host 端 `writeRecord({ keepActive: true })` 只把新账号写进列表，当前账号不动；
 *  2. 扫码轮询把 `addOnly` 记在这一次 attempt 上（轮询是另一个请求，不能靠参数
 *     一路传），确认之后按它决定要不要切；
 *  3. 没拿到会话的 session-only 结果什么都不写 —— 一条 token 与 session 都为空的
 *     记录证明不了任何事，写下来会变成「什么都没拿到却被记成登录过」。
 *
 * 另外覆盖 `accounts.dedupe`：同一身份的多条记录会让「切到哪一条」不可预测，
 * 而且其中一条可能是过期令牌 —— 清理必须保住当前在用的那条。
 */
import assert from 'node:assert/strict'
import { apply } from '../lib/index.js'

const originalFetch = globalThis.fetch
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** A credential store that behaves like the real one: `undefined` means "leave it". */
function harness(seed) {
  const records = new Map(Object.entries(seed ?? {}))
  const credentials = {
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next === undefined) return records.get(key)
      records.set(key, next)
      return next
    },
    async deleteRecord(key) { records.delete(key) },
  }
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    get: (name) => (name === 'credentials' ? credentials : undefined),
    inject() {},
    logger: { warn() {}, info() {}, error() {} },
  }
  return { api: apply(ctx, {}), records }
}

/** A payload as the vault stores it, reduced to what these cases look at. */
function payload(user, extra = {}) {
  return {
    token: 'token-' + user.username,
    description: 'dsh-cnb plugin',
    tokenName: 'dsh-cnb plugin',
    expiredAt: null,
    loginAt: '2026-12-02T00:00:00.000Z',
    user,
    scope: 'repo-code:rw',
    scopeProfile: 'full',
    session: 'csrftoken=x',
    sessionSavedAt: '2026-12-02T00:00:00.000Z',
    ...extra,
  }
}

/** The stored index, or an empty one. */
function indexOf(records) {
  return records.get('dsh-cnb/accounts')?.payload ?? { accounts: [], activeId: null }
}

// --- 1. keepActive writes the account but leaves the pointer alone ----------
{
  const first = payload({ username: 'first', nickname: '先来的' })
  const { api, records } = harness({
    'dsh-cnb/cnb-token': { kind: 'grant', payload: first },
  })
  // Adopt the pre-existing sign-in so the vault has one account to leave alone.
  await api.listAccounts()

  const before = indexOf(records).activeId
  assert.ok(before !== null, 'the existing sign-in must have been adopted')

  const added = await api.__test.writeRecord(payload({ username: 'second', nickname: '小号' }), { keepActive: true })
  assert.equal(added.created, true, 'the second account is new')
  assert.equal(added.keptActive, before, 'the pointer stays on the account that was in use')

  const after = indexOf(records)
  assert.equal(after.accounts.length, 2, 'both accounts are listed')
  assert.equal(after.activeId, before, 'and the active id did not move')

  // The active credential record still holds the first account's token.
  const active = records.get('dsh-cnb/cnb-token').payload
  assert.equal(active.user.username, 'first', 'the live credential is untouched')
}

// --- 2. without keepActive the new account does become current --------------
{
  const { api, records } = harness({
    'dsh-cnb/cnb-token': { kind: 'grant', payload: payload({ username: 'first' }) },
  })
  await api.listAccounts()
  const written = await api.__test.writeRecord(payload({ username: 'second' }), {})
  assert.equal(written.keptActive, null, 'a normal write switches')
  assert.equal(written.replaced !== null, true, 'and reports who it replaced')
  assert.equal(records.get('dsh-cnb/cnb-token').payload.user.username, 'second')
  assert.equal(indexOf(records).activeId, written.id)
}

// --- 3. sign-in again as the same person refreshes, it does not duplicate ---
{
  const { api, records } = harness({
    'dsh-cnb/cnb-token': { kind: 'grant', payload: payload({ username: 'first' }) },
  })
  await api.listAccounts()
  const again = await api.__test.writeRecord(payload({ username: 'first' }), { keepActive: true })
  assert.equal(again.created, false, 'the same username is the same account')
  assert.equal(indexOf(records).accounts.length, 1, 'so the list does not grow')
}

// --- 4. a user-set label survives a refresh --------------------------------
{
  const { api, records } = harness({
    'dsh-cnb/cnb-token': { kind: 'grant', payload: payload({ username: 'first' }) },
  })
  const listed = await api.listAccounts()
  const id = listed.accounts[0].id
  await api.renameAccount({ id, label: '我给它起的名字' })
  await api.__test.writeRecord(payload({ username: 'first', nickname: '改了昵称' }), { keepActive: true })
  const renamed = indexOf(records).accounts.find((entry) => entry.id === id)
  assert.equal(renamed.label, '我给它起的名字', 'signing in must not undo a rename')
}

// --- 5. dedupe keeps the active row and drops the shadow ------------------
{
  const now = Date.now()
  const stale = new Date(now - 86_400_000).toISOString()
  const fresh = new Date(now).toISOString()
  const index = {
    version: 1,
    activeId: 'acc-aaaaaaaa',
    updatedAt: fresh,
    accounts: [
      {
        id: 'acc-aaaaaaaa', identity: 'user:same', label: 'ren', labelCustom: false,
        username: 'same', nickname: 'ren', description: null, tokenName: null,
        loginAt: stale, expiredAt: null, scopeProfile: 'full',
        tokenStored: true, sessionStored: false, savedAt: stale, lastUsedAt: stale,
      },
      {
        // Same identity, healthier-looking but NOT active: it must still go.
        id: 'acc-bbbbbbbb', identity: 'user:same', label: 'ren（导入）', labelCustom: false,
        username: 'same', nickname: 'ren', description: null, tokenName: null,
        loginAt: fresh, expiredAt: null, scopeProfile: 'imported',
        tokenStored: true, sessionStored: false, savedAt: fresh, lastUsedAt: fresh,
      },
      {
        id: 'acc-cccccccc', identity: 'user:other', label: '小号', labelCustom: false,
        username: 'other', nickname: '小号', description: null, tokenName: null,
        loginAt: fresh, expiredAt: null, scopeProfile: 'full',
        tokenStored: true, sessionStored: false, savedAt: fresh, lastUsedAt: fresh,
      },
    ],
  }
  const { api, records } = harness({ 'dsh-cnb/accounts': { kind: 'grant', payload: index } })
  const result = await api.__test.dedupe()
  assert.deepEqual(result.removed, ['acc-bbbbbbbb'], 'only the same-identity shadow is dropped')
  assert.equal(result.kept, 2, 'the active row and the other person both survive')
  const after = indexOf(records)
  assert.equal(after.activeId, 'acc-aaaaaaaa', 'the pointer never moved')
  assert.ok(after.accounts.some((entry) => entry.id === 'acc-aaaaaaaa'))
  assert.ok(after.accounts.some((entry) => entry.id === 'acc-cccccccc'))
}

// --- 6. dedupe is a no-op when nothing is duplicated ----------------------
{
  const { api } = harness({})
  const result = await api.__test.dedupe()
  assert.deepEqual(result.removed, [], 'an empty vault has nothing to clean')
}

// --- 7. the client sends addOnly / keepActive, so the panel can rely on it --
{
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /callApi\('login\.begin', \{ addOnly: true \}\)/,
    'the add-account panel must ask for an add-only sign-in')
  assert.match(source, /callApi\('login\.importToken', \{ token: [^}]*keepActive: true \}\)/,
    'an imported token joins the list without becoming current')
  assert.match(source, /callApi\('accounts\.dedupe'/,
    'the panel offers the duplicate cleanup')
}

// --- 8. the session-only branch stores nothing without a session ----------
{
  const { api, records } = harness({})
  globalThis.fetch = async () => json(200, {})
  try {
    const outcome = await api.__test.storeSessionOnly({ token: '', user: { username: 'nobody' } })
    assert.equal(outcome.id, null, 'no session means no record id')
    assert.equal(records.has('dsh-cnb/cnb-token'), false,
      'a record with neither token nor session proves nothing and must not be written')
  } finally {
    globalThis.fetch = originalFetch
  }
}

console.log('multi-account OK · add-without-switching, dedupe keeps the active row, nothing empty is stored')
