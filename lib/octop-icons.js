// Bundled Octop 1.0.3 icons, MIT (LICENSE-octop). Only packaged files are served.
import { readdirSync, readFileSync } from 'node:fs'

const icons = new Map()
export function octopIcon(group, name) {
  if (group !== 'skills' && group !== 'connectors') return
  if (!icons.has(group)) {
    const folder = new URL('../vendor/octop/' + group + '/', import.meta.url)
    const images = new Map()
    for (const file of readdirSync(folder)) {
      if (!/^[\w-]+\.(svg|png)$/.test(file)) continue
      const mime = file.endsWith('.png') ? 'image/png' : 'image/svg+xml'
      images.set(file.slice(0, -4), 'data:' + mime + ';base64,' + readFileSync(new URL(file, folder)).toString('base64'))
    }
    icons.set(group, images)
  }
  return icons.get(group).get(name)
}

// Adapted from dashboard/src/pages/Agent/Skills/builtinSkillIcon.tsx
const hints = [
  [/memory|remember|recall|memo|记忆/, 'memory'], [/skill-manager|技能管理/, 'skill-manager'],
  [/search|browse|搜索/, 'web-search'], [/xlsx|sheet|csv|excel|表格/, 'sheets'],
  [/pptx|slide|powerpoint|present|幻灯|演示/, 'slides'], [/doc|writer|pdf|reader|file|文件|文档/, 'files'],
  [/code|script|debug|jupyter|代码/, 'code'], [/news|新闻/, 'news'], [/cloud|docker|云/, 'cloud'],
  [/secur|shield|guard|安全/, 'shield'], [/setting|config|设置/, 'settings'], [/install|安装/, 'install-skill'],
]
const fallback = ['generic','skill-manager','web-search','files','sheets','slides','news','code','cloud','shield','settings','install-skill']
export function skillIcon(slug, name) {
  const hint = hints.find(([pattern]) => pattern.test((slug + ' ' + name).toLowerCase()))
  let hash = 0
  for (const char of slug || '') hash = (hash * 31 + char.charCodeAt(0)) | 0
  return octopIcon('skills', hint?.[1] || fallback[Math.abs(hash) % fallback.length])
}
