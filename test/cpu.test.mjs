import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'
import { parseCpus, runnerCpus } from '../lib/cpu.js'
import { parseMiniYaml, readWorkspaceConfig } from '../lib/mini-yaml.js'
import { workspaceYaml } from '../lib/assistant.js'
import { scaffoldCnbYml } from '../lib/provision.js'
import { buildDshCnbYml } from '../lib/dsh-template.js'
import { readCatalog, planDeployment, buildDeployCnbYml, marketCpusChoices, normalizeMarketCpus } from '../lib/market.js'
import { planVpn } from '../lib/vpn-cloud.js'

let client
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
runInNewContext(source.replace('return { inject, apply, Panel', 'return { cpuValue, CPU_CHOICES_FALLBACK, inject, apply, Panel'), {
  window: { __ModuleLoader__: { load: ({ factory }) => { client = factory(() => ({})) } } },
})
assert.deepEqual(Array.from(client.CPU_CHOICES_FALLBACK, c => c.cpus), marketCpusChoices().map(c => c.cpus))
assert.equal(marketCpusChoices()[0].memoryGb, 1)
for (const cpus of [0.5, '0.5', '0.5C', ' 0.5 c ', '0.5 核', '0.5C1G', '0.5C / 1GB', '500m']) {
  assert.equal(client.cpuValue(cpus), 0.5)
  assert.equal(normalizeMarketCpus(cpus), 0.5)
  assert.equal(readWorkspaceConfig(parseMiniYaml('workspace:\n  launch:\n    cpus: ' + cpus + '\n')).cpus, 0.5)
}
for (const value of ['0.5C\nfoo', '1fake', '0.5C; echo', -1, 0, null, undefined]) {
  assert.equal(client.cpuValue(value), null)
  assert.equal(parseCpus(value), null)
  assert.equal(runnerCpus(value, 2), 2)
  assert.equal(normalizeMarketCpus(value), 4)
}
assert.equal(normalizeMarketCpus(65), 64)
assert.equal(normalizeMarketCpus('4C'), 4)
assert.throws(() => workspaceYaml({ cpus: 1.5, hours: 8 }))
const template = readCatalog().items.find(t => t.kind !== 'cnb-repo' && !t.dshTemplate)
const data = { key: 'dummy', cpus: '0.5C', hours: 8 }
for (const text of [workspaceYaml(data), scaffoldCnbYml(data), buildDshCnbYml(data),
  buildDeployCnbYml({ template, plan: planDeployment(template), ...data })]) {
  const doc = parse(text)
  assert.equal(doc.$.vscode[0].runner.cpus, 0.5)
  if (doc.main?.api_trigger) assert.equal(doc.main.api_trigger[0].runner.cpus, 0.5)
  const vpn = planVpn(text, true, 'SG').output
  assert.equal(parse(vpn).$.vscode[0].runner.cpus, 0.5)
  assert.equal(planVpn(vpn, false).output, text)
}
console.log('CPU OK · half-core labels, YAML generation, VPN preservation')
