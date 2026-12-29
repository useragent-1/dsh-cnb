/**
 * 内置 DSH Agent 模板的离线检查 —— 它是插件自带的唯一部署模板。
 *
 * 与 Zeabur 镜像模板的差别：不拉镜像、不跑 docker，而是在默认开发环境里装好
 * `@deepseek-ai/dsh`、起本机 CNB 网关、写 profile（11 模型 + 档位 + 图片输入），
 * 部署完成后给一个免 token 的登录链接。
 *
 * 这里只读磁盘与纯函数，不联网、不建环境。所以把能钉住的都钉住：
 *   · 目录注入与分类计数；
 *   · 模型/档位/窗口与 `MODEL_CATALOG` 一致；
 *   · profile patch 能过 DSH 自己的 `--dump-config`；
 *   · `.cnb.yml` 体积、锚点与内嵌 9 个文件都能还原；
 *   · `MARKET_DSH_TOKEN` 解析规则；
 *   · `checkPreview` 只在 DSH 场景把 401 当可访问。
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  readCatalog, searchTemplates, templateTags, findTemplate, isAgentTemplate, parseDeployMarkers,
} from '../lib/market.js'
import * as d from '../lib/dsh-template.js'
import { checkPreview } from '../lib/market-preview.js'
import { importFromDsh } from './resolve-dsh.mjs'

const yaml = await importFromDsh('yaml', 'dist/index.js')

// --- 1. 目录注入与分类计数 -----------------------------------------
{
  const catalog = readCatalog()
  const row = catalog.items.find((item) => item.c === d.DSH_TEMPLATE_CODE)
  assert.ok(row !== undefined, '目录里应有 DSH-AGENT 条目')
  assert.equal(row.dshTemplate, true, '带 dshTemplate 标记')
  assert.equal(catalog.total, 1573, '目录总数 = 1572 上游 + 1 内置')
  assert.equal(findTemplate('DSH-AGENT')?.dshTemplate, true, 'findTemplate 命中')
  assert.equal(findTemplate('dsh-agent')?.c, d.DSH_TEMPLATE_CODE, 'code 大小写不敏感')
  assert.equal(isAgentTemplate(row), true, 'DSH Agent 属于 Agent 分类')
  const tags = templateTags()
  assert.equal(tags.find((t) => t.tag === 'Agent')?.count, 48, 'Agent 分类 48 条')
  assert.equal(tags.find((t) => t.tag === 'CNB')?.count, 62, 'CNB 分类 62 条')
  const agent = searchTemplates({ tag: 'agent', page: 1, pageSize: 120 })
  assert.equal(agent.total, 48)
  assert.ok(agent.items.some((item) => item.code === d.DSH_TEMPLATE_CODE), 'Agent 筛选结果含 DSH')
  const listed = agent.items.find((item) => item.code === d.DSH_TEMPLATE_CODE)
  assert.equal(listed.dsh, true, '摘要带 dsh:true')
  assert.equal(listed.agent, true, '摘要带 agent:true')
  assert.equal(listed.kind, 'template', '摘要 kind=template')
  assert.equal(listed.services, 0, '摘要不显示服务数')
  assert.equal(agent.items[0].code, d.DSH_TEMPLATE_CODE, 'Agent 分类第一页第一张是 DSH Agent（置顶）')
  const all = searchTemplates({ page: 1, pageSize: 10 })
  assert.equal(all.items[0].code, d.DSH_TEMPLATE_CODE, '全部列表第一张也是 DSH Agent')
  assert.equal(all.catalogTotal, 1573)
  const byQuery = searchTemplates({ q: 'dsh', pageSize: 10 })
  assert.equal(byQuery.total, 1, '搜索 dsh 只命中内置模板')
  assert.equal(byQuery.items[0].code, d.DSH_TEMPLATE_CODE)
}

// --- 2. 模型元数据与 MODEL_CATALOG 一致 -----------------------------
{
  const models = d.dshModels()
  assert.equal(models.length, 11, '内置 11 个模型')
  assert.deepEqual(models.map((m) => m.id), d.DSH_MODELS, '模型顺序与 DSH_MODELS 一致')
  for (const model of models) {
    assert.ok(model.efforts.length > 0, `${model.id} 有推理档位`)
    assert.equal(model.vision, true, `${model.id} 支持图片输入`)
    assert.ok(model.contextWindow > 0 && model.maxTokens > 0, `${model.id} 有窗口元数据`)
  }
  assert.equal(models[0].id, d.DSH_DEFAULT_MODEL)
  assert.ok(models[0].efforts.includes(d.DSH_DEFAULT_EFFORT), '默认模型支持默认档位 max')
  assert.deepEqual(models.find((m) => m.id === 'deepseek-v4.1-flash').efforts, ['off', 'low', 'high', 'max'])
  assert.deepEqual(models.find((m) => m.id === 'glm-5.3-flashx').efforts, ['low', 'high', 'max'])
  assert.deepEqual(models.find((m) => m.id === 'hy4').efforts, ['high'])
  assert.deepEqual(models.find((m) => m.id === 'hy4.1-flash').efforts, ['high'])
  const meta = d.dshMeta()
  assert.equal(meta.webPort, 8801)
  assert.equal(meta.gatewayPort, 8794)
  assert.equal(meta.defaultModel, 'deepseek-v4.1-flash')
  assert.equal(meta.defaultEffort, 'max')
  assert.equal(meta.models.length, 11)
  // 指定子集时只列子集（预览/部署传 models 时不能仍渲染全部模型）。
  assert.deepEqual(d.dshModels(['hy4', 'mimo-v2.6-pro']).map((m) => m.id), ['hy4', 'mimo-v2.6-pro'])
}

// --- 3. profile patch：结构、档位、图片 -----------------------------
{
  const patchText = d.dshProfilePatch({})
  const patch = yaml.parse(patchText)
  assert.equal(patch[0].id, 'agent-default-model')
  assert.equal(patch[0].config.provider, 'cnb', 'provider 是本机网关路由')
  assert.equal(patch[0].config.model, 'deepseek-v4.1-flash')
  assert.equal(patch[0].config.reasoningEffort, 'max')
  assert.equal(patch[1].id, 'llm-pi-ai')
  const provider = patch[1].config.providers.cnb
  assert.ok(provider !== undefined, '使用本机网关 cnb 路由')
  assert.equal(provider.displayName, 'CNB 网关（模板预配置）')
  assert.equal(provider.api, 'openai-completions')
  assert.equal(provider.apiKeyEnv, 'DSH_GW_KEY')
  assert.equal(provider.baseURL, 'http://127.0.0.1:8794/v1')
  assert.equal(provider.compat.thinkingFormat, 'openai')
  assert.equal(provider.compat.supportsReasoningEffort, true)
  assert.equal(provider.compat.maxTokensField, 'max_tokens')
  assert.equal(provider.models.length, 11)
  for (const model of d.dshModels()) {
    const entry = provider.models.find((m) => m.id === model.id)
    assert.ok(entry !== undefined, `${model.id} 写进 provider`)
    assert.equal(entry.contextWindow, model.contextWindow)
    assert.equal(entry.maxTokens, model.maxTokens)
    assert.ok(entry.input.includes('text') && entry.input.includes('image'), `${model.id} 开图片输入`)
    assert.equal(provider.reasoning, 'max')
    assert.equal(entry.reasoningEfforts.max, model.defaultEffort, `${model.id} 默认最高档`)
    for (const effort of model.efforts) {
      assert.ok(effort in entry.reasoningEfforts, `${model.id} 有档位 ${effort}`)
      assert.equal(entry.reasoningEfforts[effort], effort === 'off' ? null : effort, `${model.id} 档位 ${effort} 的值`)
    }
  }
  assert.ok(!patchText.includes('dshgw_'), 'patch 不含网关 key')
  assert.ok(!patchText.includes('DSH_WEB_TOKEN'), 'patch 不含登录 token')
}

// --- 4. patch 能过 DSH 自己的 --dump-config -------------------------
{
  const home = mkdtempSync(join(tmpdir(), 'dsh-cnb-tpl-'))
  try {
    mkdirSync(join(home, 'profiles', 'web'), { recursive: true })
    writeFileSync(join(home, 'profiles', 'web', 'package.json'), d.dshProfilePackage())
    writeFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), d.dshProfilePatch({}))
    /**
     * DSH 0.3.0-rc.5 的 CLI 入口是 `lib/bin.js`（旧版本是 `bin/dsh.mjs`）。
     * 优先用测试显式给的 DSH_PACKAGE_ROOT，再退回本机安装的 dsh；都没有就跳过。
     */
    const candidates = []
    if (typeof process.env.DSH_PACKAGE_ROOT === 'string' && process.env.DSH_PACKAGE_ROOT !== '') {
      candidates.push(join(process.env.DSH_PACKAGE_ROOT, '@deepseek-ai/dsh/lib/bin.js'))
      candidates.push(join(process.env.DSH_PACKAGE_ROOT, 'node_modules/@deepseek-ai/dsh/lib/bin.js'))
    }
    candidates.push('/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js')
    candidates.push('/root/.dsh/runtime/node_modules/.bin/dsh')
    let dump = ''
    for (const bin of candidates) {
      try {
        dump = execFileSync(process.env.DSH_NODE_EXECUTABLE ?? 'node', [bin, '--profile', 'web', '--dump-config'], {
          env: { ...process.env, DSH_HOME: home }, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
        })
        if (dump !== '') break
      } catch {
        dump = ''
      }
    }
    assert.ok(dump !== '', '必须找到本地 DSH 并跑通 --dump-config（离线测试依赖本机 dsh 安装）')
    assert.match(dump, /'cnb'|"cnb"|cnb:/, 'dump-config 里有 cnb provider')
    for (const id of d.DSH_MODELS) assert.ok(dump.includes(id), 'dump-config 含 ' + id)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// --- 5. .cnb.yml：体积、锚点、内嵌文件 ------------------------------
{
  const key = 'dshgw_TESTKEY_0123456789abcdefghij'
  const text = d.buildDshCnbYml({ key, cpus: 4, keepalive: '18h' })
  assert.ok(Buffer.byteLength(text) < 100_000, `.cnb.yml 体积 ${Buffer.byteLength(text)} < 100KB（stage 日志上限 131KB）`)
  const doc = yaml.parse(text)
  assert.equal(doc.$?.vscode?.[0]?.runner?.cpus, 4)
  assert.equal(doc.main?.api_trigger?.[0]?.runner?.cpus, 4)
  assert.equal(doc.$?.vscode?.[0]?.docker?.image, 'cnbcool/default-dev-env:latest')
  assert.equal(doc.$?.vscode?.[0]?.services?.[0]?.name, 'vscode')
  assert.equal(doc.$?.vscode?.[0]?.services?.[0]?.options?.keepAliveTimeout, '18h')
  assert.equal(doc.$?.vscode?.[0]?.env?.DSH_GW_KEY, key)
  assert.equal(doc.$?.vscode?.[0]?.env?.DSH_MODELS.split(',').length, 11)
  const script = doc.main.api_trigger[0].stages[0].script
  assert.equal(script, doc.$?.vscode?.[0]?.stages?.[0]?.script, '锚点让两段 stage 完全一致')
  assert.ok(script.includes('MARKET_PORT=8801') && script.includes('MARKET_PORT_OK=8801'))
  assert.ok(script.includes('MARKET_URL=${DSH_PUBLIC_URL}') && script.includes('MARKET_DSH_TOKEN=${DSH_WEB_TOKEN}'))
  assert.ok(script.includes('MARKET_READY=1'))
  assert.ok(script.includes('CNB_VSCODE_PROXY_URI') && script.includes('{{port}}'))
  assert.ok(script.includes('hostname -I'), '按容器 IP 绑定 DSH')
  assert.ok(script.includes('DSH_WEB_TOKEN') && script.includes('randomBytes'), '每次部署随机生成登录 token')
  assert.ok(!script.includes(key), 'stage 脚本本身不含网关 key 明文（key 在 env）')
  const embedded = [...script.matchAll(/printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d \| gzip -d > "\$DIR\/([^"]+)"/g)]
  assert.equal(embedded.length, 9, 'stage 内嵌 9 个文件（不含 dsh-cnb 插件）')
  const files = new Map(embedded.map((m) => [m[2], gunzipSync(Buffer.from(m[1], 'base64')).toString('utf8')]))
  for (const name of ['gateway-proxy.js', 'model-guard.js', 'image-guard.js', 'model-catalog.js']) {
    assert.ok(files.has(name), `内嵌 ${name}`)
  }
  assert.equal(files.get('gateway-proxy.js'), readFileSync(new URL('../lib/gateway-proxy.js', import.meta.url), 'utf8'), '内嵌 gateway-proxy.js 与当前插件一致')
  assert.equal(files.get('cordis.patch.yml'), d.dshProfilePatch({}), '内嵌 profile patch 与生成器一致')
  assert.equal(files.get('setup.sh'), d.dshSetupScript(), '内嵌 setup.sh 与生成器一致')
  const patch = yaml.parse(files.get('cordis.patch.yml'))
  assert.equal(patch[1].config.providers.cnb.models.length, 11)
  assert.ok(!files.has('plugin.patch'), '不再内嵌/安装 dsh-cnb 插件补丁')
}

