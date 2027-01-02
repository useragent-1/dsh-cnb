import { CnbError } from './cnb-client.js'
import { digest } from './octop.js'
import { wrapInlineStage } from './provision.js'

const path = 'DSH-MEMORY.md'
const conflict = '仓库记忆已变更，请复制草稿后重新读取仓库'
const empty = { text: '', revision: '' }

async function read(space, api) {
  const meta = await api.repo(space.repo)
  // CNB's GET enum uses Private / Secret (the create request uses lowercase).
  // Preserve legacy lowercase metadata, but never guess on missing/conflicting fields.
  const levels = [meta?.visibility_level, meta?.visibility].filter(value => value != null)
  const allowed = ['Private', 'Secret', 'private', 'secret']
  if (!levels.length || !levels.every(value => allowed.includes(value) &&
      value.toLowerCase() === levels[0].toLowerCase())) {
    throw new CnbError('无法确认助理仓库为私有，已停用云端记忆')
  }
  let file
  try {
    file = await api.fileAt(space.repo, path, 'main')
  } catch (error) {
    if (error.status === 404) return empty
    throw error
  }
  if (typeof file.text !== 'string' || file.text.includes('\0') || file.text.trim().length > 1600 ||
      (file.body?.type && !['file', 'blob'].includes(file.body.type))) {
    throw new CnbError('请检查仓库中的 DSH-MEMORY.md，需为不超过 1600 字符的文本')
  }
  return { text: file.text.trim(), revision: digest(file.text) }
}

// Compare again in the checkout. Build the commit from HEAD and one blob,
// never from the working tree (which might contain a symlink or other edits).
export function memoryBuild(content, revision) {
  if (revision && !/^[a-f0-9]{64}$/.test(revision)) throw new CnbError('记忆版本无效')
  return wrapInlineStage('assistant-memory', [
    'set -eu',
    'set +x',
    'cd /workspace',
    'base=$(git rev-parse --verify HEAD)',
    'old=',
    'if git cat-file -e "HEAD:DSH-MEMORY.md" 2>/dev/null; then',
    '  test "$(git ls-tree HEAD -- DSH-MEMORY.md | cut -d " " -f1)" = 100644',
    '  old=$(git cat-file blob HEAD:DSH-MEMORY.md | sha256sum | cut -d " " -f1)',
    'fi',
    `test "$old" = '${revision}' || { echo 'Memory changed'; exit 1; }`,
    `blob=$(printf %s '${Buffer.from(content).toString('base64')}' | base64 -d | git hash-object -w --stdin)`,
    `test "$(git cat-file blob "$blob" | sha256sum | cut -d " " -f1)" = '${digest(content)}'`,
    'git read-tree "$base"',
    'git update-index --add --cacheinfo 100644 "$blob" DSH-MEMORY.md',
    'tree=$(git write-tree)',
    'next=$(git -c user.name=dsh-cnb -c user.email=dsh-cnb@local commit-tree "$tree" -p "$base" -m "Update assistant memory")',
    'git push origin "$next:refs/heads/main"',
  ])
}

export function createRepositoryMemory(host, ensureAccount) {
  // Cache only for the current runtime. A different CNB instance must fetch
  // its own copy, even if DSH stayed up during the workspace replacement.
  const cache = new WeakMap()
  async function restore(session, space, api, force = false) {
    const last = cache.get(space)
    if (!force && last && last.sn === space.sn &&
        (!last.error || Date.now() - last.at < 30000)) return last
    const entry = { sn: space.sn, at: Date.now(), ...empty }
    try {
      Object.assign(entry, await read(space, api))
    } catch (error) {
      entry.error = error instanceof CnbError && !error.status ? error.message : '仓库记忆读取失败，请检查仓库权限和网络'
    }
    await ensureAccount(session)
    cache.set(space, entry)
    return entry
  }
  async function save(session, space, api, input) {
    if (input.repo !== space.repo || input.confirm !== true) throw new CnbError('请确认写入当前助理私有仓库')
    if (typeof input.text !== 'string' || input.text.length > 1600 || input.text.includes('\0')) {
      throw new CnbError('长期记忆最多 1600 个字符')
    }
    const before = await restore(session, space, api, true)
    if (before.error) throw new CnbError(before.error)
    const text = input.text.trim()
    if (before.text !== text) {
      if (input.revision !== before.revision) throw new CnbError(conflict)
      const content = text + '\n'
      const { sn } = await api.startBuildWithConfig(space.repo, {
        branch: 'main', title: 'DSH 助理 · 更新长期记忆', config: memoryBuild(content, before.revision),
      })
      if (!sn) throw new CnbError('CNB 未返回记忆构建编号，请重新读取仓库')
      cache.delete(space)
      const outcome = await host.waitForBuild(space.repo, sn, { timeoutMs: 180000 }, api)
      const after = await restore(session, space, api, true)
      if (after.error || after.revision !== digest(content)) {
        throw new CnbError(outcome.status === 'timeout' ? '保存超时，请稍后重新读取仓库确认' :
          '未能从仓库确认保存结果，请检查构建记录并重新读取仓库')
      }
    }
    // Local notes from 0.35.11 are drafts until the user explicitly saves.
    if (space.memory && text.includes(space.memory)) delete space.memory
    delete space.memoryRevision
  }
  function view(space) {
    const row = cache.get(space)
    const current = row && row.sn === space.sn ? row : null
    return {
      memory: current?.text || '', memoryRevision: current?.revision || '',
      memoryError: current?.error, memoryReady: !!current && !current.error,
      memoryDraft: space.memory || undefined,
    }
  }
  return { restore, save, view }
}
