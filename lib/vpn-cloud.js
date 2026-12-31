import { createHash } from 'node:crypto'
import { isAlias, isMap, isSeq, parseDocument, visit } from 'yaml'
import { wrapInlineStage } from './provision.js'
import { countryCode } from './openrung.js'
import { proxyEnv, vpnStage } from './vpn-scripts.js'

const hash = text => createHash('sha256').update(text).digest('hex')
const prefix = '# dsh-cnb:openrung'
const abort = reason => { throw new Error(reason) }

function yaml(text) {
  const doc = parseDocument(text, { prettyErrors: false })
  if (doc.errors.length) {
    const line = text.slice(0, doc.errors[0].pos[0]).split('\n').length
    abort('.cnb.yml 第 ' + line + ' 行解析失败，已保留原文件，请使用临时连接')
  }
  if (!isMap(doc.contents) || doc.contents.flow) abort('无法安全解析 .cnb.yml，已保留原文件')
  return doc
}

function marked(text, indent, country, origin, nl) {
  const pad = ' '.repeat(indent)
  const body = text.split('\n').map(line => pad + line + nl).join('')
  return pad + prefix + ' begin ' + (country || 'AUTO') + ' ' + origin + ' ' + hash(body) + nl +
    body + pad + prefix + ' end' + nl
}

function readBlocks(source) {
  const pattern = /^( *)# dsh-cnb:openrung begin (AUTO|[A-Z]{2}) (new|existing|unterminated) ([a-f0-9]{64})\r?\n([\s\S]*?)^\1# dsh-cnb:openrung end\r?\n/gm
  const blocks = []
  for (const match of source.matchAll(pattern)) {
    if (hash(match[5]) !== match[4]) abort('OpenRung 配置已被手工修改，请先核对仓库')
    const sep = match[3] === 'unterminated' ? (source[match.index - 2] === '\r' ? 2 : 1) : 0
    if (sep && source[match.index - 1] !== '\n') abort('无法确认原文件结尾')
    blocks.push({ at: match.index - sep, end: match.index + match[0].length, insert: '', country: match[2], created: match[3] === 'new' })
  }
  if (source.split(prefix).length - 1 !== blocks.length * 2) abort('OpenRung 配置标记不完整，已停止写入')
  return blocks
}

export function inspectVpn(source) {
  const blocks = readBlocks(source ?? '')
  return { enabled: !!blocks.length, country: blocks[0]?.country ?? '', revision: hash(source ?? '<absent>') }
}

// YAML treats ": " in an unquoted script as a mapping, even if the shell
// argument is double-quoted. Only repair a complete single-line echo.
// Keep the original command bytes private and disclose this edit before commit.
function echoRepair(text) {
  const doc = parseDocument(text, { prettyErrors: false })
  if (doc.errors.length !== 1 || doc.errors[0].code !== 'BLOCK_AS_IMPLICIT_KEY') return
  const position = doc.errors[0].pos[0]
  const start = text.lastIndexOf('\n', position - 1) + 1
  const line = text.slice(start).split(/\r?\n/, 1)[0]
  const match = /^( +)script: (echo "[^"\\\r\n]*: [^"\\\r\n]*")$/.exec(line)
  if (!match) return
  const at = start + line.length - match[2].length
  const insert = '|-' + (text.includes('\r\n') ? '\r\n' : '\n') + match[1] + '  '
  const repaired = text.slice(0, at) + insert + text.slice(at)
  const verified = yaml(repaired)
  let valid = false
  visit(verified, { Pair(_, pair) {
    if (pair.key?.value === 'script' && pair.value?.range?.[0] === at && pair.value.value === match[2]) valid = true
  } })
  if (valid) return { at, insert, repaired, line: text.slice(0, start).split('\n').length }
}

