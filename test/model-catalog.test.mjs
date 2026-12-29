import assert from 'node:assert/strict'
import { gatewayImportModels, gatewayProviderProfile } from '../lib/index.js'
import { buildImportedModels, importModelCatalog } from '../lib/model-import.js'
import { DEFAULT_CANDIDATES, cloudProviderProfile } from '../lib/provision.js'
import { dshModels } from '../lib/dsh-template.js'

const catalog = importModelCatalog()
const highest = {
  hy4: 'high', 'hy4.1-flash': 'high', 'step-5': 'max', 'deepseek-v4.1-flash': 'max',
  'kimi-k3.2-flash': 'max', 'minimax-m4': 'max', 'glm-5.4': 'max',
  'glm-5.3-flash': 'max', 'glm-5.3-flashx': 'max', 'mimo-v2.6-pro': 'high', 'qwen4-max': 'xhigh',
}
const selected = catalog.map(item => item.id)
const imported = buildImportedModels({ selected })
assert.equal(imported.length, 11)
assert.deepEqual(imported, gatewayImportModels({ selected }))
assert.deepEqual(new Set(DEFAULT_CANDIDATES), new Set(selected))
assert.deepEqual(dshModels().map(model => model.id), DEFAULT_CANDIDATES)
for (const profile of dshModels()) {
  const fromImport = imported.find(item => item.id === profile.id)
  assert.ok(profile.contextWindow >= 1_000_000)
  assert.equal(profile.defaultEffort, highest[profile.id])
  assert.deepEqual(fromImport.input, ['text', 'image'])
  assert.equal(fromImport.contextWindow, profile.contextWindow)
  assert.equal(fromImport.maxTokens, profile.maxTokens)
  assert.deepEqual(fromImport.efforts, profile.efforts)
  assert.ok(profile.efforts.includes('high'))
  const models = [{ id: profile.id }]
  for (const provider of [
    gatewayProviderProfile({ repo: 'team/app', models }),
    cloudProviderProfile({ repo: 'team/app', baseURL: 'https://example.org/v1', models }),
  ]) {
    assert.equal(provider.models[0].contextWindow, profile.contextWindow)
    assert.equal(provider.models[0].maxTokens, profile.maxTokens)
    assert.equal(provider.reasoning, 'max')
    assert.equal(provider.models[0].reasoningEfforts.max, highest[profile.id])
    assert.equal(provider.models[0].compat.supportsReasoningEffort, true)
    assert.deepEqual(provider.models[0].input, ['text', 'image'])
  }
}
assert.deepEqual(buildImportedModels({
  selected: ['hy4.1-flash-paid', 'hy4.1-flash-free', 'hy4.1-flash'],
}).map(item => item.id), ['hy4.1-flash'])
console.log('model-catalog OK')
