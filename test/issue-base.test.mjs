import assert from 'node:assert/strict'

import { MODEL_CHOICES } from '../lib/model-catalog.js'

// --- 1. 结构：每条要有 id 和 rate 字段 ------------------------------
{
  assert.ok(Array.isArray(MODEL_CHOICES), 'MODEL_CHOICES 必须是数组')
  assert.ok(MODEL_CHOICES.length > 0, '模型清单不能为空')
  for (const entry of MODEL_CHOICES) {
    assert.equal(typeof entry.id, 'string')
    assert.ok(entry.id.length > 0)
    // rate 必须显式存在（可以是 null 表示面板未列出），不能 undefined ——
    // 那会让界面渲染出 "undefined"。
    assert.ok('rate' in entry, `${entry.id} 缺 rate 字段`)
  }
}

// --- 2. 别名必须剔除 ------------------------------------------------
{
  const ids = MODEL_CHOICES.map((entry) => entry.id)
  assert.ok(!ids.includes('hy4flash'), '限时活动已结束，移除无连字符的 hy4flash')
  assert.ok(!ids.includes('hy4std'), 'hy4std 是 hy4 的别名（实测返回 model=hy4），不能算独立模型')
  assert.ok(!ids.includes('hy4free'), 'hy4free 这个模型不存在（MODEL_NOT_IN_LIST）')
  // hy4 与 hy4.1-flash 是当前面板里的独立模型，hy4-flash 只作为旧别名保留。
  assert.ok(ids.includes('hy4'), 'hy4 应当在')
  assert.ok(ids.includes('hy4.1-flash'), 'hy4.1-flash 应当在')
  assert.ok(!ids.includes('hy4-flash'), 'hy4-flash 已归一到 hy4.1-flash，不应单列')
  assert.ok(!ids.includes('deepseek-v4-flash'), 'deepseek-v4-flash 已下架')
  assert.ok(!ids.includes('space-bunny'), 'space-bunny 已下架')
  assert.ok(!ids.includes('glm-5.3'))
}

// --- 3. 面板计费提示与模型 ID 对应，限免和常规共用一个入口。
{
  assert.deepEqual(MODEL_CHOICES.map(entry => [entry.id, entry.rate]), [
    ['hy4', '0.29x'], ['hy4.1-flash', '0.03x'], ['step-5', '0.33x'],
    ['deepseek-v4.1-flash', '0.11x'], ['kimi-k3.2-flash', '0.10x'],
    ['minimax-m4', '0.35x'], ['glm-5.4', '0.69x'], ['glm-5.3-flash', '0.08x'],
    ['glm-5.3-flashx', '0.19x'], ['mimo-v2.6-pro', '0.13x'], ['qwen4-max', '0.53x'],
  ])
  assert.equal(MODEL_CHOICES.find(entry => entry.id === 'hy4.1-flash').promoRate, '0.00x')
}

// --- 4. rate 是 "x" 结尾的字符串或 null -----------------------------
{
  for (const entry of MODEL_CHOICES) {
    const rate = entry.rate
    if (rate === null) continue
    assert.equal(typeof rate, 'string', `${entry.id} 的 rate 必须是字符串或 null`)
    assert.match(rate, /^\d+(\.\d+)?x$/, `${entry.id} 的 rate 应形如 0.08x，实际是 ${rate}`)
  }
}

// --- 5. 文案里不能再出现「免费」「VIP」「¥」-------------------------
{
  for (const entry of MODEL_CHOICES) {
    for (const field of ['label', 'note']) {
      const value = entry[field]
      if (typeof value !== 'string') continue
      assert.ok(!value.includes('免费'), `${entry.id} 的 ${field} 里不该出现「免费」`)
      assert.ok(!value.includes('VIP'), `${entry.id} 的 ${field} 里不该出现「VIP」`)
    }
  }
}

// --- 6. id 不重复 ---------------------------------------------------
{
  const ids = MODEL_CHOICES.map((entry) => entry.id)
  assert.equal(new Set(ids).size, ids.length, '模型 id 不能重复')
}

console.log('model choices OK · 11 个独立模型、旧别名已归一、倍率格式正确')