// Insert only at AST-identified block boundaries. Never reserialize user YAML:
// comments, anchors, credentials and non-development events retain their bytes.
export function planVpn(source, enabled, region = '') {
  const country = countryCode(region)
  if (typeof enabled !== 'boolean') abort('需要指定启用或移除')
  const base = source ?? ''
  const old = readBlocks(base)
  const repair = enabled && !old.length && base ? echoRepair(base) : null
  if (repair) {
    const { at, insert, repaired, line } = repair
    const plan = planVpn(repaired, enabled, region)
    // Translate the subsequent insertion offsets back to the original input.
    for (const edit of plan.edits) {
      if (edit.at <= at) continue
      if (edit.at < at + insert.length) abort('无法保留原脚本')
      edit.at -= insert.length
      edit.end -= insert.length
    }
    plan.edits.push({ at, end: at, insert })
    plan.edits.sort((a, b) => a.at - b.at)
    return { ...plan, repairLine: line }
  }
  if (enabled && old.length) abort('仓库已配置，请先移除再更换地区')
  if (!enabled && !old.length) abort('仓库未配置 OpenRung')
  const edits = [...old]
  if (enabled) {
    const nl = base.includes('\r\n') ? '\r\n' : '\n'
    const stage = '- name: DSH OpenRung\n  script: |\n' + indent(vpnStage(country), 4)
    const env = Object.entries(proxyEnv).map(([key, value]) => key + ': ' + JSON.stringify(value)).join('\n')
    const add = (at, pad, lines) => {
      const sep = at > 0 && base[at - 1] !== '\n' ? nl : ''
      edits.push({ at, end: at, insert: sep + marked(lines, pad, country, source === null ? 'new' : sep ? 'unterminated' : 'existing', nl) })
    }
    if (!base.trim()) {
      add(base.length, 0, '$:\n  vscode:\n    - services:\n        - vscode\n      env:\n' + indent(env, 8) + '\n      stages:\n' + indent(stage, 8))
    } else {
      const doc = yaml(base)
      const handled = new Set()
      const atStart = (node, text) => {
        const pos = node.range[0]
        const start = base.lastIndexOf('\n', pos - 1) + 1
        if (node.flow || !/^ *$/.test(base.slice(start, pos))) abort('暂不支持紧凑写法或内联配置，请使用临时连接')
        add(start, pos - start, text)
      }
      const jobs = []
      for (const { value: events } of doc.contents.items) {
        if (!isMap(events) || !events.has('vscode')) continue
        const list = events.get('vscode')
        if (!isSeq(list) || list.flow || !list.items.length) abort('vscode 不是常规任务列表，请使用临时连接')
        jobs.push(...list.items)
      }
      if (!jobs.length) {
        const defaults = doc.get('$')
        if (doc.has('$') && (!isMap(defaults) || defaults.flow)) abort('无法安全新增开发环境，请使用临时连接')
        const block = 'vscode:\n  - services:\n      - vscode\n    env:\n' + indent(env, 6) + '\n    stages:\n' + indent(stage, 6)
        if (!defaults) add(doc.contents.range[1], 0, '$:\n' + indent(block, 2))
        else add(defaults.range[1], defaults.range[0] - base.lastIndexOf('\n', defaults.range[0] - 1) - 1, block)
      }
      // Market templates reuse the development stage through an anchor for
      // api_trigger. Include its environment only when it starts VS Code too.
      const shared = new Set(jobs.map(job => job?.get?.('stages')).filter(isSeq))
      for (const { value: events } of doc.contents.items) {
        const triggers = isMap(events) && events.get('api_trigger')
        if (!isSeq(triggers)) continue
        for (const job of triggers.items) {
          const stages = job?.get?.('stages')
          const services = job?.get?.('services')
          if (isAlias(stages) && shared.has(stages.resolve(doc)) && isSeq(services)
            && services.items.some(s => s?.get?.('name') === 'vscode' || s?.value === 'vscode')) jobs.push(job)
        }
      }
      // An alias from an unrelated event would silently opt that event in.
      const allowed = new Set(jobs.map(job => job?.get?.('stages')).filter(isAlias))
      const protectedNodes = new Set(jobs.flatMap(job => [job, job?.get?.('env'), job?.get?.('stages')]).filter(Boolean))
      visit(doc, { Alias(_, alias) {
        if (!allowed.has(alias) && protectedNodes.has(alias.resolve(doc))) abort('其他流水线共享这些配置，请使用临时连接')
      } })
      for (const job of jobs) {
        if (!isMap(job) || job.flow || job.has('<<')) abort('无法安全合并该环境的继承配置')
        const missing = []
        if (job.has('env')) {
          const vars = job.get('env')
          if (!isMap(vars) || vars.items.some(pair => /^(?:https?|all|no)_proxy$|^<<$/i.test(String(pair.key)))) {
            abort('已有代理或继承的环境变量，已停止写入')
          }
          atStart(vars, env)
        } else missing.push('env:\n' + indent(env, 2))
        if (job.has('stages')) {
          let stages = job.get('stages')
          if (isAlias(stages)) {
            stages = stages.resolve(doc)
            if (!shared.has(stages)) abort('此环境与其他流水线共享步骤，不能安全修改')
          }
          if (!isSeq(stages)) abort('无法安全合并 stages')
          if (!handled.has(stages)) atStart(stages, stage)
          handled.add(stages)
        } else missing.push('stages:\n' + indent(stage, 2))
        if (missing.length) {
          const col = job.range[0] - base.lastIndexOf('\n', job.range[0] - 1) - 1
          const end = job.range[1]
          if (end < base.length && base[end - 1] !== '\n') abort('无法确认任务结束位置')
          add(end, col, missing.join('\n'))
        }
      }
    }
  }
  let output = ''
  let from = 0
  for (const edit of edits.sort((a, b) => a.at - b.at)) {
    output += base.slice(from, edit.at) + edit.insert
    from = edit.end
  }
  output += base.slice(from)
  if (output.trim()) yaml(output)
  if (!enabled && old.some(b => b.created) && !output) output = null
  return { output, edits }
}