// --- 6. 网关与安装脚本 ----------------------------------------------
{
  const gw = d.dshGatewayScript()
  assert.ok(gw.includes('GatewayProxy'), '网关入口复用生产 GatewayProxy')
  assert.ok(gw.includes('canonicalModelId'))
  assert.ok(!gw.includes('dshgw_'), '网关脚本不含 key 明文')
  const setup = d.dshSetupScript()
  assert.ok(setup.includes('--profile web') && setup.includes('--port 8801') && setup.includes('--host "$DSH_BIND_HOST"'))
  assert.ok(setup.includes('--public-url') && setup.includes('--trusted-host'))
  assert.ok(setup.includes('npm install') && setup.includes('@deepseek-ai/dsh@0.3.0-rc.5'), '安装锁定新 DSH 版本')
  assert.ok(setup.includes('DSH_GW_KEY') && setup.includes('CNB_TOKEN'))
  assert.ok(setup.includes('pnpm@12.31.0') && setup.includes('pnpm --version'), '安装 pnpm 供 DSH 插件管理器使用')
  assert.ok(setup.includes('export PATH="$DIR/node_modules/.bin:$PATH"'), 'pnpm 与 dsh 位于 PATH 最前')
  assert.ok(!setup.includes('dsh-cnb@0.28.0') && !setup.includes('plugin.patch'), '不自动安装 dsh-cnb 插件')
  assert.ok(setup.includes('rm -rf "$DSH_HOME/profiles/web"') && setup.includes('rm -f "$DSH_HOME/.credentials.yaml"'), '清理旧 DSH 记录')
  assert.ok(setup.includes('resetting old DSH records'), '清理步骤有日志标识')
  assert.ok(setup.includes('WANT_DSH_VERSION') && setup.includes('DSH version mismatch'), '旧版 DSH 会被替换而不是复用')
  const pin = d.dshTokenPatchScript()
  assert.ok(pin.includes('DSH_WEB_TOKEN') && pin.includes('processLaunchToken'), 'pin-token 补丁锚点正确')
  assert.ok(pin.includes("'dsh', 'node_modules'"), 'pin-token 兼容嵌套包布局')
  const pkg = JSON.parse(d.dshProfilePackage())
  assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'], 'profile 只保留 DSH 自带 bundle，不预装 dsh-cnb')
  assert.equal(pkg.dependencies, undefined, 'profile 不声明 dsh-cnb 依赖')
  const readmeText = d.dshReadme({ repo: 'acme/tpl' })
  assert.ok(readmeText.includes('全新') && readmeText.includes('pnpm') && readmeText.includes('11 个模型'), 'README 说明新环境、pnpm 与 11 模型')
}

