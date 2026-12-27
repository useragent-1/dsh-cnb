/**
 * The gateway serves six models; the plugin used to advertise one.
 *
 * Offering a single model made the panel look like the gateway had nothing usable, and
 * the selector showed one entry against a service that answered for six.
 *
 * The gateway exposes no model list — `/v1/models`, `/models` and `/model/list` all
 * answer 404 — so the catalogue has to be carried.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')

/** The ids the live gateway answered for. */
/**
 * 实测清单（2026-12-27，`api.cnb.cool/-/ai-ide/v2` 逐个真调用）。
 *
 * 当前可用 6 个：hy4 / hy4.1-flash / deepseek-v4.1-flash / glm-5.3-flash /
 * glm-5.3-flashx / mimo-v2.6-pro；旧表里的 deepseek-v4-flash / step-5 /
 * space-bunny / minimax-m4 已下架。`hy4std` 是 `hy4` 的别名，`hy4-flash` 归一到
 * `hy4.1-flash`，均不再单列。
 */
const VERIFIED = [
  'deepseek-v4.1-flash',
  'hy4',
  'hy4.1-flash',
  'glm-5.3-flash',
  'glm-5.3-flashx',
  'mimo-v2.6-pro',
]

// --- case 1: every verified model is in the catalogue -------------------
{
  const block = source.slice(source.indexOf('const FALLBACK_MODELS = ['), source.indexOf('/** @param {unknown} value */'))
  const declared = [...block.matchAll(/id: '([^']+)'/g)].map((match) => match[1])
  assert.ok(declared.length >= VERIFIED.length, `the catalogue must carry all of them (has ${declared.length})`)
  for (const id of VERIFIED) {
    assert.ok(declared.includes(id), `${id} must be offered: it answers 200 on the gateway`)
  }
  assert.ok(!/FALLBACK_MODELS = \[\s*\{\s*id: '[^']+',[^}]*\},?\s*\]/.test(source), 'a one-entry catalogue is the bug being fixed')
}

// --- case 2: each entry carries the metadata the provider schema needs --
{
  const block = source.slice(source.indexOf('const FALLBACK_MODELS = ['), source.indexOf('/** @param {unknown} value */'))
  const entries = block.split('{ id:').slice(1)
  for (const entry of entries) {
    assert.match(entry, /contextWindow: \d+/, 'a context window is required by llm-pi-ai')
    assert.match(entry, /maxTokens: \d+/, 'and a maxTokens')
    assert.match(entry, /name: '/, 'and a display name')
  }
}

// --- case 3: an unknown model is still usable --------------------------
{
  // The catalogue is a convenience, not a gate: a model added upstream must work without
  // a plugin release, so the probe and the panel accept an arbitrary id.
  assert.match(source, /asString\(input\.model\) \?\? FALLBACK_MODELS\[0\]\.id/, 'the model id is caller-supplied')
}

console.log('model-catalog OK · six verified models offered, metadata complete, ids not gated')