function indent(lines, n) {
  return lines.split('\n').map(line => ' '.repeat(n) + line).join('\n')
}

// Only ship offsets and new, public client setup code to the build. The
// original repository file can contain secrets; it must never enter logs.
export function buildVpnChange(source, plan, branch) {
  if (typeof branch !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.\/-]{0,199}$/.test(branch) || branch.includes('..')) abort('分支名不合法')
  const base = source ?? ''
  const lines = [
    'set -eu', 'cd /workspace', 'f=.cnb.yml', 'test ! -L "$f"',
    source === null ? 'test ! -e "$f" && test ! -e .cnb.yaml && test ! -L .cnb.yaml || exit 1' :
      'test "$(sha256sum "$f" | cut -d " " -f1)" = ' + hash(source),
  ]
  if (plan.output === null) lines.push('git rm -- "$f"')
  else {
    lines.push('out=$(mktemp)', 'trap \'rm -f "$out"\' EXIT')
    let pos = 0
    const copy = end => {
      const count = Buffer.byteLength(base.slice(pos, end))
      if (count) lines.push('dd if="$f" bs=1 skip=' + Buffer.byteLength(base.slice(0, pos)) + ' count=' + count + ' >>"$out" 2>/dev/null')
    }
    for (const { at, end, insert } of plan.edits) {
      copy(at)
      if (insert) lines.push('echo ' + Buffer.from(insert).toString('base64') + ' | base64 -d >>"$out"')
      pos = end
    }
    copy(base.length)
    lines.push('test "$(sha256sum "$out" | cut -d " " -f1)" = ' + hash(plan.output),
      'cat "$out" >"$f"', 'git add -- "$f"')
  }
  lines.push('git -c user.name=dsh-cnb -c user.email=dsh-cnb@local commit -m "chore: configure OpenRung for CNB" -- "$f"',
    'git push origin HEAD:refs/heads/' + branch)
  return wrapInlineStage('DSH OpenRung', lines)
}

export async function readVpnSource(cnb, repo, branch) {
  const load = async path => {
    try {
      const file = await cnb.fileAt(repo, path, branch)
      // The contents endpoint also answers 200 with an empty body for a missing path.
      // The build additionally requires BOTH possible filenames to be absent on disk.
      if (file.text === null && !file.body?.size && !file.body?.sha && !file.body?.truncated
        && (!file.body?.type || file.body.type === 'empty') && !file.body?.errcode) return null
      if (typeof file.text !== 'string' || file.body?.truncated || file.text.includes('\uFFFD')) abort('无法完整读取 ' + path)
      return file.text
    } catch (error) {
      if (error.status === 404) return null
      throw error
    }
  }
  const source = await load('.cnb.yml')
  if (source === null && await load('.cnb.yaml') !== null) abort('仓库使用 .cnb.yaml，请使用临时连接')
  return source
}