// --- 7. README 与标记解析 --------------------------------------------
{
  const readme = d.dshReadme({ repo: 'org/tpl-dsh-agent-20261216' })
  assert.ok(readme.includes('DSH Agent') && readme.includes('11 个模型') && readme.includes('8794') && readme.includes('8801'))
  assert.ok(readme.includes('deepseek-v4.1-flash') && readme.includes('off / low / high / max'))
  assert.ok(readme.includes('pnpm') && readme.includes('全新'), 'README 提到 pnpm 与全新环境')
  assert.ok(!readme.includes('plugin.patch') && !readme.includes('预装并修补'), 'README 不再声称预装 dsh-cnb 插件')
  assert.ok(!readme.includes('dshgw_'), 'README 不含 key')
  const markers = parseDeployMarkers([
    'MARKET_PORT=8801', 'MARKET_PORT_OK=8801', 'MARKET_URL=https://abc-8801.cnb.run',
    'MARKET_DSH_TOKEN=tok_ABC-def123', 'MARKET_READY=1',
  ])
  assert.equal(markers.dshToken, 'tok_ABC-def123')
  assert.equal(markers.ready, true)
  assert.equal(markers.urls[0], 'https://abc-8801.cnb.run')
  assert.equal(markers.portOk[0], '8801')
  assert.equal(parseDeployMarkers(['MARKET_DSH_TOKEN=', 'MARKET_READY=1']).dshToken, null, '空 token 不覆盖')
  assert.equal(parseDeployMarkers(['echo MARKET_DSH_TOKEN=no']).dshToken, null, '回显行不算标记')
}

// --- 8. checkPreview：只有 allowAuthStatus 才把 401 当可访问 ---------
{
  const mk = (status) => async () => ({ ok: status >= 200 && status < 300, status, headers: new Map(), body: { cancel: async () => {} } })
  const url = 'https://abc-8801.cnb.run'
  const plain401 = await checkPreview(url, mk(401), async () => {}, false)
  assert.equal(plain401.ok, false, '普通模板 401 仍判失败')
  const dsh401 = await checkPreview(url, mk(401), async () => {}, false, { allowAuthStatus: true })
  assert.equal(dsh401.ok, true, 'DSH 允许 401 为可访问')
  assert.equal(dsh401.authRequired, true, '并标记 authRequired')
  const dsh200 = await checkPreview(url, mk(200), async () => {}, false, { allowAuthStatus: true })
  assert.equal(dsh200.ok, true)
  const dsh500 = await checkPreview(url, mk(500), async () => {}, false, { allowAuthStatus: true })
  assert.equal(dsh500.ok, false, 'DSH 500 仍失败')
}

console.log('dsh-template OK · 内置模板的目录/模型/档位/图片/.cnb.yml/pnpm/清理/标记/401 全钉住')
