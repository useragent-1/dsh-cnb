/**
 * NPC 清单的实时合并规则 —— 不用真网，用 mock 的 /ranks/npc/weekly 验证：
 *
 * 1. CodeBuddy 的 NPC 仓库已改名 npc/WorkBuddyCode，主条目 slug 必须跟着改；
 *    内置角色表是页面当前 12 个模型，旧的 hy4-flash / kimi-k3.1-pro 等已不在。
 * 2. 榜单里 path 为空的 WorkBuddyCode / CodeBuddy 是渠道汇总孤儿行，
 *    必须并入 npc/WorkBuddyCode，面板不能出现两行同名。
 * 3. 榜单只给近期跑过的 8 个角色，内置的 12 个角色要补齐，且 roleStats 用新指标。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-cnb-npc-'))

import { apply } from '../lib/index.js'
import { HOT_NPCS } from '../lib/hot-npcs.js'

const originalFetch = globalThis.fetch
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const rank = {
  updated_at: '2026-12-27T07:00:01Z',
  rank_list: [
    { npc_name: 'WorkBuddyCode', path: '', built_total: 19829, merged_pull_total: 6248, created_pull_total: 7633, rank_delta: 0, is_new_on_rank: false },
    { npc_name: 'CodeBuddy', path: '', built_total: 798978, merged_pull_total: 133513, created_pull_total: 162557, rank_delta: -1, is_new_on_rank: false },
    { npc_name: 'deepseek-v4.1-flash', path: 'npc/WorkBuddyCode', built_total: 6018, merged_pull_total: 1722, created_pull_total: 2037 },
    { npc_name: 'hy4.1-flash', path: 'npc/WorkBuddyCode', built_total: 36, merged_pull_total: 0, created_pull_total: 1 },
    { npc_name: 'qwen4-max', path: 'npc/WorkBuddyCode', built_total: 7, merged_pull_total: 0, created_pull_total: 0 },
    { npc_name: 'hy4-flash', path: 'npc/WorkBuddyCode', built_total: 901, merged_pull_total: 263, created_pull_total: 289 },
    { npc_name: 'i.o/x', path: '', built_total: 34351, merged_pull_total: 1504, created_pull_total: 5000 },
  ],
}
globalThis.fetch = async (url) => {
  const target = String(url)
  if (target.includes('/ranks/npc/')) return json(200, rank)
  return json(200, {})
}

try {
  const credentials = { async readRecord() { return { kind: 'grant', payload: { token: 'test', session: 'a=b' } } } }
  const api = apply({ effect(fn) { fn(); return () => {} }, get(key) { if (key === 'credentials') return credentials }, inject() {} }, {})
  const result = await api.runOperation('npc.search', {})
  assert.equal(result.source, 'rank')
  const items = result.items
  // 仓库级孤儿行不再单独出现
  assert.ok(!items.some((item) => item.slug === 'CodeBuddy'), '裸 CodeBuddy 汇总行应被并入 NPC 仓库')
  assert.ok(!items.some((item) => item.slug === 'WorkBuddyCode'), '裸 WorkBuddyCode 汇总行应被并入 NPC 仓库')
  const wb = items.find((item) => item.slug === 'npc/WorkBuddyCode')
  assert.ok(wb, 'npc/WorkBuddyCode 必须在列表里')
  // 仓库别名 npc/CodeBuddy 不作为独立行出现（内置清单里它是 WorkBuddyCode 的别名）
  assert.ok(!items.some((item) => item.slug === 'npc/CodeBuddy'), 'npc/CodeBuddy 作为别名不应另起一行')
  // 12 个角色齐全（榜单 3 个 + 内置补齐），顺序与 NPC 页面一致
  assert.equal(wb.roles.length, 12)
  assert.deepEqual(wb.roles, [
    'deepseek-v4.1-flash', 'hy4.1-flash', 'hy4', 'minimax-m4', 'qwen4-max', 'kimi-k3.2-flash',
    'glm-5.4', 'glm-5.3-flashx', 'glm-5.3-flash', 'space-bunny', 'step-5', 'mimo-v2.6-pro',
  ])
  assert.ok(!wb.roles.includes('hy4-flash'), 'hy4-flash 已不在当前 NPC 角色表')
  assert.ok(!wb.roles.includes('kimi-k3.1-pro'))
  // 指标来自最新页面快照
  assert.equal(wb.roleStats['deepseek-v4.1-flash'].tps, 283)
  assert.equal(wb.roleStats['deepseek-v4.1-flash'].price, '0.00')
  assert.equal(wb.roleStats['hy4'].price, '0.70')
  assert.equal(wb.roleStats['qwen4-max'].price, '4.18')
  assert.equal(wb.roleStats['mimo-v2.6-pro'].tps, null)
  // 孤儿行（path 为空的 WorkBuddyCode 与 CodeBuddy）的热度并入主行
  assert.equal(wb.totalBuilt, 798978)
  assert.equal(wb.built, 798978)
  // 没有别名条目另起一行；内置 12 个角色之外，榜单新增角色仍保留
  assert.ok(!items.some((item) => item.slug === 'npc/CodeBuddy'))
  assert.equal(result.total, items.length)
  // 内置文案补上
  assert.equal(wb.slogan, '准备好改变您的开发方式了吗？')
  assert.ok(wb.prs > 0)
  // 默认角色指标挂在顶层，供面板兜底
  assert.equal(result.roleStats['deepseek-v4.1-flash'].tps, 283)

  // 内置主条目本身也验证一遍
  const primary = HOT_NPCS.find((entry) => entry.slug === 'npc/WorkBuddyCode')
  assert.ok(primary)
  assert.deepEqual(primary.aliases, ['npc/CodeBuddy'])
  assert.equal(primary.roles.length, 12)
  assert.equal(primary.roleStats['hy4.1-flash'].tps, 172)
  console.log('npc list OK')
} finally {
  globalThis.fetch = originalFetch
}
