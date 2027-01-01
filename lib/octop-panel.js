import { chatUser, promoteChatUser } from './octop-account.js'
import { octopIcon, skillIcon } from './octop-icons.js'
import { CnbError } from './cnb-client.js'
import { DSH_MODELS } from './dsh-template.js'
import { createDesktop } from './octop-desktop.js'

const embedding = 'BAAI/bge-small-zh-v1.5'
const id = value => {
  if (typeof value !== 'string' || !/^[\w-][\w.-]{0,159}$/.test(value)) throw new CnbError('无效的 Octop 项目编号')
  return value
}
const field = (value, limit = 80) => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new CnbError('请填写完整内容，最多 ' + limit + ' 字')
  return value.trim()
}
const localize = value => typeof value === 'string' ? value : value?.zh || value?.en || ''
const select = (row, names) => Object.fromEntries(names.split(' ').map(k => [k, row[k]]))

function connectorFields(row) {
  if (row.auth_kind === 'custom_fields') return (row.credential_fields || []).map(f =>
    ({ key: f.key, label: localize(f.label) || f.key, required: f.required, secret: !!f.secret || f.field_type === 'password', tags: f.field_type === 'tags' }))
  const keys = {
    'feishu-cli': ['app_id', 'app_secret'], 'wecom-cli': ['bot_id', 'bot_secret'],
    'tencent-ima': ['client_id', 'api_key'], 'tencent-lexiang': ['client_id', 'api_key'],
  }[row.kind] || {
    oauth2: ['access_token'], personal_token: ['token'], api_key: ['api_key'], imap_app_password: ['email', 'password'],
  }[row.auth_kind] || []
  return keys.map(key => ({ key, label: key, required: true, secret: !['app_id','bot_id','client_id','email'].includes(key) }))
}

