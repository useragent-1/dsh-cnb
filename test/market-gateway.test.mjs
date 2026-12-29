import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readCatalog, planDeployment, buildDeployCnbYml, findTemplate, searchTemplates } from '../lib/market.js'
import { filterCatalogItems } from '../lib/pruned.js'
import { gatewayStage } from '../lib/market-gateway.js'
import { DSH_MODELS, DSH_DEFAULT_MODEL } from '../lib/dsh-template.js'
import { importFromDsh } from './resolve-dsh.mjs'

const yaml = await importFromDsh('yaml', 'dist/index.js')
const plan = code => planDeployment(findTemplate(code))
const covered = []
for (const template of readCatalog().items) {
  const deployment = planDeployment(template)
  if (!deployment?.gateway) continue
  covered.push(template.c)
  const { gateway, services } = deployment
  assert.equal(deployment.network, 'market')
  assert.deepEqual(gateway.models, DSH_MODELS)
  assert.equal(gateway.model, DSH_DEFAULT_MODEL)
  const targets = services.filter(service => service.command.includes('$_market_key'))
  assert.ok(targets.length > 0, template.c)
  for (const service of targets) {
    assert.equal(service.env.OPENAI_BASE_URL, gateway.url)
    assert.match(service.stageCommand, /-e OPENAI_API_KEY="\$_market_key"/)
    assert.doesNotMatch(service.command, /CNB_TOKEN/)
  }
  assert.ok(!deployment.variables.some(v => /^(OPENAI_API_KEY|LLM_API_KEY|ZEABUR_AI_?HUB_API_KEY)$/.test(v.k)))
  const doc = yaml.parse(buildDeployCnbYml({ plan: deployment, template }))
  const script = doc.$.vscode[0].stages[0].script
  assert.equal(script, doc.main.api_trigger[0].stages[0].script)
  assert.match(script, /--name market-cnb-ai --network market/)
  assert.doesNotMatch(script, /-p [^ ]*8794:8794|-e CNB_TOKEN/)
  assert.ok(script.indexOf('health check failed') < script.indexOf('market_run ' + deployment.primary.name))
}
assert.equal(covered.length, 35)
assert.equal(searchTemplates({ tag: 'CNB 模型' }).total, covered.length + 1)
assert.equal(searchTemplates({ tag: '需外部服务' }).total, 24)
assert.deepEqual(plan('TP40XP').services.filter(s => s.command.includes('$_market_key')).map(s => s.name), ['api', 'worker'])
assert.equal(plan('6Y1ZUG').services.find(s => s.name === 'api').env.OPENAI_MODEL, DSH_DEFAULT_MODEL)
assert.equal(plan('0X2ZY8').primary.name, 'librechat')
assert.equal(plan('4ZDZET').primary.name, 'LobeHub')
assert.ok(plan('ENT880').variables.some(v => v.k === 'GROQ_API_KEY'))
assert.ok(plan('1LSRA6').variables.some(v => v.k === 'ZEP_API_KEY'))
assert.equal(plan('FX6Y6O').gateway, null)
for (const code of ['KMFMPR', 'S09JF8', 'WUWK3K', '4BL5CO']) {
  const p = plan(code)
  assert.equal(p.gateway, null)
  assert.ok(p.externalService)
  assert.ok(searchTemplates({ q: findTemplate(code).n }).items.some(t => t.code === code && t.externalService))
}
const clean = planDeployment(findTemplate('WDW3RS'), {
  env: { OPENAI_API_KEY: 'old-key', LLM_API_KEY: 'old-key', HINDSIGHT_API_LLM_API_KEY: 'old-key', CNB_TOKEN: 'old-key' },
})
assert.doesNotMatch(JSON.stringify(clean), /old-key/)
const stage = gatewayStage('market')
assert.doesNotMatch(stage, /OPENCLAW_CONFIG_PATH|market-cnb-config/)
for (const code of ['VTZ4FX', 'MA0RZR', 'H8L4G1', 'NCF4FK']) assert.equal(findTemplate(code), undefined)
const refreshed = filterCatalogItems([
  { n: 'OpenClaw Pro' }, { n: 'open-claw' }, { n: 'Clawdbot' }, { n: 'Moltbot' },
  { n: 'ZeroClaw' }, { n: 'PicoClaw' }, { n: 'ghpool', z: '支持 OpenClaw' },
])
assert.deepEqual(refreshed.map(row => row.n), ['ZeroClaw', 'PicoClaw', 'ghpool'])
const failure = spawnSync('sh', ['-eu'], { input: stage, env: { PATH: process.env.PATH }, encoding: 'utf8' })
assert.equal(failure.status, 1)
assert.match(failure.stdout, /missing CNB_TOKEN/)
for (const code of ['0KU523', '81C1LL', 'E2KAUU', 'IR7XH9', 'AE6RVU']) assert.equal(findTemplate(code), undefined)
console.log('market gateway OK', covered.length, 'templates')