export function createOctopPanel() {
  const desktop = createDesktop()
  const preparations = new WeakMap()
  return async (space, input, api) => {
    const { command, item } = input
    const { request, operator } = api
    const get = async route => (await request(route)).json()
    const post = async (route, body, timeout) => (await request(route, 'POST', body, timeout)).json()
    const model = space.channel === 'cloud' && DSH_MODELS.includes(space.cloudModel)
      ? 'cnb-cloud/' + space.cloudModel : 'cnb-npc/cnb-npc'
    if (command.startsWith('desktop')) return desktop(space, input, api)
    // The Octop cron API requires the signed-in agent owner, even with as_user.
    // Use the managed operator's own agent, never another user's agent.
    if (command.startsWith('cron')) {
      const target = input.role
        ? (await get('agents?scope=all')).find(row => row.is_owner && row.owner_username === 'admin' && row.agent_id === input.role)
        : operator
      if (!target) throw new CnbError('请先在「专家与角色」创建管理账号的角色')
      const route = 'agents/' + id(target.agent_id) + '/cron'
      if (command === 'cron') {
        const [rows, settings] = await Promise.all([get(route), get('cron/settings')])
        return { agent: target.name, model: model.startsWith('cnb-cloud/') ? '本地网关 · ' + space.cloudModel : 'NPC · ' + space.model, zone: settings.timezone,
          items: rows.map(r => select(r, 'id name trigger prompt enabled model last_status last_run_at task_type')) }
      }
      if (command === 'cronCreate') {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new CnbError('请填写每天执行的时间')
        const [h, m] = input.time.split(':').map(Number)
        const result = await post(route, { name: field(input.name), prompt: field(input.prompt, 4000),
          trigger: 'cron:' + m + ' ' + h + ' * * *', enabled: input.enabled === true, model, fresh_thread: true })
        return { id: result.id }
      }
      const path = route + '/' + id(item)
      if (command === 'cronRuns') return { items: (await get(path + '/runs?page=1&page_size=10')).items
        .map(r => select(r, 'status started_at finished_at summary error')) }
      if (command === 'cronToggle' && typeof input.enabled === 'boolean') await request(path, 'PATCH', { enabled: input.enabled })
      else if (command === 'cronRun') await request(path + '/run-now', 'POST')
      else if (command === 'cronDelete' && input.confirm === true) await request(path, 'DELETE')
      else throw new CnbError('无效的定时操作')
      return { ok: true }
    }
    if (command === 'connectors') {
      const [list, catalog] = await Promise.all([get('connector-instances'), get('connectors/catalog')])
      return { items: list.map(r => select(r, 'instance_id display_name kind usable can_manage auth_status shared')),
        catalog: catalog.filter(r => r.phase === 'available').map(r => ({
          kind: r.kind, icon: octopIcon('connectors', r.kind), name: localize(r.name), fields: connectorFields(r), description: localize(r.description),
        })) }
    }
    if (command === 'connectorAdd') {
      const entry = (await get('connectors/catalog')).find(r => r.kind === input.kind && r.phase === 'available')
      const fields = entry && connectorFields(entry)
      if (!fields || (!fields.length && entry.auth_kind !== 'custom_fields')) throw new CnbError('当前服务不支持手动配置')
      const credentials = Object.create(null)
      for (const f of fields) {
        const v = input.values?.[f.key]
        if (!v && !f.required) continue
        const text = field(v, 8192)
        credentials[f.key] = f.tags ? text.split(/[,，]/).map(s => s.trim()) : text
      }
      if (entry.auth_kind === 'imap_app_password') credentials.mail_provider = 'qq'
      await post('connector-instances', { kind: entry.kind, display_name: field(input.name), credentials,
        visibility: input.share === true ? 'all' : 'owner', default_open: false })
      return { saved: true }
    }
    if (command === 'connectorTest') {
      const result = await post('connector-instances/' + id(item) + '/test')
      return { passed: (result.ok ?? result.success) === true }
    }
    if (command === 'connectorDelete' && input.confirm === true) {
      await request('connector-instances/' + id(item), 'DELETE')
      return { removed: true }
    }
    if (command === 'knowledge' || command === 'knowledgeSetup') {
      const kb = 'knowledge-bases/'
      const cap = await get(kb + 'capability')
      let job = preparations.get(space)
      if (job?.sn !== space.sn) job = null
      if (command === 'knowledgeSetup' && !job?.busy && !cap.usable) {
        if (cap.selected_model && cap.selected_model !== embedding) throw new CnbError('已有其他向量模型配置，请在 Octop 中检查')
        job = { sn: space.sn, busy: true, line: '准备中文向量模型' }
        preparations.set(space, job)
        void (async () => {
          const options = await get(kb + 'embedding-options')
          if (!options.onnx.find(r => r.id === embedding)?.downloaded) {
            await post(kb + 'onnx-download', { model: embedding })
            for (let i = 0; i < 150; i++) {
              await new Promise(resolve => setTimeout(resolve, 4000))
              const status = await get(kb + 'onnx-download-status')
              if (status.status === 'done') break
              if (status.status !== 'downloading' || i === 149) throw new Error()
              job.line = '下载向量模型 ' + Math.round(status.progress * 100) + '%'
            }
          }
          job.line = '安装并启用向量检索'
          await post(kb + 'onnx-activate', { model: embedding }, 240000)
          await request(kb + 'feature', 'PUT', { enabled: true, model: embedding, backend: 'onnx' }, 240000)
          job.line = '向量模型已启用'
        })().catch(() => { job.line = '初始化失败，请检查云环境的网络、磁盘及依赖' }).finally(() => { job.busy = false })
      }
      return { ready: cap.usable, busy: !!job?.busy, line: job?.line, model: cap.selected_model,
        items: cap.usable ? (await get('knowledge-bases')).map(r => select(r, 'id name doc_count')) : [] }
    }
    if (command === 'kbCreate') {
      const created = await post('knowledge-bases', { name: field(input.name), visibility: 'owner', default_open: false })
      return { id: created.id }
    }
    if (command === 'kbDelete' && input.confirm === true) {
      const row = (await get('knowledge-bases')).find(r => r.id === item && r.owner_username === 'admin')
      if (!row) throw new CnbError('只能删除当前管理账号创建的知识库')
      await request('knowledge-bases/' + id(item), 'DELETE')
      return { removed: true }
    }
    if (command === 'kbDocs') return { items: (await get('knowledge-bases/' + id(item) + '/documents'))
      .map(r => select(r, 'id filename status chunk_count')) }
    if (command === 'kbText') {
      await post('knowledge-bases/' + id(item) + '/documents/text', { name: field(input.name), format: 'txt', content: field(input.text, 32000) })
      return { saved: true }
    }
    if (command === 'kbSearch') {
      const { hits } = await post('knowledge-bases/' + id(item) + '/hit-test', { query: field(input.query, 2000), include_filtered: false })
      return { hits: hits.slice(0, 8).map(hit => select(hit, 'filename text content score excerpt')) }
    }
    if (command === 'usage') {
      const result = await get('admin/usage/overview')
      return { totals: select(result.totals, 'input_tokens output_tokens total_tokens model_calls'),
        items: result.top_models.map(m => select(m, 'name total_tokens')) }
    }
    if (command === 'account') {
      const account = select(await get('auth/me'), 'username display_name role')
      const user = api.agent && await chatUser(request, api.agent).catch(() => null)
      return { ...account, chatRole: user?.role ?? null }
    }
    if (command === 'accountPromote') return promoteChatUser(space, input, api)
    if (command === 'password') {
      await request('auth/change-password', 'POST', { old_password: input.oldPassword, new_password: input.newPassword })
      return { saved: true }
    }
    if (command === 'subCatalog') return { items: (await get('subagent-catalog')).map(r =>
      ({ slug: r.slug, name: localize(r.name), description: localize(r.description) })) }
    if (command === 'providerCreate') {
      const name = id(input.name)
      if (name.toLowerCase().startsWith('cnb-')) throw new CnbError('请选用不以 cnb- 开头的名称')
      let url
      try { url = new URL(input.url) } catch {}
      if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new CnbError('请填写不含凭据的 HTTPS 接口地址')
      const nameOfModel = field(input.model, 160)
      await request('admin/providers', 'POST', { name, kind: 'openai', base_url: url.href,
        api_key: field(input.apiKey, 8192), models: [{ id: nameOfModel, name: nameOfModel, enabled: true, input: ['text'] }] })
      return { saved: true }
    }
    if (command === 'providerCloudTest') {
      if (!DSH_MODELS.includes(input.model)) throw new CnbError('请选择本地网关模型')
      const row = (await get('admin/providers')).find(p => p.name === 'cnb-cloud')
      if (!Number.isInteger(row?.id) || !row.enabled) throw new CnbError('Octop 的 cnb-cloud 未启用，请检查模型管理或重新保存工作区设置')
      if (!row.models?.some(m => m.id === input.model && m.enabled)) throw new CnbError('工作区未启用此模型，请检查模型管理或切换模型')
      const result = await post('admin/providers/' + row.id + '/test', { model_id: input.model }, 25000)
      if (result.ok !== true || result.fallback_used) throw new CnbError('本地网关未通过检测，请检查组织额度、模型权限和云环境日志')
      return { passed: true, latency: Number.isFinite(result.latency_ms) ? Math.round(result.latency_ms) : null }
    }
    if (command === 'providerTest') {
      const row = (await get('admin/providers')).find(p => p.id === item && p.models.some(m => m.id === input.model))
      if (!row || !Number.isInteger(item)) throw new CnbError('模型不存在')
      const result = await post('admin/providers/' + item + '/test', { model_id: input.model }, 90000)
      return { passed: (result.ok ?? result.success) === true }
    }
    if (command === 'providers') return { items: (await get('admin/providers')).map(r =>
      ({ id: r.id, name: r.display_name || r.name, enabled: r.enabled, models: r.models.map(m => select(m, 'id name enabled')) })) }
    if (command === 'pluginMarket') {
      const rows = await get('plugins/market')
      return { items: rows.map(r => ({ ...select(r, 'id version installed update_available'),
        icon: skillIcon(r.id, localize(r.name)), name: localize(r.name) || r.id, description: localize(r.description) })) }
    }
    if (command === 'pluginInstall' && input.confirm === true) {
      const row = (await get('plugins/market')).find(r => r.id === item && r.version === input.version)
      if (!row) throw new CnbError('插件目录已更新，请刷新后再试')
      await request('plugins/market/' + id(item) + '/install?version=' + encodeURIComponent(row.version), 'POST', undefined, 120000)
      return { installed: true }
    }
    if (command === 'plugins') return { items: (await get('plugins')).map(r => select(r, 'id name enabled loaded version')) }
    if (command === 'pluginToggle' && typeof input.enabled === 'boolean') {
      await request('plugins/' + id(item), 'PATCH', { enabled: input.enabled })
      return { saved: true }
    }
    if (command === 'experts') return {
      agents: (await get('agents?scope=all')).filter(r => r.is_owner && r.owner_username === 'admin')
        .map(r => select(r, 'agent_id name state default_model')),
      items: (await get('experts')).map(r =>
      ({ id: r.id, icon: skillIcon(r.id, localize(r.label)), name: localize(r.label), description: localize(r.description) })) }
    if (command === 'expertCreate') {
      await post('agents/from-expert/' + id(item), { name: field(input.name), default_model: model })
      return { saved: true }
    }
    throw new CnbError('不支持的管理操作')
  }
}
