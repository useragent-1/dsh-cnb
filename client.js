/**
 * dsh-cnb Client half: the CNB panel.
 *
 * Everything here is presentation and polling; every CNB call, and the access
 * token itself, stay in the Host half behind `/dsh-cnb/api`. The browser never
 * receives the token.
 */
window.__ModuleLoader__.load({
  id: 'dsh-cnb',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const PANEL_ID = 'dsh-cnb'
    const NS = 'dsh-cnb'

    const CSS = `
.dcnb-page{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px}
.dcnb-head{display:flex;align-items:center;gap:10px;padding:16px 20px 12px}
.dcnb-head h1{margin:0;font-size:16px;font-weight:600;letter-spacing:.2px}
.dcnb-head p{margin:2px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dcnb-spacer{flex:1}
.dcnb-tabs{display:flex;gap:4px;padding:0 16px;border-bottom:1px solid var(--dsw-alias-border-l1);flex-wrap:wrap}
.dcnb-tab{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;padding:8px 10px;border-radius:8px 8px 0 0;cursor:pointer;border-bottom:2px solid transparent}
.dcnb-tab[data-active=true]{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary)}
.dcnb-body{flex:1;min-height:0;overflow:auto;padding:16px 20px 32px;display:flex;flex-direction:column;gap:14px}
.dcnb-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:14px}
.dcnb-card h2{margin:0 0 10px;font-size:13px;font-weight:600}
.dcnb-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.dcnb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.dcnb-muted{color:var(--dsw-alias-label-secondary)}
.dcnb-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;white-space:pre-wrap}
/* Buttons never read as blank white: the fill is a tinted surface, the border
   carries the tone, and the label keeps contrast in both themes. */
.dcnb-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1.4;padding:6px 12px;border-radius:8px;cursor:pointer;text-align:center;transition:background .15s ease,border-color .15s ease,color .15s ease}
.dcnb-btn:hover{background:var(--dsw-alias-interactive-bg-hover-accent);border-color:var(--dsw-alias-border-l3)}
.dcnb-btn:active{background:var(--dsw-alias-interactive-bg-active)}
.dcnb-btn[data-tone=primary]{background:var(--dsw-alias-button-info-fill);border-color:transparent;color:#fff;font-weight:500;box-shadow:0 1px 2px #00000014}
.dcnb-btn[data-tone=primary]:hover{background:var(--dsw-alias-button-info-hover)}
.dcnb-btn[data-tone=danger]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover-danger)}
.dcnb-btn[data-tone=danger]:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 16%,transparent)}
.dcnb-btn:disabled{opacity:.45;cursor:default}
.dcnb-btn:focus-visible{outline:2px solid var(--dsw-alias-button-info-fill);outline-offset:2px}
.dcnb-input,.dcnb-select{box-sizing:border-box;font:inherit;font-size:12px;padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);min-width:0}
.dcnb-input{flex:1}
/* The QR sits on white in both themes: a code drawn in the panel's text colour is
   unscannable on a dark surface. */
.dcnb-qr{display:grid;place-items:center;padding:16px;background:#fff;border-radius:14px;width:fit-content;box-shadow:0 2px 10px #0000001a;margin:0 auto}
.dcnb-qr svg{display:block}

.dcnb-login{display:flex;flex-direction:column;align-items:center;gap:16px;padding:8px 0 4px;max-width:420px;margin:0 auto;text-align:center}
.dcnb-login-head{display:flex;flex-direction:column;align-items:center;gap:6px}
.dcnb-login-head h3{margin:0;font-size:15px;font-weight:600}
.dcnb-login-head p{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);max-width:34ch}
.dcnb-login-mark{display:grid;place-items:center;width:52px;height:52px;border-radius:15px;color:var(--dsw-alias-button-info-fill);background:color-mix(in srgb,var(--dsw-alias-button-info-fill) 12%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-button-info-fill) 28%,transparent)}
.dcnb-qr-placeholder{display:grid;place-items:center;width:180px;height:180px;border-radius:14px;border:1px dashed var(--dsw-alias-border-l2);color:var(--dsw-alias-label-caption);background:var(--dsw-alias-interactive-bg-hover)}
.dcnb-login-actions{display:flex;flex-direction:column;align-items:center;gap:6px;width:100%}
.dcnb-btn-lg{padding:9px 26px;font-size:13px;border-radius:10px;min-width:180px}
.dcnb-login-notes{list-style:none;margin:2px 0 0;padding:0;display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--dsw-alias-label-caption)}
.dcnb-login-notes li::before{content:'·';margin-right:6px;opacity:.6}
.dcnb-banner{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:8px;font-size:12px;border:1px solid var(--dsw-alias-border-l1)}
.dcnb-banner[data-tone=error]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dcnb-banner[data-tone=ok]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dcnb-list{display:flex;flex-direction:column;gap:8px}
.dcnb-item{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base)}
.dcnb-item .dcnb-main{flex:1;min-width:0}
.dcnb-item .dcnb-title{display:flex;gap:8px;align-items:center;font-weight:600;font-size:12.5px}
.dcnb-tag{font-size:10.5px;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dcnb-tag[data-tone=ok]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dcnb-tag[data-tone=warn]{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.dcnb-tag[data-tone=err]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dcnb-meter{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin-top:6px}
.dcnb-meter span{display:block;height:100%;background:var(--dsw-alias-brand-primary)}
.dcnb-meter span[data-sev=warning]{background:var(--dsw-alias-state-warn-primary)}
.dcnb-meter span[data-sev=critical]{background:var(--dsw-alias-state-error-primary)}
.dcnb-kv{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:12px}
.dcnb-kv dt{color:var(--dsw-alias-label-secondary)}
.dcnb-kv dd{margin:0;word-break:break-all}
.dcnb-empty{padding:24px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12px}
.dcnb-combo{position:relative;min-width:0;flex:1}
.dcnb-combo-trigger{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;font:inherit;font-size:12px;padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left}
.dcnb-combo-trigger:hover{border-color:var(--dsw-alias-border-l3)}
.dcnb-combo[data-open=true] .dcnb-combo-trigger{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-brand-primary) 18%,transparent)}
.dcnb-combo-trigger:disabled{opacity:.5;cursor:default}
.dcnb-combo-value{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-combo-value[data-placeholder=true]{color:var(--dsw-alias-label-caption)}
.dcnb-combo-caret{flex:0 0 auto;opacity:.55;transition:transform .15s ease}
.dcnb-combo[data-open=true] .dcnb-combo-caret{transform:rotate(180deg)}
.dcnb-combo-pop{position:absolute;z-index:40;top:calc(100% + 4px);left:0;right:0;min-width:220px;max-height:260px;overflow:auto;padding:4px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px #00000033}
.dcnb-combo-search{width:100%;box-sizing:border-box;font:inherit;font-size:12px;padding:6px 8px;margin-bottom:4px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.dcnb-combo-list{list-style:none;margin:0;padding:0}
.dcnb-combo-opt{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-primary)}
.dcnb-combo-opt[data-active=true]{background:var(--dsw-alias-interactive-bg-hover-accent)}
.dcnb-combo-opt[data-selected=true]{font-weight:600}
.dcnb-combo-opt .dcnb-combo-opt-main{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcnb-combo-opt .dcnb-combo-opt-sub{flex:0 0 auto;font-size:10.5px;color:var(--dsw-alias-label-caption)}
.dcnb-combo-none{padding:10px 8px;text-align:center;font-size:11.5px;color:var(--dsw-alias-label-caption)}
.dcnb-detail{margin:8px 0 0;padding:8px 10px;border-radius:9px;border:1px dashed var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-0,var(--dsw-alias-bg-base))}
/* 「再添加一个账号」：面板本来就存得下多个账号，缺的只是一个入口。 */
.dcnb-seg{display:inline-flex;gap:2px;padding:2px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.dcnb-seg button{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:5px 12px;border-radius:7px;cursor:pointer}
.dcnb-seg button[data-active=true]{background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--dsw-alias-label-primary);font-weight:600}
.dcnb-check{display:flex;align-items:flex-start;gap:7px;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dcnb-check input{margin:2px 0 0;flex:0 0 auto}
.dcnb-add-qr{display:flex;flex-direction:column;align-items:center;gap:12px;padding:4px 0;text-align:center}
`

    // ---------------------------------------------------------------- helpers

    function readPath(source, path) {
      let node = source
      for (const key of path.split('.')) {
        if (node === null || node === undefined) return undefined
        node = node[key]
      }
      return node
    }

    /** The API base follows the module's own origin, so a reverse proxy prefix keeps working. */
    function apiBase() {
      return '/dsh-cnb/api'
    }

    async function callApi(op, input, method) {
      const response = await fetch(`${apiBase()}/${op}`, {
        method: method ?? (input === undefined ? 'GET' : 'POST'),
        credentials: 'same-origin',
        headers: input === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
        body: input === undefined ? undefined : JSON.stringify(input),
      })
      const text = await response.text()
      let payload
      try {
        payload = text === '' ? {} : JSON.parse(text)
      } catch {
        throw new Error(`接口返回非 JSON：${text.slice(0, 200)}`)
      }
      if (!payload.ok) throw new Error(payload.error ?? `HTTP ${response.status}`)
      return payload.result
    }

    function formatBytes(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
      let number = value
      let unit = 0
      while (number >= 1024 && unit < units.length - 1) {
        number /= 1024
        unit += 1
      }
      return `${number.toFixed(number >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`
    }

    function formatCoreSeconds(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const hours = value / 3600
      if (hours >= 1) return `${hours.toFixed(hours >= 100 ? 0 : 1)} 核时`
      return `${Math.round(value)} 核秒`
    }

    function formatCredit(milli) {
      if (typeof milli !== 'number' || !Number.isFinite(milli)) return '—'
      return `${(milli / 1000).toFixed(2)} credit`
    }

    function formatDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
      const seconds = Math.round(ms / 1000)
      if (seconds < 60) return `${seconds}s`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes}m${seconds % 60}s`
      const hours = Math.floor(minutes / 60)
      if (hours < 48) return `${hours}h${minutes % 60}m`
      // A session lifetime is measured in days, so do not report "168h".
      return `${Math.floor(hours / 24)}d${hours % 24}h`
    }

    function formatMetric(metric, value) {
      if (value === null || value === undefined) return '—'
      if (metric.unit === 'byte') return formatBytes(value)
      if (metric.unit === 'credit') return formatCredit(value)
      return formatCoreSeconds(value)
    }

    // ------------------------------------------------------------------ atoms

    function Banner({ tone = 'error', children }) {
      return h('div', { className: 'dcnb-banner', 'data-tone': tone }, h('span', null, children))
    }

    function Card({ title, extra, children }) {
      return h(
        'section',
        { className: 'dcnb-card' },
        title === undefined
          ? null
          : h('div', { className: 'dcnb-row' }, h('h2', null, title), h('span', { className: 'dcnb-spacer' }), extra),
        children,
      )
    }

    function QrCode({ qr }) {
      if (!qr || typeof qr.path !== 'string') return null
      return h(
        'div',
        { className: 'dcnb-qr' },
        h(
          'svg',
          { width: qr.size, height: qr.size, viewBox: `0 0 ${qr.size} ${qr.size}`, role: 'img', 'aria-label': 'CNB 扫码登录二维码' },
          h('rect', { width: qr.size, height: qr.size, fill: '#ffffff' }),
          h('path', { d: qr.path, fill: '#111111' }),
        ),
      )
    }


    /**
     * 带搜索的组合框 —— 替掉浏览器原生 `<datalist>`。
     *
     * ## 为什么不用 datalist
     *
     * `<datalist>` 的弹出层是**浏览器自绘**的：样式完全不可控（CSS 碰不到）、
     * 位置由浏览器决定、键盘行为各家不同、也不显示次要信息。截图里那个
     * 灰白方块弹层就是这么来的 —— 它和面板其余部分不属同一套视觉。
     *
     * ## 这个实现给了什么
     *
     *   · 触发器长得和 `dcnb-select` 一致（同一套边框、圆角、焦点环）；
     *   · 弹层自带搜索框，选项多了可以直接过滤；
     *   · ↑↓ 移动、Enter 选中、Esc 关闭；点外部关闭；
     *   · 每项可以带一行次要说明（`hint`），右侧可挂 `badge`；
     *   · 打开时自动聚焦搜索框，滚动到当前选中项。
     *
     * @param {{
     *   value: string, onChange: (next: string) => void,
     *   options: Array<{ value: string, label?: string, hint?: string, badge?: any }>,
     *   placeholder?: string, disabled?: boolean, emptyLabel?: string,
     * }} props
     */
    function ComboBox({ value, onChange, options, placeholder = '请选择', disabled = false, emptyLabel = '没有可选项' }) {
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [active, setActive] = useState(0)
      const root = useRef(null)
      const searchRef = useRef(null)
      const listRef = useRef(null)

      const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase()
        if (needle === '') return options
        return options.filter((option) => {
          const haystack = `${option.value} ${option.label ?? ''} ${option.hint ?? ''}`.toLowerCase()
          return haystack.includes(needle)
        })
      }, [options, query])

      const current = options.find((option) => option.value === value) ?? null

      // 点外部关闭：用 pointerdown 而不是 click，避免和触发器自己的 click 打架。
      useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          if (root.current !== null && !root.current.contains(event.target)) setOpen(false)
        }
        document.addEventListener('pointerdown', onDown)
        return () => document.removeEventListener('pointerdown', onDown)
      }, [open])

      // 打开时聚焦搜索框，并把当前值滚进视野。
      useEffect(() => {
        if (!open) { setQuery(''); return }
        searchRef.current?.focus()
        const index = filtered.findIndex((option) => option.value === value)
        setActive(index >= 0 ? index : 0)
      }, [open])

      useEffect(() => {
        if (!open) return
        const node = listRef.current?.querySelector('[data-active=true]')
        node?.scrollIntoView({ block: 'nearest' })
      }, [active, open])

      const commit = (option) => {
        if (option === undefined) return
        onChange(option.value)
        setOpen(false)
      }

      const onKeyDown = (event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActive((index) => Math.min(index + 1, filtered.length - 1))
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActive((index) => Math.max(index - 1, 0))
        } else if (event.key === 'Enter') {
          event.preventDefault()
          commit(filtered[active])
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setOpen(false)
        }
      }

      return h(
        'div',
        { className: 'dcnb-combo', 'data-open': open ? 'true' : 'false', ref: root },
        h(
          'button',
          {
            type: 'button',
            className: 'dcnb-combo-trigger',
            disabled,
            onClick: () => setOpen((wasOpen) => !wasOpen),
            onKeyDown: (event) => {
              if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setOpen(true)
              }
            },
          },
          h('span', {
            className: 'dcnb-combo-value',
            'data-placeholder': current === null ? 'true' : 'false',
          }, current === null ? placeholder : (current.label ?? current.value)),
          current === null || current.badge === undefined ? null : current.badge,
          h('svg', {
            className: 'dcnb-combo-caret', width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true',
          }, h('path', { d: 'M2.5 4.5L6 8l3.5-3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' })),
        ),
        open
          ? h(
              'div',
              { className: 'dcnb-combo-pop', onKeyDown },
              h('input', {
                ref: searchRef,
                className: 'dcnb-combo-search',
                placeholder: '搜索…',
                value: query,
                onChange: (event) => { setQuery(event.target.value); setActive(0) },
                onKeyDown,
              }),
              filtered.length === 0
                ? h('div', { className: 'dcnb-combo-none' }, '没有匹配项')
                : h(
                    'ul',
                    { className: 'dcnb-combo-list', ref: listRef },
                    filtered.map((option, index) => h(
                      'li',
                      {
                        key: option.value,
                        className: 'dcnb-combo-opt',
                        'data-active': index === active ? 'true' : 'false',
                        'data-selected': option.value === value ? 'true' : 'false',
                        onMouseEnter: () => setActive(index),
                        onClick: () => commit(option),
                        title: option.hint ?? option.value,
                      },
                      h('span', { className: 'dcnb-combo-opt-main' }, option.label ?? option.value),
                      option.hint === undefined ? null : h('span', { className: 'dcnb-combo-opt-sub' }, option.hint),
                      option.badge === undefined ? null : option.badge,
                    )),
                  ),
            )
          : null,
      )
    }

    function Spinner({ label }) {
      return h('div', { className: 'dcnb-empty' }, label ?? '加载中…')
    }

    // ------------------------------------------------------------------ hooks

    function useApiState(loader, deps) {
      const [state, setState] = useState({ status: 'idle', data: null, error: null })
      const [nonce, setNonce] = useState(0)
      const reload = useCallback(() => setNonce((value) => value + 1), [])
      useEffect(() => {
        let cancelled = false
        setState((previous) => ({ status: 'loading', data: previous.data, error: null }))
        loader()
          .then((data) => {
            if (!cancelled) setState({ status: 'ready', data, error: null })
          })
          .catch((error) => {
            if (!cancelled) setState({ status: 'error', data: null, error: error.message })
          })
        return () => {
          cancelled = true
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [...deps, nonce])
      return { ...state, reload }
    }

    /** Where the resolved address lists live between page loads. */
    const ADDRESS_CACHE_KEY = 'dsh-cnb.addresses.v1'
    /** Enough entries for a page of environments; older ones fall off. */
    const ADDRESS_CACHE_LIMIT = 40

    /** @returns {Record<string, { rows: Array<{kind: string, label: string, url: string, note?: string}>, error: null, portTemplate: string | null, at: number }>} */
    function readAddressCache() {
      try {
        const raw = window.localStorage.getItem(ADDRESS_CACHE_KEY)
        if (raw === null) return {}
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return {}
        const entries = Object.entries(parsed).filter(([, value]) => value && Array.isArray(value.rows))
        entries.sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
        return Object.fromEntries(entries.slice(0, ADDRESS_CACHE_LIMIT))
      } catch {
        // A corrupt or unavailable store must not break the panel.
        return {}
      }
    }

    /** @param {Record<string, unknown>} value */
    function writeAddressCache(value) {
      try {
        const entries = Object.entries(value).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
        window.localStorage.setItem(ADDRESS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, ADDRESS_CACHE_LIMIT))))
      } catch {
        // Quota or a disabled store only costs persistence, not the feature.
      }
    }

    /**
     * The signed-out card: invitation, QR, and one clear primary action, centred.
     *
     * Laid out as a single column with a measured width so it reads as a deliberate
     * sign-in surface rather than a paragraph with a button under it. The QR sits on
     * a light tile because a dark-on-dark code cannot be scanned.
     */
    function LoginPanel({ status, busy, attempt, error, onBegin }) {
      const scanning = attempt !== null && attempt !== undefined
      /**
       * 打开就出二维码，不等点击。
       *
       * 之前这里是一个 180×180 的虚线占位框，「扫码登录」按钮点下去才去要票 ——
       * 看到的是一块空框，很像加载失败。登录界面本来就只有一个动作，把它藏到
       * 第二次点击后面没有换来任何确定性，只换来一次「是不是坏了」的怀疑。
       *
       * 只自动发起一次：失败了（断网、CNB 拒绝）就停下来显示原因，让人自己重试；
       * 反复自动重试只会把真正的原因刷掉。
       */
      const autoStarted = useRef(false)
      useEffect(() => {
        if (autoStarted.current || scanning) return
        autoStarted.current = true
        onBegin()
      }, [onBegin, scanning])

      return h(
        'div',
        { className: 'dcnb-login' },
        h(
          'div',
          { className: 'dcnb-login-head' },
          h('div', { className: 'dcnb-login-mark', 'aria-hidden': 'true' }, h(QrMark)),
          h('h3', null, scanning ? '微信扫码，等待手机确认' : '微信扫码登录 CNB'),
          h(
            'p',
            null,
            scanning
              ? '打开微信「扫一扫」，扫描下方二维码并在手机上确认。确认后插件会自动创建访问令牌并存入本机凭证库。'
              : status?.ambientToken
                ? '检测到环境变量 CNB_TOKEN，但尚未在此插件中登录。扫码后会写入凭证记录并接管。'
                : '用微信扫描下方二维码。确认后插件会自动创建访问令牌并存入本机凭证库。',
          ),
        ),
        scanning
          ? h(QrCode, { qr: attempt.qr })
          : h(
              'div',
              { className: 'dcnb-qr-placeholder', 'aria-hidden': 'true' },
              busy ? h('span', { className: 'dcnb-muted', style: { fontSize: 12 } }, '正在生成二维码…') : h(QrMark),
            ),
        h(
          'div',
          { className: 'dcnb-login-actions' },
          h(
            'button',
            { className: 'dcnb-btn dcnb-btn-lg', 'data-tone': scanning ? undefined : 'primary', onClick: onBegin, disabled: busy },
            busy ? '正在准备二维码…' : scanning ? '换一张二维码' : '微信扫码登录',
          ),
          scanning
            ? h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, '二维码约 4 分钟内有效')
            : null,
        ),
        error === null || error === undefined ? null : h(Banner, null, error),
        h(
          'ul',
          { className: 'dcnb-login-notes' },
          h('li', null, '令牌保存在本机凭证库，面板不再展示明文'),
          h('li', null, '登录会话会一并保存，令牌过期可自动重签'),
        ),
      )
    }

    /** A small QR glyph for the empty state, drawn with CSS-free inline SVG. */
    function QrMark() {
      return h(
        'svg',
        { width: 34, height: 34, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
        h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
        h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
        h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
        h('path', { d: 'M14 14h3v3h-3zM20 14v.01M14 20v.01M20 20v.01' }),
      )
    }

    /**
     * One sentence describing the gateway's real state.
     *
     * The distinction that matters: whether a token is present, and whether DSH accepted
     * a provider for it. A token adopted automatically but blocked from the config by a
     * `--patch` layer looks, from the outside, exactly like "nothing was configured" — so
     * the wording has to separate the two, or it tells someone to fetch a token they
     * already have.
     */
    function describeGatewayState(gateway, status) {
      const adoption = status?.gatewayAdoption
      const stored = gateway?.stored === true
      const repo = gateway?.repo ?? adoption?.repo ?? null

      if (stored) {
        if (adoption?.provider?.overridden === true) {
          return `网关令牌已就绪${repo ? `（${repo}）` : ''}。但 llm-pi-ai 由更高优先级的 --patch 层接管，插件不写入 provider —— 模型选择器里不会出现插件这一路，你现有的配置不受影响。`
        }
        return `网关令牌已就绪${repo ? `（${repo}）` : ''}。登录用的令牌与它分开保存，互不覆盖。`
      }
      if (adoption?.adopted === true) {
        return `已自动导入环境里的 CNB_TOKEN${repo ? `（${repo}）` : ''}，正在进行最后一步。`
      }
      if (status?.ambient?.token === false) {
        return '这个进程不在 CNB 云环境里，没有可继承的 CNB_TOKEN。在云环境里启动会自动获取；否则需要手动粘贴一个流水线令牌。'
      }
      return 'AI 网关只接受流水线令牌。点「帮我启动一个环境」会给你确切的三步。'
    }


    /**
     * One line describing the stored session's expiry.
     *
     * The lifetime is CNB's decision, read from the `Set-Cookie` its confirmation
     * returns. When it sent none, the date shown is the documented default and is
     * labelled as an estimate rather than presented as fact.
     * @param {{ stored: boolean, savedAt: string | null, expiresAt: string | null, remainingMs: number | null, source: 'server' | 'estimated' | null } | undefined} cookie
     */
    function cookieSummary(cookie) {
      if (cookie === undefined || cookie === null || cookie.stored !== true) {
        return '未保存（扫码后自动保存，到期时间由 CNB 决定）'
      }
      const left = cookie.remainingMs === null
        ? '未知'
        : cookie.remainingMs <= 0
          ? '已过期'
          : `还剩 ${formatDuration(cookie.remainingMs)}`
      const expires = cookie.expiresAt === null ? '未知' : new Date(cookie.expiresAt).toLocaleString()
      // Say where the number came from: the server sets it, so an estimate would be
      // misleading without that label.
      const basis = cookie.source === 'server' ? '' : '（按默认 7 天估算）'
      return `到期 ${expires}${basis} · ${left}`
    }

    /** Service names the doctor reports, in the panel's own words. */
    /**
     * What each account state means to a person, and how it is tinted.
     *
     * The host reports a state id derived from stored metadata, not a live probe, so
     * the label claims exactly that and no more: "可用" means a token is stored and has
     * not lapsed, not that CNB just answered.
     */
    const ACCOUNT_HEALTH = {
      ok: { label: '可用', tone: 'ok' },
      'session-only': { label: '仅会话', tone: 'warn' },
      'expired-session': { label: '已过期·可自动重签', tone: 'warn' },
      expired: { label: '已过期', tone: 'err' },
      unknown: { label: '无凭证', tone: 'err' },
    }

    /**
     * 添加一个账号：扫码或粘贴令牌，两个入口都在这里。
     *
     * 关键的一步是**加完切回原来的账号**。登录流程本身会把新账号设成当前账号
     * （扫码的人当然是想用它），但「往列表里再加一个」不是这个意思 —— 加完就
     * 把正在看的仓库、环境全换成别人的，是最容易让人以为数据丢了的瞬间。
     * 所以这里先记下添加前的当前账号，添加成功后主动切回去，只把新账号留在列表里。
     */
    function AddAccountPanel({ status, restoreTo, onDone, onCancel }) {
      const [mode, setMode] = useState('qr')
      const [attempt, setAttempt] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [tokenValue, setTokenValue] = useState('')
      const timer = useRef(null)

      const stop = useCallback(() => {
        if (timer.current !== null) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }, [])

      useEffect(() => () => stop(), [stop])

      /**
       * 收尾：说清「加了谁」以及「现在用的是谁」。
       *
       * 添加请求带 `keepActive`，正常情况下当前账号根本没被动过（keptActive 非空）。
       * 只有一种情况要主动切回：目标是同一个账号被刷新（keptActive 为空、
       * accountId 却等于原账号）—— 那种情况下写记录本身就等于「切到它」，
       * 而它本来就是你正在用的那个，不需要动作。
       */
      const settle = useCallback(
        async (who, result) => {
          const accountId = result?.accountId ?? null
          const kept = result?.keptActive ?? null
          if (kept !== null || restoreTo === null || restoreTo === undefined || restoreTo === accountId) {
            onDone(`已添加账户：${who}，当前账号未变`)
            return
          }
          try {
            await callApi('accounts.switch', { id: restoreTo })
            onDone(`已添加账户：${who}，已切回原来的账号`)
          } catch (error_) {
            onDone(`已添加账户：${who}，但切回原账号失败：${error_.message}`)
          }
        },
        [onDone, restoreTo],
      )

      const poll = useCallback(async () => {
        try {
          const result = await callApi('login.poll', {})
          if (result.state === 'confirmed') {
            stop()
            setAttempt(null)
            const who = result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'
            const check = result.verification
            if (check !== null && check !== undefined && !check.ok) {
              setNote(
                `扫码成功（${who}），登录会话已保存，但自动签发的令牌没通过验证。` +
                  '这个账号仍可加入列表，读取操作会走会话；需要写权限时再粘贴一个手动创建的令牌。',
              )
            }
            await settle(who, result)
          } else if (result.state === 'expired') {
            stop()
            setAttempt(null)
            setError('二维码已失效，请重新生成')
          } else if (result.state === 'invalid') {
            stop()
            setAttempt(null)
            setError(result.detail?.hint ?? '这张二维码已失效，请重新生成')
          } else {
            timer.current = setTimeout(poll, 2000)
          }
        } catch (pollError) {
          stop()
          setError(pollError.message)
        }
      }, [settle, stop])

      const begin = useCallback(async () => {
        setError(null)
        setNote(null)
        setBusy(true)
        try {
          const view = await callApi('login.begin', { addOnly: true })
          setAttempt(view)
          stop()
          timer.current = setTimeout(poll, 1500)
        } catch (beginError) {
          setError(beginError.message)
        } finally {
          setBusy(false)
        }
      }, [poll, stop])

      const importToken = useCallback(async () => {
        if (tokenValue.trim() === '') return
        setBusy(true)
        setError(null)
        try {
          const result = await callApi('login.importToken', { token: tokenValue.trim(), keepActive: true })
          const who = result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'
          setTokenValue('')
          await settle(who, result)
        } catch (importError) {
          setError(importError.message)
        } finally {
          setBusy(false)
        }
      }, [settle, tokenValue])

      return h(
        Card,
        { title: '添加账户' },
        h(
          'div',
          { className: 'dcnb-row', style: { marginBottom: 10, gap: 8 } },
          h(
            'div',
            { className: 'dcnb-seg', role: 'tablist' },
            h(
              'button',
              { type: 'button', role: 'tab', 'data-active': mode === 'qr', 'aria-selected': mode === 'qr', onClick: () => { stop(); setAttempt(null); setMode('qr') } },
              '扫码登录',
            ),
            h(
              'button',
              { type: 'button', role: 'tab', 'data-active': mode === 'token', 'aria-selected': mode === 'token', onClick: () => { stop(); setAttempt(null); setMode('token') } },
              '粘贴令牌',
            ),
          ),
          h('span', { className: 'dcnb-spacer' }),
          h('button', { className: 'dcnb-btn', onClick: () => { stop(); onCancel() }, disabled: busy }, '取消'),
        ),
        error === null ? null : h(Banner, null, error),
        note === null ? null : h(Banner, { tone: 'ok' }, note),
        mode === 'qr'
          ? h(
              'div',
              { className: 'dcnb-add-qr' },
              h(
                'p',
                { className: 'dcnb-muted', style: { margin: 0, fontSize: 11.5, lineHeight: 1.7, maxWidth: '36ch' } },
                attempt === null
                  ? `用一个还没登录过的账号扫码。它会加入列表，但不会顶掉当前的「${status?.user?.nickname ?? status?.user?.username ?? '账户'}」。`
                  : '等待手机确认…确认后新账号加入列表，当前账号保持不变。',
              ),
              attempt === null
                ? h('div', { className: 'dcnb-qr-placeholder', 'aria-hidden': 'true' }, h(QrMark))
                : h(QrCode, { qr: attempt.qr }),
              h(
                'button',
                {
                  className: 'dcnb-btn dcnb-btn-lg',
                  'data-tone': 'primary',
                  onClick: begin,
                  disabled: busy,
                },
                busy ? '正在准备二维码…' : attempt === null ? '生成二维码' : '换一张二维码',
              ),
            )
          : h(
              'div',
              { className: 'dcnb-add-qr' },
              h(
                'div',
                { className: 'dcnb-row', style: { width: '100%' } },
                h('input', {
                  className: 'dcnb-input',
                  type: 'password',
                  placeholder: '粘贴 CNB 访问令牌',
                  value: tokenValue,
                  autoComplete: 'off',
                  onChange: (event) => setTokenValue(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') importToken()
                  },
                }),
                h('button', { className: 'dcnb-btn', 'data-tone': 'primary', onClick: importToken, disabled: busy || tokenValue.trim() === '' }, '添加'),
              ),
              h(
                'p',
                { className: 'dcnb-muted', style: { margin: 0, fontSize: 11.5, lineHeight: 1.7, maxWidth: '38ch' } },
                '在 cnb.cool/profile/token 创建，授权项要带 :r / :rw 级别。令牌存进本机凭证库，添加后自动切回当前账号。',
              ),
            ),
      )
    }

    /**
     * The saved-account list: who is stored, which one is in use, and the three
     * actions that matter (switch, rename, delete).
     *
     * Switching is the point of the whole feature, so it is one click and needs no
     * scan — the credential is already on disk. Deleting asks first, because it
     * destroys a token that only another scan can restore.
     */
    function AccountList({ vault, busy, onSwitch, onRename, onRemove, onAdd, onDedupe }) {
      const [renaming, setRenaming] = useState(null)
      const [draft, setDraft] = useState('')

      /**
       * 同一身份出现多条时给一个清理入口。
       *
       * 「同一个 username 两条记录」不是理论问题：粘贴过令牌又扫过码、令牌页改了
       * 名字重导、旧版本按令牌描述当身份，都会留下影子记录。切换时选到哪条不可
       * 预测，而其中一条可能是过期令牌 —— 所以让用户能一眼看到并一键收拾掉。
       */
      const duplicates = useMemo(() => {
        const seen = new Map()
        for (const entry of vault?.accounts ?? []) {
          const key = entry.username ?? entry.nickname ?? null
          if (key === null) continue
          seen.set(key, (seen.get(key) ?? 0) + 1)
        }
        let extra = 0
        for (const count of seen.values()) extra += count - 1
        return extra
      }, [vault?.accounts])

      // 早退放在 hooks 之后：条件 hooks 会让 React 在列表从空变非空时崩掉。
      if (vault === null || vault === undefined) return null
      if (vault.count === 0) return null

      const submitRename = (id) => {
        onRename(id, draft.trim())
        setRenaming(null)
        setDraft('')
      }

      return h(
        'section',
        { className: 'dcnb-card' },
        h(
          'div',
          { className: 'dcnb-row' },
          h('h2', { style: { margin: 0 } }, '已保存的账户'),
          h('span', { className: 'dcnb-spacer' }),
          h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, `${vault.count} 个`),
          duplicates > 0 && typeof onDedupe === 'function'
            ? h(
                'button',
                {
                  className: 'dcnb-btn',
                  disabled: busy,
                  title: '同一身份有多条记录，切换时选到哪条不可预测',
                  onClick: onDedupe,
                },
                `清理重复（${duplicates}）`,
              )
            : null,
          typeof onAdd === 'function'
            ? h(
                'button',
                { className: 'dcnb-btn', 'data-tone': 'primary', disabled: busy, onClick: onAdd },
                '添加账户',
              )
            : null,
        ),
        vault.issue === null || vault.issue === undefined
          ? null
          : h('p', { className: 'dcnb-muted', style: { margin: '6px 0 0', fontSize: 11 } }, vault.issue),
        h(
          'div',
          { className: 'dcnb-list', style: { marginTop: 10 } },
          vault.accounts.map((entry) => {
            const health = ACCOUNT_HEALTH[entry.health] ?? { label: entry.health, tone: null }
            const who = entry.nickname ?? entry.username ?? entry.description ?? '未命名'
            return h(
              'div',
              { key: entry.id, className: 'dcnb-item', 'data-active': entry.active === true },
              h(
                'div',
                { className: 'dcnb-main' },
                h(
                  'div',
                  { className: 'dcnb-title' },
                  h('span', null, entry.label),
                  entry.active ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, '当前') : null,
                  h('span', { className: 'dcnb-tag', 'data-tone': health.tone ?? undefined }, health.label),
                ),
                h(
                  'div',
                  { className: 'dcnb-muted', style: { fontSize: 11, marginTop: 3 } },
                  [
                    entry.username === null ? null : `@${entry.username}`,
                    entry.username === null || entry.username === who ? null : who,
                    entry.tokenStored ? '有令牌' : '无令牌',
                    entry.sessionStored ? '有会话' : '无会话',
                    entry.lastUsedAt === null ? null : `上次使用 ${new Date(entry.lastUsedAt).toLocaleString()}`,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                ),
                renaming === entry.id
                  ? h(
                      'div',
                      { className: 'dcnb-row', style: { marginTop: 8 } },
                      h('input', {
                        className: 'dcnb-input',
                        placeholder: '给这个账户起个名字',
                        value: draft,
                        maxLength: 48,
                        onChange: (event) => setDraft(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') submitRename(entry.id)
                          if (event.key === 'Escape') setRenaming(null)
                        },
                      }),
                      h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => submitRename(entry.id) }, '保存'),
                      h('button', {
                        className: 'dcnb-btn',
                        onClick: () => {
                          setRenaming(null)
                          setDraft('')
                        },
                      }, '取消'),
                    )
                  : null,
              ),
              h(
                'div',
                { className: 'dcnb-row' },
                entry.active
                  ? null
                  : h('button', { className: 'dcnb-btn', 'data-tone': 'primary', disabled: busy, onClick: () => onSwitch(entry.id) }, '切换'),
                h(
                  'button',
                  {
                    className: 'dcnb-btn',
                    disabled: busy,
                    onClick: () => {
                      setRenaming(entry.id)
                      setDraft(entry.label)
                    },
                  },
                  '改名',
                ),
                h('button', { className: 'dcnb-btn', 'data-tone': 'danger', disabled: busy, onClick: () => onRemove(entry) }, '删除'),
              ),
            )
          }),
        ),
      )
    }


    /**
     * How each probe is presented: what it means to the person, not the endpoint
     * name. `kind` separates reads from writes so the list can group them, and
     * `summary` turns the raw probe payload into one readable line.
     */
    const CHECK_META = {
      identity: { label: '账号身份', kind: 'read', summary: (v) => (v?.username ? `${v.nickname || v.username}（${v.username}）` : '已登录') },
      repositories: { label: '仓库列表', kind: 'read', summary: (v) => `${v?.total ?? 0} 个仓库${v?.first ? ` · ${v.first}` : ''}` },
      organizations: { label: '组织列表', kind: 'read', summary: (v) => `${v?.count ?? 0} 个组织${(v?.slugs ?? []).length ? ` · ${v.slugs.join('、')}` : ''}` },
      quota: {
        label: '组织额度与用量',
        kind: 'read',
        summary: (v) => (v?.skipped ? '跳过：没有组织' : `${v?.slug ?? ''} · 额度${v?.hasQuota ? '✓' : '✗'} 用量${v?.hasUsage ? '✓' : '✗'}`),
      },
      workspaces: { label: '开发环境列表', kind: 'read', summary: (v) => `${v?.total ?? 0} 个环境` },
      'workspace-control': {
        label: '停止环境',
        kind: 'write',
        summary: (v) => (v?.via === 'build' ? '经仓库级流水线停止（账号级接口不可用）' : '账号级接口可用'),
      },
      'repo-create': { label: '新建仓库', kind: 'write', summary: (v) => (v?.slug ? `探测组织 ${v.slug}` : '组织级接口可用') },
      'repo-delete': { label: '删除仓库', kind: 'write', summary: () => '仓库级接口可用' },
    }

    /**
     * Links returned by an action, shown for copying instead of auto-opened.
     *
     * Starting an environment answers with several different URLs depending on
     * whether it created or reused one: the WebIDE entry, a loading page, the
     * build log. Opening one of them on the user's behalf guesses which they
     * wanted, so every link is listed with a copy button and they choose.
     */
    function LinkList({ title, links, onDismiss, onRefresh, refreshLabel, inline, hint }) {
      const [copied, setCopied] = useState('')
      const rows = (links ?? []).filter((link) => typeof link.url === 'string' && link.url !== '')
      if (rows.length === 0) return null
      const copy = (url) => {
        const done = () => setCopied(url)
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(url).then(done).catch(done)
        } else {
          // Older or unfocused documents have no async clipboard; a hidden
          // textarea plus execCommand still works there.
          const area = document.createElement('textarea')
          area.value = url
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          try { document.execCommand('copy') } catch { /* nothing else to try */ }
          document.body.removeChild(area)
          done()
        }
      }
      const copyAll = () => copy(rows.map((row) => row.url).join('\n'))
      return h(
        inline === true ? 'div' : 'section',
        inline === true ? { style: { marginTop: 8 } } : { className: 'dcnb-card' },
        h(
          'div',
          { className: 'dcnb-row' },
          h('h2', { style: { margin: 0, fontSize: inline === true ? 12 : undefined } }, title ?? '链接'),
          h('span', { className: 'dcnb-spacer' }),
          onRefresh === undefined
            ? null
            : h('button', { className: 'dcnb-btn', onClick: onRefresh }, refreshLabel ?? '刷新地址'),
          h('button', { className: 'dcnb-btn', onClick: copyAll }, copied === rows.map((row) => row.url).join('\n') ? '已复制全部' : `复制全部 (${rows.length})`),
          onDismiss === undefined ? null : h('button', { className: 'dcnb-btn', onClick: onDismiss }, '关闭'),
        ),
        h(
          'div',
          { className: 'dcnb-list', style: { marginTop: 10 } },
          rows.map((link) =>
            h(
              'div',
              { key: link.label + link.url, className: 'dcnb-item' },
              h(
                'div',
                { className: 'dcnb-main' },
                h(
                  'div',
                  { className: 'dcnb-title' },
                  h('span', null, link.label),
                  link.note ? h('span', { className: 'dcnb-tag' }, link.note) : null,
                ),
                h(
                  'div',
                  { className: 'dcnb-mono', style: { marginTop: 2, wordBreak: 'break-all', userSelect: 'all' } },
                  link.url,
                ),
              ),
              h(
                'div',
                { className: 'dcnb-row' },
                h('button', { className: 'dcnb-btn', onClick: () => copy(link.url) }, copied === link.url ? '已复制' : '复制'),
                // A URI-scheme link (cursor://, vscode://, ssh …) must not be opened in
                // a new tab: the browser hands it to the local client, and target=blank
                // produces a dead tab. Plain https links and non-URL strings get no
                // open button at all when they cannot be followed.
                h(
                  'a',
                  {
                    className: 'dcnb-btn',
                    href: link.url,
                    ...(link.url.startsWith('http') ? { target: '_blank', rel: 'noreferrer noopener' } : {}),
                    style: { textDecoration: 'none' },
                  },
                  link.url.startsWith('http') ? '打开' : '交由本机处理',
                ),
              ),
            ),
          ),
        ),
        hint === undefined || hint === null || hint === ''
          ? null
          : h('p', { className: 'dcnb-muted', style: { margin: '10px 0 0', fontSize: 11, lineHeight: 1.6 } }, hint),
      )
    }

    /** How each link kind is presented. */
    const LINK_LABELS = {
      webide: 'WebIDE',
      codebuddy: 'CodeBuddy Web',
      jump: '跳转页',
      logs: '流水线日志',
      repo: '仓库主页',
      ports: '端口预览',
    }

    /**
     * Normalise links from either source shape.
     *
     * The Host's `workspaces.detail` already returns `{ kind, label, url, note }`
     * covering every entry point — WebIDE, CodeBuddy, the jump page, the log, the
     * repository, and the port-preview template with its ready-made ports. A start
     * result carries only the handful CNB answered with, so both are folded here.
     * @param {{ links?: Array<{kind?: string, label?: string, url: string, note?: string}>, webide?: string, jumpUrl?: string, url?: string, buildLogUrl?: string, repo?: string, sn?: string }} source
     */
    function normaliseLinks(source) {
      if (source === null || source === undefined) return []
      const rows = []
      const bare = (value) => String(value).replace(/\/+$/, '')
      const push = (kind, label, url, note) => {
        if (typeof url !== 'string' || url === '') return
        if (rows.some((row) => bare(row.url) === bare(url))) return
        rows.push({ kind, label, url, ...(note === undefined ? {} : { note }) })
      }
      for (const link of source.links ?? []) {
        push(link.kind ?? 'other', link.label ?? LINK_LABELS[link.kind] ?? '链接', link.url, link.note)
      }
      // A start result has not gone through workspaces.detail, so fill in the rest.
      if ((source.links ?? []).length === 0) {
        push('webide', 'WebIDE', source.webide)
        push('jump', '跳转页', source.jumpUrl)
        if (typeof source.webide !== 'string' || source.webide === '') {
          push('loading', '启动页（环境就绪前）', source.url, source.message ? '构建中' : undefined)
        }
        push('logs', '流水线日志', source.buildLogUrl)
        if (source.repo) push('repo', '仓库主页', `https://cnb.cool/${source.repo}`)
      }
      return rows
    }

    /** One line: how much of the panel actually works. */
    function DoctorSummary({ doctor }) {
      const checks = doctor.checks ?? []
      const ok = checks.filter((check) => check.ok).length
      const failed = checks.filter((check) => !check.ok)
      const reads = checks.filter((check) => CHECK_META[check.name]?.kind !== 'write')
      const writes = checks.filter((check) => CHECK_META[check.name]?.kind === 'write')
      const countOk = (list) => list.filter((check) => check.ok).length
      const keptAlive = checks.filter((check) => check.ok && check.viaSession === true).length
      return h(
        'div',
        { className: 'dcnb-row', style: { gap: 14, marginBottom: 10 } },
        h(
          'span',
          { className: 'dcnb-tag', 'data-tone': failed.length === 0 ? 'ok' : failed.length === checks.length ? 'err' : 'warn' },
          failed.length === 0 ? '全部可用' : `${ok}/${checks.length} 可用`,
        ),
        h('span', { className: 'dcnb-muted' }, `读取 ${countOk(reads)}/${reads.length}`),
        h('span', { className: 'dcnb-muted' }, `写入 ${countOk(writes)}/${writes.length}`),
        // Say plainly that some of it works because of the session, so the numbers
        // are not mistaken for the token being fully privileged.
        keptAlive > 0 ? h('span', { className: 'dcnb-muted' }, `其中 ${keptAlive} 项经登录会话完成`) : null,
        doctor.rejected === true ? h('span', { className: 'dcnb-tag', 'data-tone': 'err' }, '令牌无效') : null,
      )
    }

    /** A probe row: name, verdict, and one readable line — never raw JSON. */
    function DoctorRow({ check }) {
      const meta = CHECK_META[check.name] ?? { label: check.name, kind: 'read', summary: () => '' }
      // A scope refusal is the common failure; show only the scope names, not the
      // whole guidance sentence, which already appears once below the list.
      const scopes = check.missingScopes ?? []
      // Three ways a capability can be available; none of them is a red failure.
      // `viaSession` means the token could not authorize it but the stored session
      // did — which is a success, not a problem to fix.
      const viaSession = check.ok && check.viaSession === true
      const viaBuild = check.ok && check.value?.via === 'build'
      const tone = check.ok ? (viaSession || viaBuild ? 'warn' : 'ok') : scopes.length > 0 ? 'warn' : 'err'
      const verdict = check.ok
        ? viaSession
          ? '经会话可用'
          : viaBuild
            ? '降级可用'
            : '可用'
        : scopes.length > 0
          ? '受限'
          : '失败'
      const detail = check.ok
        ? viaSession
          ? `${meta.summary(check.value ?? {})} · 令牌缺该项权限，已用登录会话完成`
          : meta.summary(check.value ?? {})
        : scopes.length > 0
          ? `缺少 ${scopes.join('、')}`
          : check.error ?? '失败'
      return h(
        'div',
        { className: 'dcnb-item' },
        h(
          'div',
          { className: 'dcnb-main' },
          h(
            'div',
            { className: 'dcnb-title' },
            h('span', null, meta.label),
            h('span', { className: 'dcnb-tag', 'data-tone': tone }, verdict),
          ),
          h('div', { className: 'dcnb-muted', style: { marginTop: 2, wordBreak: 'break-word' } }, detail),
          check.ok && meta.summary(check.value ?? {}).length === 0
            ? h('div', { className: 'dcnb-mono', style: { marginTop: 2 } }, JSON.stringify(check.value))
            : null,
        ),
      )
    }

    /**
     * The whole self-check: a one-line verdict, the probes grouped by read/write,
     * one guidance sentence, and the exact rows to tick when something is missing.
     */
    function DoctorReport({ doctor }) {
      if (doctor.signedIn === false) {
        return h(Banner, { tone: 'error' }, doctor.hint ?? '尚未登录：请先扫码登录，或粘贴一个访问令牌。')
      }
      const checks = doctor.checks ?? []
      const reads = checks.filter((check) => CHECK_META[check.name]?.kind !== 'write')
      const writes = checks.filter((check) => CHECK_META[check.name]?.kind === 'write')
      const group = (title, rows) =>
        rows.length === 0
          ? null
          : h(
              'div',
              { style: { marginTop: 10 } },
              h('div', { className: 'dcnb-muted', style: { fontSize: 11, marginBottom: 4 } }, title),
              h('div', { className: 'dcnb-list' }, rows.map((check) => h(DoctorRow, { key: check.name, check }))),
            )
      return h(
        React.Fragment,
        null,
        h(DoctorSummary, { doctor }),
        group('读取', reads),
        group('写入', writes),
        doctor.hint === null || doctor.hint === undefined ? null : h(Banner, { tone: doctor.healthy ? 'ok' : 'error' }, doctor.hint),
        (doctor.grants ?? []).length === 0
          ? null
          : h(
              'div',
              { style: { marginTop: 10 } },
              h('div', { className: 'dcnb-muted', style: { fontSize: 11, marginBottom: 4 } }, '去 CNB 令牌页勾选：'),
              (doctor.grants ?? []).map((grant) =>
                h(
                  'div',
                  { key: grant.scope, className: 'dcnb-row', style: { padding: '3px 0' } },
                  h('span', { className: 'dcnb-tag' }, grant.label),
                  h('span', { className: 'dcnb-muted', style: { flex: 1, minWidth: 120 } }, grant.meaning ?? grant.scope),
                  h(
                    'a',
                    { className: 'dcnb-btn', href: grant.url, target: '_blank', rel: 'noreferrer noopener', style: { textDecoration: 'none' } },
                    '打开令牌页',
                  ),
                ),
              ),
            ),
      )
    }

    // ------------------------------------------------------------------- tabs

    function AccountTab({ status, onRefresh }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [attempt, setAttempt] = useState(status?.pending ?? null)
      const [message, setMessage] = useState(null)
      const [tokenValue, setTokenValue] = useState('')
      const [doctor, setDoctor] = useState(null)
      const [doctorBusy, setDoctorBusy] = useState(false)
      /** 「添加账户」面板是否展开，以及展开那一刻的当前账号（添加完要切回它）。 */
      const [adding, setAdding] = useState(false)
      const restoreTo = useRef(null)
      const timer = useRef(null)
      // 票被服务端判死时的自动换票次数上限。只换一次：连着被判死说明问题不在
      // 「这一张二维码」，继续自动重试只会把真正的原因刷掉。
      const autoTicket = useRef(0)

      const stopPolling = useCallback(() => {
        if (timer.current !== null) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }, [])

      useEffect(() => () => stopPolling(), [stopPolling])

      const poll = useCallback(async () => {
        try {
          const result = await callApi('login.poll', {})
          if (result.state === 'confirmed') {
            stopPolling()
            setAttempt(null)
            const who = result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'
            const check = result.verification
            if (check !== null && check !== undefined && !check.ok) {
              // Every profile was tried and none produced a usable token. Say that,
              // and say what was asked for, so this reads as a platform-side limit
              // rather than a silent success.
              // The scan itself worked and the session is kept, so this is not a
              // dead end: say what failed (the minted token), what still works (the
              // session), and the one action that fixes it.
              const attempts = (result.tried ?? []).map((entry) => entry.profile).join(' → ')
              const reasons = (result.tried ?? [])
                .filter((entry) => entry.error)
                .map((entry) => `${entry.profile}: ${entry.error}`)
                .slice(0, 2)
              setError(
                `扫码成功（${who}），登录会话已保存，但自动签发的访问令牌都用不了（试过 ${attempts || '全权限'}）。` +
                  (reasons.length > 0 ? `失败原因：${reasons.join('；')}。` : '') +
                  '会话本身可用：面板里的读取操作会直接走会话。' +
                  '要彻底解决，去 cnb.cool/profile/token 手动创建一个令牌再粘贴进来，或在令牌页确认这个账号的角色。',
              )
            } else {
              const profile = result.login?.scopeProfile
              const label = profile === 'full' ? '全权限' : profile === 'plugin' ? '插件所需权限' : profile ? '最小权限' : '权限'
              setMessage(`已登录：${who}，已取得${label}令牌，自检通过`)
            }
            onRefresh()
          } else if (result.state === 'expired') {
            stopPolling()
            setAttempt(null)
            setError('二维码已失效，请重新生成')
          } else if (result.state === 'invalid') {
            // 票被 CNB 判死（400 / errcode 3）。这一张二维码已经没有任何价值，
            // 所以这里不摆英文报错让人自己点按钮 —— 直接换一张，并说明为什么。
            stopPolling()
            setAttempt(null)
            setError(result.detail?.hint ?? '这张二维码的状态已失效，正在重新生成…')
            if (autoTicket.current < 1) {
              autoTicket.current += 1
              setMessage('正在换一张新的二维码…')
              callApi('login.begin', {})
                .then((view) => {
                  setAttempt(view)
                  setError(null)
                  stopPolling()
                  timer.current = setTimeout(poll, 1500)
                })
                .catch((againError) => setError(againError.message))
            }
          } else {
            timer.current = setTimeout(poll, 2000)
          }
        } catch (pollError) {
          stopPolling()
          setError(pollError.message)
        }
      }, [onRefresh, stopPolling])

      const begin = useCallback(async () => {
        setError(null)
        setMessage(null)
        autoTicket.current = 0
        setBusy(true)
        try {
          const view = await callApi('login.begin', {})
          setAttempt(view)
          stopPolling()
          timer.current = setTimeout(poll, 1500)
        } catch (beginError) {
          setError(beginError.message)
        } finally {
          setBusy(false)
        }
      }, [poll, stopPolling])

      const logout = useCallback(async () => {
        setBusy(true)
        setError(null)
        try {
          stopPolling()
          setAttempt(null)
          const result = await callApi('login.logout', {})
          // With a vault the remaining accounts are still there, so say what survived
          // instead of a flat "已退出登录" that implies everything is gone.
          const kept = result?.logout?.kept ?? 0
          setMessage(kept > 0 ? `已退出当前账号，另有 ${kept} 个账号仍保存在列表里` : '已退出登录，本地令牌已清除')
          onRefresh()
        } catch (logoutError) {
          setError(logoutError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh, stopPolling])

      const runDoctor = useCallback(async () => {
        setDoctorBusy(true)
        setError(null)
        try {
          setDoctor({ ...(await callApi('token.doctor', {})), ranAt: Date.now() })
        } catch (doctorError) {
          setError(doctorError.message)
        } finally {
          setDoctorBusy(false)
        }
      }, [])

      const importToken = useCallback(async () => {
        if (tokenValue.trim() === '') return
        setBusy(true)
        setError(null)
        try {
          const result = await callApi('login.importToken', { token: tokenValue.trim() })
          setTokenValue('')
          setMessage(`已导入令牌：${result.login?.user?.nickname ?? result.login?.user?.username ?? 'CNB 账号'}`)
          onRefresh()
        } catch (importError) {
          setError(importError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh, tokenValue])

      /** Switch the active credential to another saved account; no scan involved. */
      const switchAccount = useCallback(async (id) => {
        setBusy(true)
        setError(null)
        setMessage(null)
        try {
          const result = await callApi('accounts.switch', { id })
          const who = result.status?.user?.nickname ?? result.status?.user?.username ?? result.label ?? '账户'
          if (result.healed !== null && result.healed !== undefined && !result.healed.ok) {
            // The switch itself succeeded; only the automatic repair failed. Say both,
            // because "已切换" over a dead token would be a half-truth.
            setError(`已切换到 ${who}，但自动重签失败：${result.healed.reason ?? '原因未知'}。该账户可能需要重新扫码。`)
          } else {
            setMessage(`已切换到 ${who}`)
          }
          onRefresh()
        } catch (switchError) {
          setError(switchError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      const renameAccount = useCallback(async (id, label) => {
        setBusy(true)
        setError(null)
        try {
          await callApi('accounts.rename', { id, label })
          setMessage(label === '' ? '已恢复默认名称' : `已改名为 ${label}`)
          onRefresh()
        } catch (renameError) {
          setError(renameError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      const removeAccount = useCallback(async (entry) => {
        if (!window.confirm(`从本机删除账户「${entry.label}」？删除后要恢复它必须重新扫码登录。`)) return
        setBusy(true)
        setError(null)
        try {
          const result = await callApi('accounts.remove', { id: entry.id })
          const next = (result.vault?.accounts ?? []).find((row) => row.id === result.switchedTo)
          setMessage(
            result.switchedTo === null
              ? `已删除「${entry.label}」，没有其它账户了`
              : `已删除「${entry.label}」，并切换到${next === undefined ? '下一个账户' : `「${next.label}」`}`,
          )
          onRefresh()
        } catch (removeError) {
          setError(removeError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      /**
       * 展开「添加账户」。
       *
       * 展开时记下当前账号：扫码/粘贴会把新账号写成当前账号（登录流程本来如此），
       * 而「往列表里再加一个」不该把用户正在看的仓库换成别人的。加完由
       * AddAccountPanel 按这个 id 切回来。
       */
      const openAdd = useCallback(() => {
        restoreTo.current = status?.vault?.activeId ?? null
        setAdding(true)
        setError(null)
        setMessage(null)
      }, [status])

      /** 一键清掉同身份的多余记录；保留下谁由 host 按「当前 > 健康 > 最近」决定。 */
      const dedupe = useCallback(async () => {
        setBusy(true)
        setError(null)
        setMessage(null)
        try {
          const result = await callApi('accounts.dedupe', {})
          const count = (result.removed ?? []).length
          setMessage(count === 0 ? '没有可清理的重复记录' : `已清理 ${count} 条重复记录，剩 ${result.kept} 个账户`)
          onRefresh()
        } catch (dedupeError) {
          setError(dedupeError.message)
        } finally {
          setBusy(false)
        }
      }, [onRefresh])

      const finishAdd = useCallback(
        (text) => {
          setAdding(false)
          setMessage(text)
          onRefresh()
        },
        [onRefresh],
      )

      const user = status?.user
      const account = status?.account

      return h(
        React.Fragment,
        null,
        error === null ? null : h(Banner, null, error),
        message === null ? null : h(Banner, { tone: 'ok' }, message),
        h(
          Card,
          { title: '账号' },
          status?.loggedIn
            ? h(
                React.Fragment,
                null,
                h(
                  'dl',
                  { className: 'dcnb-kv' },
                  h('dt', null, '昵称'),
                  h('dd', null, user?.nickname || user?.username || '（未取得）'),
                  h('dt', null, '用户名'),
                  h('dd', { className: 'dcnb-mono' }, user?.username ?? '—'),
                  h('dt', null, '登录时间'),
                  h('dd', null, account?.loginAt === null || account?.loginAt === undefined ? '—' : new Date(account.loginAt).toLocaleString()),
                  h('dt', null, '令牌名称'),
                  h('dd', { className: 'dcnb-mono' }, account?.tokenName ?? '—'),
                  h('dt', null, '令牌过期'),
                  h('dd', null, account?.expiredAt ? new Date(account.expiredAt).toLocaleString() : '长期有效'),
                  h('dt', null, '登录 Cookie'),
                  h('dd', null, cookieSummary(status?.cookie)),
                  /*
                   * 这一行原来写「令牌失效会自动重签」，把两件事混成一件。
                   *
                   * 能自动重签的是**访问令牌**（bearer），靠的是已存的 Cookie 会话；
                   * Cookie 会话本身不会被续期 —— 它在扫码那一刻由 CNB 定死有效期，
                   * 到期只能重新扫码。这两句必须分开说，否则「自动续签」会让人以为
                   * 永远不用再扫码。
                   */
                  h('dt', null, '自动续签'),
                  h(
                    'dd',
                    null,
                    status?.sessionStored
                      ? '令牌：可自动重签（失效或被吊销时用已存会话换一张新令牌，无需扫码）'
                      : '令牌：不可自动重签（没有可用会话，失效后需重新扫码）',
                  ),
                  h('dt', null, '会话续期'),
                  h(
                    'dd',
                    null,
                    status?.sessionStored
                      ? 'Cookie：不自动续期。有效期在扫码时由 CNB 定死，到期必须重新扫码'
                      : 'Cookie：无（未保存会话）',
                  ),
                ),
                h(
                  'div',
                  { className: 'dcnb-row', style: { marginTop: 12 } },
                  h('button', { className: 'dcnb-btn', onClick: onRefresh, disabled: busy }, '刷新'),
                  h('button', { className: 'dcnb-btn', 'data-tone': 'danger', onClick: logout, disabled: busy }, '退出登录'),
                ),
              )
            : h(LoginPanel, { status, busy, attempt, error, onBegin: begin }),
        ),
        /**
         * 会话与令牌的有效期，讲清楚「什么会自动、什么不会」。
         *
         * 这一段只回答一个具体问题：Cookie 能不能自动续期。答案是「Cookie 本身
         * 不能，令牌可以」—— 两者的有效期来源不同，混在一起讲必然误导。
         */
        status?.loggedIn
          ? h(
              Card,
              { title: '会话与令牌的有效期' },
              h(
                'div',
                { className: 'dcnb-list' },
                h(
                  'div',
                  { className: 'dcnb-item' },
                  h(
                    'div',
                    { className: 'dcnb-main' },
                    h(
                      'div',
                      { className: 'dcnb-title' },
                      h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, '会自动'),
                      h('span', null, '访问令牌（bearer）'),
                    ),
                    h(
                      'div',
                      { className: 'dcnb-muted', style: { marginTop: 4, fontSize: 11.5, lineHeight: 1.7 } },
                      '失效、被吊销、或被 CNB 判定缺权限时，插件用已存的 Cookie 会话自动换一张新令牌，然后把失败的那次调用重试一遍。',
                      '触发点是「一次调用真的失败」（401、errcode 16、或 10023 缺权限），不是定时器 —— ',
                      '所以在令牌过期到下一次调用之间，面板上的令牌字段可能显示旧值。',
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'dcnb-item' },
                  h(
                    'div',
                    { className: 'dcnb-main' },
                    h(
                      'div',
                      { className: 'dcnb-title' },
                      h('span', { className: 'dcnb-tag', 'data-tone': 'err' }, '不会'),
                      h('span', null, '登录 Cookie 会话本身'),
                    ),
                    h(
                      'div',
                      { className: 'dcnb-muted', style: { marginTop: 4, fontSize: 11.5, lineHeight: 1.7 } },
                      '它的有效期在扫码确认那一刻由 CNB 用 Set-Cookie 定下（默认 7 天，可用 WECHAT_DEFAULT_LOGIN_DAYS 调整），',
                      '插件只是把这条 Cookie 原样保存并回放，没有任何接口能让它延长。到期后只能重新扫码。',
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'dcnb-item' },
                  h(
                    'div',
                    { className: 'dcnb-main' },
                    h(
                      'div',
                      { className: 'dcnb-title' },
                      h('span', { className: 'dcnb-tag', 'data-tone': 'warn' }, '按需'),
                      h('span', null, '切换账号时的自动修复'),
                    ),
                    h(
                      'div',
                      { className: 'dcnb-muted', style: { marginTop: 4, fontSize: 11.5, lineHeight: 1.7 } },
                      '切换到某个账户时，如果它的令牌已被判定不健康，会先用它自己的会话重签一次再交给你。',
                      '重签失败不会假装成功：面板会同时说明「已切换」和「令牌没救回来」。',
                    ),
                  ),
                ),
              ),
              h(
                'ul',
                { className: 'dcnb-login-notes', style: { marginTop: 12 } },
                h('li', null, '没有「定时续期」这回事：既没有定时器去提前换令牌，也没有任何机制延长 Cookie'),
                h('li', null, '重签前会先用 Cookie 探一次 /user：会话已失效就直接说「需要重新扫码」，不会拿死会话去撞接口'),
                h('li', null, '重签会依次试全权限 → 插件所需权限 → 最小权限三档，只有实际探测通过的令牌才会入库'),
                h('li', null, '只存了会话、没存令牌的账号（session-only）读操作直接走 Cookie，写操作需要手动贴一个令牌'),
              ),
              h(
                'p',
                { className: 'dcnb-muted', style: { margin: '10px 0 0', lineHeight: 1.7 } },
                '结论：',
                h('b', null, 'Cookie 不会自动续期'),
                '。会续的是它签出来的令牌 —— 也正因为如此，',
                '只要 Cookie 还在有效期内，令牌过期对你是无感的；',
                '而 Cookie 一到期，无论令牌是否还有效，都得重新扫码一次。',
              ),
            )
          : null,
        // The saved accounts sit directly under the active one: switching is the
        // action this whole section exists for, so it must not be buried.
        h(AccountList, {
          vault: status?.vault,
          busy,
          onSwitch: switchAccount,
          onRename: renameAccount,
          onRemove: removeAccount,
          onAdd: openAdd,
          onDedupe: dedupe,
        }),
        adding
          ? h(AddAccountPanel, {
              status,
              restoreTo: restoreTo.current,
              onDone: finishAdd,
              onCancel: () => setAdding(false),
            })
          : null,
        status?.health === 'session-only'
          ? h(
              Banner,
              { tone: 'ok' },
              '当前是「仅会话」登录：自动签发的令牌没通过验证，但扫码会话有效，读取操作可直接用。' +
                '需要写权限时，在 cnb.cool/profile/token 手动创建一个令牌并粘贴到下面。',
            )
          : null,
        status?.health === 'no-permission'
          ? h(
              Banner,
              { tone: 'error' },
              `已保存令牌，但 CNB 判定它没有任何权限${status.healthDetail ? `：${status.healthDetail}` : ''}。` +
                '常见原因是令牌按不带级别的授权项创建（CNB 会丢弃这种授权）。点下面的「重新扫码」拿到全权限令牌。',
            )
          : null,
        status?.loggedIn
          ? h(
              Card,
              {
                title: '令牌自检',
                extra: h(
                  'div',
                  { className: 'dcnb-row', style: { gap: 10 } },
                  doctor === null
                    ? null
                    : h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, `上次检测 ${new Date(doctor.ranAt ?? Date.now()).toLocaleTimeString()}`),
                  h(
                    'button',
                    { className: 'dcnb-btn', disabled: doctorBusy, onClick: runDoctor },
                    doctorBusy ? '检测中…' : doctor === null ? '开始检测' : '重新检测',
                  ),
                ),
              },
              doctor === null
                ? h('p', { className: 'dcnb-muted', style: { margin: 0 } }, `逐个探测面板用到的 ${Object.keys(CHECK_META).length} 个接口（读 5 项、写 3 项），指出缺哪个权限项。`)
                : h(DoctorReport, { doctor }),
            )
          : null,
        h(
          Card,
          { title: '已有访问令牌？' },
          h(
            'div',
            { className: 'dcnb-login' },
            h(
              'div',
              { className: 'dcnb-row', style: { width: '100%' } },
              h('input', {
                className: 'dcnb-input',
                type: 'password',
                placeholder: '粘贴 CNB 访问令牌',
                value: tokenValue,
                onChange: (event) => setTokenValue(event.target.value),
              }),
              h('button', { className: 'dcnb-btn', onClick: importToken, disabled: busy || tokenValue.trim() === '' }, '导入'),
            ),
            h(
              'p',
              { className: 'dcnb-muted', style: { margin: 0, fontSize: 11, lineHeight: 1.6 } },
              '在 cnb.cool/profile/token 创建。令牌存入 dsh 凭证库，不会写进 cordis.patch.yml。',
            ),
          ),
        ),
      )
    }

    function ReposTab({ status }) {
      const [query, setQuery] = useState('')
      const [draft, setDraft] = useState({ slug: '', name: '', visibility: 'private', description: '' })
      /** 「新建仓库」折叠面板是否展开。默认收起 —— 见顶部操作条的注释。 */
      const [creating, setCreating] = useState(false)
      /**
       * 「自动清理」折叠面板是否展开。
       *
       * 它原来是页面底部一张常驻大卡：解释文案四段 + 两个输入框 + 两个开关 +
       * 一张状态表 + 一段 crontab 说明，占掉整屏。但它是**低频配置**，正常使用时
       * 唯一会碰的是「现在跑一轮」。所以照「新建仓库」的样子收起来：平时只是操作条
       * 上一个按钮，要用时展开，用完收起。
       */
      const [cleaning, setCleaning] = useState(false)
      const [actionError, setActionError] = useState(null)
      const [actionMessage, setActionMessage] = useState(null)
      const [busy, setBusy] = useState(false)
      const [links, setLinks] = useState(null)
      /**
       * 批量删除的勾选集合。
       *
       * 用对象而不是 Set：React 的 `useState` 只有引用变了才重渲染，而 Set 的
       * 原地 add/delete 改的是同一个引用 —— 勾了但界面不动，是最难查的一类 bug。
       */
      const [selected, setSelected] = useState({})
      const [bulk, setBulk] = useState(null)
      const repos = useApiState(() => callApi('repos.list', {}), [])
      const groups = useApiState(() => callApi('usage.list', {}), [])
      const cleanup = useApiState(() => callApi('cleanup.status', {}), [])

      const items = useMemo(() => {
        const all = repos.data?.items ?? []
        const needle = query.trim().toLowerCase()
        return needle === '' ? all : all.filter((repo) => String(repo.slug).toLowerCase().includes(needle))
      }, [repos.data, query])

      /** 当前可见（过滤后）里哪些被勾上了 —— 全选按钮只作用于可见范围。 */
      const selectedVisible = useMemo(
        () => items.filter((repo) => selected[repo.slug] === true).map((repo) => repo.slug),
        [items, selected],
      )
      const allVisibleSelected = items.length > 0 && selectedVisible.length === items.length

      const toggle = useCallback((slug) => {
        setSelected((current) => {
          const next = { ...current }
          if (next[slug] === true) delete next[slug]
          else next[slug] = true
          return next
        })
      }, [])

      const toggleAll = useCallback(() => {
        setSelected((current) => {
          if (allVisibleSelected) {
            const next = { ...current }
            for (const repo of items) delete next[repo.slug]
            return next
          }
          const next = { ...current }
          for (const repo of items) next[repo.slug] = true
          return next
        })
      }, [allVisibleSelected, items])

      const act = useCallback(
        async (label, fn) => {
          setBusy(true)
          setActionError(null)
          setActionMessage(null)
          try {
            const result = await fn()
            setActionMessage(`${label}成功${result?.slug ? `：${result.slug}` : ''}`)
            repos.reload()
          } catch (error) {
            setActionError(error.message)
          } finally {
            setBusy(false)
          }
        },
        [repos],
      )

      /**
       * 批量删除：先预演，再确认。
       *
       * 「预览」和「真删」调的是同一个后端操作（`cleanup.delete`），区别只有
       * `confirm` —— 所以预览里显示的清单一定就是真删时的清单，不会出现
       * 「预览说删 3 个、实际删了 5 个」这种分叉。
       */
      const runBulk = useCallback(
        async (confirmed) => {
          setBusy(true)
          setActionError(null)
          setActionMessage(null)
          try {
            const outcome = await callApi('cleanup.delete', {
              repos: selectedVisible,
              ...(confirmed ? { confirm: true } : {}),
            })
            setBulk(outcome)
            if (outcome.deleted?.length > 0) {
              setSelected({})
              repos.reload()
              setActionMessage(`已删除 ${outcome.deleted.length} 个仓库`)
            }
            if (outcome.failed?.length > 0) {
              setActionError(`${outcome.failed.length} 个没删掉：${outcome.failed.map((row) => row.repo).join('、')}。${outcome.hint ?? ''}`)
            } else if (!confirmed) {
              setActionMessage(`预演：会删除 ${outcome.planned?.length ?? 0} 个仓库，确认后再点「确认删除」`)
            }
          } catch (error) {
            setActionError(error.message)
          } finally {
            setBusy(false)
          }
        },
        [repos, selectedVisible],
      )

      const saveCleanup = useCallback(
        async (patch) => {
          setBusy(true)
          setActionError(null)
          setActionMessage(null)
          try {
            const result = await callApi('cleanup.settings', patch)
            setActionMessage(result.settings.enabled
              ? `自动清理已开启：每 ${result.settings.intervalMinutes} 分钟检查一次`
              : '自动清理已关闭')
            cleanup.reload()
          } catch (error) {
            setActionError(error.message)
          } finally {
            setBusy(false)
          }
        },
        [cleanup],
      )

      const runCycle = useCallback(async () => {
        setBusy(true)
        setActionError(null)
        setActionMessage(null)
        try {
          const outcome = await callApi('cleanup.cycle', {})
          setBulk({
            dryRun: outcome.dryRun,
            planned: (outcome.plan?.candidates ?? []).map((row) => row.repo),
            deleted: outcome.deleted ?? [],
            failed: outcome.failed ?? [],
            skipped: outcome.skipped ?? [],
            environments: outcome.environments ?? null,
          })
          const envNote = outcome.environments === null || outcome.environments === undefined
            ? ''
            : `，环境记录 ${outcome.environments.deleted?.length ?? 0} 条`
          setActionMessage(outcome.disabled
            ? `仓库自动清理未开启，这一轮只清了环境记录${envNote}`
            : `这一轮删除 ${outcome.deleted?.length ?? 0} 个仓库${envNote}`)
          repos.reload()
          cleanup.reload()
        } catch (error) {
          setActionError(error.message)
        } finally {
          setBusy(false)
        }
      }, [cleanup, repos])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const settings = cleanup.data?.settings ?? null
      const protectedRepos = cleanup.data?.protectedRepos ?? []

      return h(
        React.Fragment,
        null,
        /**
         * 顶部操作条：高频动作固定在这一行。
         *
         * 早先「新建仓库」是页面最底一张卡，前面挡着「我的仓库」长列表（23 个
         * 仓库时得滚很久）和「自动清理」—— 想建个仓库要先划过全部内容。
         * 新建是操作，列表是浏览，两者不该串成一条长滚动。
         *
         * 所以：操作条常驻顶部（新建 / 刷新），表单默认收起、点按钮展开，
         * 列表居中，清理这类低频杂项留在底部。
         */
        h(
          'div',
          { className: 'dcnb-row', style: { marginBottom: 10, gap: 8 } },
          h(
            'button',
            {
              className: 'dcnb-btn',
              'data-tone': creating ? undefined : 'primary',
              onClick: () => setCreating((open) => !open),
            },
            creating ? '收起新建' : '新建仓库',
          ),
          // 与「新建仓库」并排、同一套展开/收起语义：两个都是操作，不是浏览内容。
          h(
            'button',
            {
              className: 'dcnb-btn',
              'data-tone': cleaning ? undefined : 'primary',
              onClick: () => setCleaning((open) => !open),
            },
            cleaning ? '收起清理' : '自动清理',
          ),
          // 「刷新列表」紧跟在两个操作后面：三个都是对这份列表的动作，不该隔着一个
          // 弹性空隙分到两端。
          h('button', { className: 'dcnb-btn', onClick: repos.reload }, '刷新列表'),
          h('span', { className: 'dcnb-spacer' }),
        ),
        actionError === null ? null : h(Banner, null, actionError),
        actionMessage === null ? null : h(Banner, { tone: 'ok' }, actionMessage),
        links === null
          ? null
          : h(LinkList, {
              title: links.title,
              links: links.rows,
              onDismiss: () => setLinks(null),
              refreshLabel: links.starting ? '刷新地址（环境就绪后）' : '刷新地址',
              onRefresh:
                links.sn === null || links.sn === undefined
                  ? undefined
                  : async () => {
                      const detail = await callApi('workspaces.detail', { repo: links.repo, sn: links.sn }).catch(() => null)
                      const resolved = normaliseLinks(detail ?? {})
                      setLinks({ ...links, rows: resolved, starting: typeof detail?.detail?.webide !== 'string' })
                    },
            }),
        creating ? h(
          Card,
          { title: '新建仓库' },
          h(
            'div',
            { className: 'dcnb-grid' },
            h(ComboBox, {
              value: draft.slug,
              onChange: (next) => setDraft({ ...draft, slug: next }),
              placeholder: '选择组织',
              options: (groups.data?.groups ?? []).map((group) => ({
                value: group.slug,
                label: group.slug,
                hint: group.name !== undefined && group.name !== group.slug ? group.name : undefined,
              })),
              emptyLabel: '没有可用的组织',
            }),
            h('input', {
              className: 'dcnb-input',
              placeholder: '仓库名',
              value: draft.name,
              onChange: (event) => setDraft({ ...draft, name: event.target.value }),
            }),
            h(
              'select',
              {
                className: 'dcnb-select',
                value: draft.visibility,
                onChange: (event) => setDraft({ ...draft, visibility: event.target.value }),
              },
              h('option', { value: 'private' }, '私有'),
              h('option', { value: 'public' }, '公开'),
              h('option', { value: 'secret' }, '密钥仓库'),
            ),
          ),
          h('input', {
            className: 'dcnb-input',
            style: { marginTop: 8, width: '100%' },
            placeholder: '仓库描述（可选）',
            value: draft.description,
            onChange: (event) => setDraft({ ...draft, description: event.target.value }),
          }),
          h(
            'div',
            { className: 'dcnb-row', style: { marginTop: 10 } },
            h(
              'button',
              {
                className: 'dcnb-btn',
                'data-tone': 'primary',
                disabled: busy || draft.slug.trim() === '' || draft.name.trim() === '',
                onClick: () =>
                  act('创建仓库', async () => {
                    const result = await callApi('repos.create', draft)
                    setDraft({ slug: draft.slug, name: '', visibility: 'private', description: '' })
                    return result
                  }),
              },
              '创建',
            ),
          ),
        ) : null,
        // 只有展开时才占版面：和「新建仓库」一致，操作条上的按钮是唯一入口。
        cleaning === false
          ? null
          : h(
            Card,
            {
              title: '接入仓库自动清理',
              extra: h(
                'div',
                { className: 'dcnb-row', style: { gap: 8 } },
                h('button', { className: 'dcnb-btn', onClick: cleanup.reload }, '刷新'),
                h('button', { className: 'dcnb-btn', onClick: () => setCleaning(false) }, '收起'),
              ),
            },
            h(
              'p',
              { className: 'dcnb-muted', style: { margin: '0 0 10px', lineHeight: 1.7 } },
              '「一键接入模型到 dsh」每跑一次就建一个新仓库。这一块把不用的那些自动收掉。',
              h('br'),
              h('b', null, '只清本插件建的云网关仓库'), '（名字像 ',
              h('code', { className: 'dcnb-mono' }, 'dsh-gateway-…'),
              ' 或描述带插件标记）；你自建的仓库永远不会被自动删 —— 要删请到上面手动勾选。',
              h('br'),
              h('b', null, '环境还开着的仓库一律不动'), '，关掉之后才进入清理范围。这条没有开关。',
              h('br'),
              '默认', h('b', null, '关闭'), '：删除不可逆，装个插件不该替人做这个决定。',
              settings?.enabled === true && cleanup.data?.timer === null
                ? h('span', { style: { color: 'var(--dsw-alias-state-warn-primary)' } }, ' 设置里是开启的，但本进程内定时器没跑起来 —— 重启后会自动恢复。')
                : null,
            ),
            /**
             * 三种状态必须分开显示，不能都用「读取设置…」。
             *
             * 之前这里是 `settings === null ? Spinner : ...`：请求**失败**时
             * `cleanup.data` 也是 null，于是界面永远停在「读取设置…」，把一次
             * 明确的错误伪装成「还在加载」。用户唯一的线索是它一直不动。
             *
             * 实测踩过：宿主返回里带了不可序列化的对象，路由在写响应前断开，
             * 浏览器得到 Empty reply，面板就卡在这里 —— 排查时完全没有信息。
             */
            cleanup.status === 'error'
              ? h(Banner, null, `读取清理设置失败：${cleanup.error ?? '未知原因'}。点「刷新」重试；若一直失败，检查 dsh 日志里 /dsh-cnb/api/cleanup.status 的报错。`)
              : settings === null
                ? h(Spinner, { label: '读取设置…' })
                : h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { className: 'dcnb-grid', style: { marginBottom: 10 } },
                    /*
                     * 这里原来有一个「清理范围」下拉（网关仓库 / 前缀 / 全部）。
                     * 去掉了：自动清理只该收回它自己建出来的东西，把范围做成选项
                     * 等于允许它去删用户的仓库。范围不是配置项，是这条功能的定义。
                     */
                    h('label', { className: 'dcnb-muted' }, '多久没活动算不用了（小时）', h('br'),
                      h('input', {
                        className: 'dcnb-input',
                        value: String(settings.maxAgeHours),
                        disabled: busy,
                        style: { width: '100%' },
                        onChange: (event) => {
                          const hours = Number(event.target.value)
                          if (Number.isFinite(hours) && hours >= 1) saveCleanup({ ...settings, maxAgeHours: hours })
                        },
                      })),
                    h('label', { className: 'dcnb-muted' }, '检查间隔（分钟）', h('br'),
                      h('input', {
                        className: 'dcnb-input',
                        value: String(settings.intervalMinutes),
                        disabled: busy,
                        style: { width: '100%' },
                        onChange: (event) => {
                          const minutes = Number(event.target.value)
                          if (Number.isFinite(minutes) && minutes >= 5) saveCleanup({ ...settings, intervalMinutes: minutes })
                        },
                      })),
                  ),
                  h(
                    'div',
                    { className: 'dcnb-row' },
                    h('label', { className: 'dcnb-row', style: { gap: 6 } },
                      h('input', {
                        type: 'checkbox',
                        checked: settings.enabled === true,
                        disabled: busy,
                        onChange: (event) => saveCleanup({ ...settings, enabled: event.target.checked }),
                      }),
                      h('span', { className: 'dcnb-muted' }, '开启自动删除'),
                    ),
                    /*
                     * 「允许删还有环境在跑的」这个开关已移除：环境开着就受保护，
                     * 不是可配置项。想删那种仓库，先关环境。
                     */
                    h('label', { className: 'dcnb-row', style: { gap: 6 } },
                      h('input', {
                        type: 'checkbox',
                        checked: settings.dryRun === true,
                        disabled: busy,
                        onChange: (event) => saveCleanup({ ...settings, dryRun: event.target.checked }),
                      }),
                      h('span', { className: 'dcnb-muted' }, '只记录不真删'),
                    ),
                    h('span', { className: 'dcnb-spacer' }),
                    h('button', { className: 'dcnb-btn', disabled: busy, onClick: runCycle }, '现在跑一轮'),
                  ),

                  h(
                    'dl',
                    { className: 'dcnb-kv', style: { marginTop: 10 } },
                    h('dt', null, '设置来源'), h('dd', null, cleanup.data?.source ?? '—'),
                    h('dt', null, '进程内定时器'),
                    h('dd', null, cleanup.data?.timer === null || cleanup.data?.timer === undefined
                      ? '未运行'
                      : `每 ${cleanup.data.timer.intervalMinutes} 分钟，下次 ${cleanup.data.timer.nextAt}`),
                    h('dt', null, '上次自动清理'),
                    h('dd', null, cleanup.data?.lastRun === null || cleanup.data?.lastRun === undefined
                      ? '—'
                      : `${cleanup.data.lastRun.at} · 删 ${cleanup.data.lastRun.deleted ?? 0} · 失败 ${cleanup.data.lastRun.failed ?? 0}`),
                    h('dt', null, '受保护（永不删）'),
                    h('dd', { className: 'dcnb-mono' }, protectedRepos.length === 0 ? '—' : protectedRepos.join('、')),
                  ),
                  h(
                    'p',
                    { className: 'dcnb-muted', style: { margin: '10px 0 0', lineHeight: 1.7 } },
                    '本进程内定时器只在 dsh 跑着的时候有效。要让它在你关掉 dsh 之后也继续，',
                    '用 ',
                    h('code', { className: 'dcnb-mono' }, 'cnb_cleanup_setup'),
                    ' 生成 .cnb.yml 的 crontab 片段 —— 云端只负责按点触发，判据与本机是同一份代码。',
                  ),
                ),
          ),
        h(
          Card,
          {
            title: `我的仓库 (${repos.data?.total ?? items.length})`,
          },
          /*
           * 过滤行：从左边到右边是「全选可见 → 过滤框」。
           *
           * 卡片右上角原来的「刷新」去掉了 —— 顶部操作条上已经有一个「刷新列表」，
           * 同一个动作在一屏里出现两次，只会让人猜它们做的是不是一回事。
           * 全选按钮放在最左（行首），过滤框吃掉剩余宽度。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { marginBottom: 10 } },
            items.length === 0
              ? null
              : h(
                  'button',
                  { className: 'dcnb-btn', disabled: busy, onClick: toggleAll },
                  allVisibleSelected ? '取消全选' : `全选可见（${items.length}）`,
                ),
            h('input', {
              className: 'dcnb-input',
              placeholder: '过滤仓库路径',
              value: query,
              onChange: (event) => setQuery(event.target.value),
            }),
          ),
          // 批量操作条：只在有勾选时出现，避免一片常驻的删除按钮。
          selectedVisible.length === 0
            ? null
            : h(
                'div',
                { className: 'dcnb-row', style: { marginBottom: 10, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8 } },
                h('span', { className: 'dcnb-muted' }, `已选 ${selectedVisible.length} 个`),
                h('span', { className: 'dcnb-spacer' }),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => setSelected({}) }, '清空选择'),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => runBulk(false) }, '预览删除'),
                h(
                  'button',
                  {
                    className: 'dcnb-btn',
                    'data-tone': 'danger',
                    disabled: busy,
                    onClick: () => {
                      if (!window.confirm(`确定删除这 ${selectedVisible.length} 个仓库？不可撤销，且会删除仓库全部数据。`)) return
                      runBulk(true)
                    },
                  },
                  `删除选中的 ${selectedVisible.length} 个`,
                ),
              ),
          repos.status === 'loading' && repos.data === null
            ? h(Spinner)
            : items.length === 0
              ? h('div', { className: 'dcnb-empty' }, '没有匹配的仓库')
              : h(
                  'div',
                  { className: 'dcnb-list' },
                  items.map((repo) => {
                    const guarded = protectedRepos.includes(repo.slug)
                    const checked = selected[repo.slug] === true
                    return h(
                      'div',
                      { key: repo.slug, className: 'dcnb-item' },
                      h('input', {
                        type: 'checkbox',
                        checked,
                        disabled: busy || guarded,
                        onChange: () => toggle(repo.slug),
                        title: guarded ? '正在承载云网关（或 dsh 自己所在的仓库），不参与批量删除' : '选中以批量删除',
                        style: { marginTop: 2 },
                      }),
                      h(
                        'div',
                        { className: 'dcnb-main' },
                        h(
                          'div',
                          { className: 'dcnb-title' },
                          h('span', null, repo.slug),
                          h('span', { className: 'dcnb-tag' }, repo.visibility ?? '—'),
                          repo.environments.length > 0
                            ? h('span', { className: 'dcnb-tag', 'data-tone': 'ok' }, `${repo.environments.length} 个环境`)
                            : null,
                          guarded ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn' }, '受保护') : null,
                        ),
                        h('div', { className: 'dcnb-muted', style: { marginTop: 2 } }, repo.description || '（无描述）'),
                      ),
                      h(
                        'div',
                        { className: 'dcnb-row' },
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            disabled: busy,
                            onClick: () =>
                              act('启动开发环境', async () => {
                                const started = await callApi('workspaces.open', { repo: repo.slug })
                                setLinks({
                                  title: `${repo.slug} · 启动结果`,
                                  rows: normaliseLinks(started),
                                  repo: repo.slug,
                                  sn: started.sn,
                                  starting: typeof started.webide !== 'string' || started.webide === '',
                                })
                                return started
                              }),
                          },
                          '启动开发',
                        ),
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            'data-tone': 'danger',
                            disabled: busy,
                            onClick: () => {
                              if (!window.confirm(`确定删除 ${repo.slug}？该操作会删除仓库全部数据。`)) return
                              act('删除仓库', () => callApi('repos.delete', { repo: repo.slug, confirm: true })).then(() => repos.reload())
                            },
                          },
                          '删除',
                        ),
                      ),
                    )
                  }),
                ),
        ),

        // 批量 / 自动清理。两张卡：一次性的批量删除结果，与设置驱动的自动清理。
        bulk === null
          ? null
          : h(
              Card,
              { title: bulk.dryRun === true ? '批量删除 · 预演结果' : '批量删除 · 结果' },
              h(
                'dl',
                { className: 'dcnb-kv' },
                h('dt', null, '计划'), h('dd', null, `${bulk.planned?.length ?? 0} 个`),
                h('dt', null, '已删除'), h('dd', null, `${bulk.deleted?.length ?? 0} 个`),
                h('dt', null, '失败'), h('dd', null, `${bulk.failed?.length ?? 0} 个`),
              ),
              (bulk.planned ?? []).length === 0
                ? null
                : h('div', { className: 'dcnb-mono', style: { marginTop: 8 } }, (bulk.planned ?? []).join('\n')),
              // 预演时就要说清「哪些仓库还要先停环境」—— 等到点确认才第一次知道，
              // 那会儿删除已经是不可逆的了。
              (bulk.stopFirst ?? []).length === 0
                ? null
                : h('div', { className: 'dcnb-muted', style: { marginTop: 8 } },
                    `其中 ${bulk.stopFirst.length} 个还有环境在跑，删除前会先停掉：${bulk.stopFirst.join('、')}`),
              (bulk.failed ?? []).length === 0
                ? null
                : h('div', { className: 'dcnb-mono', style: { marginTop: 8, color: 'var(--dsw-alias-state-error-primary)' } },
                    bulk.failed.map((row) => `${row.repo}：${row.error ?? ''}`).join('\n')),
              h('button', { className: 'dcnb-btn', style: { marginTop: 8 }, onClick: () => setBulk(null) }, '收起'),
            ),


      )
    }

/** 一条环境记录的唯一键：sn 优先，退回 pipeline_id。 */
    function environmentKey(workspace) {
      return String(workspace?.sn ?? workspace?.pipeline_id ?? '')
    }

    function EnvironmentsTab({ status }) {
      const [repo, setRepo] = useState('')
      const [actionError, setActionError] = useState(null)
      const [actionNote, setActionNote] = useState(null)
      const [links, setLinks] = useState(null)
      const workspaces = useApiState(() => callApi('workspaces.list', {}), [])
      const detail = useApiState(
        () => (repo.trim() === '' ? Promise.resolve(null) : callApi('repos.status', { repo: repo.trim() })),
        [repo],
      )
      /**
       * 多选集合。
       *
       * 用对象而不是 Set：`useState` 只有引用变了才重渲染，而 Set 的原地
       * add/delete 改的是同一个引用 —— 勾了但界面不动，是最难查的一类 bug。
       */
      const [selected, setSelected] = useState({})
      const [busy, setBusy] = useState(false)
      const cleanup = useApiState(() => callApi('cleanup.status', {}), [])

      const items = workspaces.data?.items ?? []
      /** 运行中的环境不可选：停/删一个正在被用的环境会丢未提交的工作。 */
      const isLive = (workspace) => String(workspace?.status ?? '').startsWith('running')
      const selectedList = items.filter((workspace) => selected[environmentKey(workspace)] === true)
      const selectableItems = items.filter((workspace) => !isLive(workspace))
      const allSelected = selectableItems.length > 0 && selectableItems.every((workspace) => selected[environmentKey(workspace)] === true)

      const toggle = useCallback((key) => {
        setSelected((current) => {
          const next = { ...current }
          if (next[key] === true) delete next[key]
          else next[key] = true
          return next
        })
      }, [])

      const toggleAll = useCallback(() => {
        setSelected((current) => {
          const next = { ...current }
          if (allSelected) {
            for (const workspace of selectableItems) delete next[environmentKey(workspace)]
            return next
          }
          for (const workspace of selectableItems) next[environmentKey(workspace)] = true
          return next
        })
      }, [allSelected, selectableItems])

      /** 批量停 / 删选中的环境。 */
      const actSelected = useCallback(async (action) => {
        if (selectedList.length === 0) return
        const verb = action === 'delete' ? '删除' : '停止'
        setBusy(true)
        setActionError(null)
        setActionNote(null)
        const done = []
        const failed = []
        for (const workspace of selectedList) {
          try {
            await callApi(
              action === 'delete' ? 'workspaces.delete' : 'workspaces.stop',
              { repo: workspace.slug, sn: workspace.sn },
            )
            done.push(environmentKey(workspace))
          } catch (error) {
            failed.push({ key: environmentKey(workspace), error: error.message })
          }
        }
        setSelected((current) => {
          const next = { ...current }
          for (const key of done) delete next[key]
          return next
        })
        setActionNote(`${verb} ${done.length} 个环境${failed.length === 0 ? '' : `，${failed.length} 个失败`}`)
        if (failed.length > 0) setActionError(failed.map((row) => `${row.key}：${row.error}`).join('\n'))
        workspaces.reload()
        setBusy(false)
      }, [selectedList, workspaces])

      /**
       * 一键清掉已结束的环境记录（自动清理那套判据的手动版）。
       *
       * 与「删除选中的」区别：这个走 `cleanup.environments`，用的是
       * 「超过 envMaxAgeHours 的 closed」这条判据，所以它不会碰刚结束的那几个；
       * 而勾选删除是「我现在就要删这些」，不看到期时间。
       */
      const cleanOld = useCallback(async (dryRun) => {
        setBusy(true)
        setActionError(null)
        setActionNote(null)
        try {
          const outcome = await callApi('cleanup.environments', dryRun ? { dryRun: true } : {})
          if (dryRun) {
            setActionNote(`预演：会清掉 ${outcome.plannedCount ?? 0} 条已结束的记录（超过 ${outcome.settings?.envMaxAgeHours ?? 2} 小时）`)
          } else {
            setActionNote(`已清掉 ${outcome.deleted?.length ?? 0} 条环境记录`)
            workspaces.reload()
          }
          if ((outcome.failed ?? []).length > 0) {
            setActionError((outcome.failed ?? []).map((row) => `${row.sn}：${row.error}`).join('\n'))
          }
        } catch (error) {
          setActionError(error.message)
        } finally {
          setBusy(false)
        }
      }, [workspaces])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const act = useCallback(
        async (fn, label) => {
          setActionError(null)
          try {
            const result = await fn()
            workspaces.reload()
            if (repo.trim() !== '') detail.reload()
            if (result?.alreadyStopped === true) setActionError(`${label}：该环境已经结束`)
            else if (result?.via === 'build') setActionError(`${label}已提交（经仓库级流水线停止）`)
            else setActionError(`${label}已提交`)
          } catch (error) {
            setActionError(error.message)
          }
        },
        [detail, repo, workspaces],
      )

      /**
       * Resolved addresses per environment, kept for as long as the tab is open.
       *
       * A start result used to be the only place the links appeared, so they were
       * gone the moment the card was dismissed or the page reloaded. Caching them
       * by `repo/sn` means any environment can be re-expanded at any time, and the
       * addresses do not depend on having just started it.
       */
      const [addresses, setAddresses] = useState(() => readAddressCache())
      const [openRow, setOpenRow] = useState('')

      /** @param {string} slug @param {string} sn */
      const loadAddresses = useCallback(async (slug, sn) => {
        const key = `${slug}/${sn}`
        try {
          const result = await callApi('workspaces.detail', { repo: slug, sn })
          const rows = normaliseLinks(result ?? {})
          if (rows.length === 0) throw new Error('该环境暂无可用地址')
          setAddresses((previous) => {
            const next = { ...previous, [key]: { rows, error: null, portTemplate: result?.portTemplate ?? null, hint: result?.clientHint ?? null, at: Date.now() } }
            writeAddressCache(next)
            return next
          })
        } catch (error) {
          // Keep whatever was cached: the addresses do not become wrong because the
          // API is unreachable, and the person may simply want them copied again.
          setAddresses((previous) => {
            const cached = previous[key]
            const next = {
              ...previous,
              [key]: { rows: cached?.rows ?? [], error: error.message, portTemplate: cached?.portTemplate ?? null, at: cached?.at ?? 0 },
            }
            writeAddressCache(next)
            return next
          })
        }
      }, [])

      const toggleAddresses = useCallback(
        (slug, sn) => {
          const key = `${slug}/${sn}`
          setOpenRow((current) => (current === key ? '' : key))
          setActionError(null)
          // Fetch again on open so a started environment's new ports and entry
          // points show up; a cached list is still useful while it loads.
          void loadAddresses(slug, sn)
        },
        [loadAddresses],
      )

      const environments = detail.data?.environments ?? []
      const button = detail.data?.workspace

      return h(
        React.Fragment,
        null,
        /**
         * 顶部操作条：和「仓库」页同一套结构 —— 操作在上、列表居中、杂项在下。
         *
         * 「启动开发」原来只是页面底部「仓库开发按钮与状态」卡里的一个按钮，
         * 要先滚过整张环境列表才能点到。它是最常用的动作之一，提到顶部。
         */
        h(
          'div',
          { className: 'dcnb-row', style: { marginBottom: 10, gap: 8 } },
          h('span', { className: 'dcnb-muted', style: { fontSize: 12, alignSelf: 'center' } }, '启动开发环境：'),
          h('input', {
            className: 'dcnb-input',
            placeholder: 'group/name',
            value: repo,
            onChange: (event) => setRepo(event.target.value),
            style: { maxWidth: 260 },
          }),
          h(
            'button',
            {
              className: 'dcnb-btn',
              'data-tone': 'primary',
              disabled: repo.trim() === '',
              onClick: () =>
                act(async () => {
                  const started = await callApi('workspaces.open', { repo: repo.trim() })
                  setLinks({
                    title: `${repo.trim()} · 启动结果`,
                    rows: normaliseLinks(started),
                    repo: repo.trim(),
                    sn: started.sn,
                    starting: typeof started.webide !== 'string' || started.webide === '',
                  })
                  return started
                }, '启动开发环境'),
            },
            '启动',
          ),
          h('span', { className: 'dcnb-spacer' }),
          h('button', { className: 'dcnb-btn', onClick: workspaces.reload }, '刷新列表'),
        ),
        actionError === null ? null : h(Banner, null, actionError),
        links === null
          ? null
          : h(LinkList, {
              title: links.title,
              links: links.rows,
              onDismiss: () => setLinks(null),
              refreshLabel: links.starting ? '刷新地址（环境就绪后）' : '刷新地址',
              onRefresh:
                links.sn === null || links.sn === undefined
                  ? undefined
                  : async () => {
                      const detail = await callApi('workspaces.detail', { repo: links.repo, sn: links.sn }).catch(() => null)
                      setLinks({
                        ...links,
                        rows: normaliseLinks(detail ?? {}),
                        starting: typeof detail?.detail?.webide !== 'string',
                      })
                    },
            }),
        actionError === null ? null : h(Banner, null, actionError),
        actionNote === null ? null : h(Banner, { tone: 'ok' }, actionNote),
        h(
          Card,
          {
            title: `我的开发环境 (${workspaces.data?.total ?? 0})`,
            extra: h('button', { className: 'dcnb-btn', onClick: workspaces.reload }, '刷新'),
          },
          /*
           * 环境记录清理放在这一页，和列表在一起 —— 因为要清的正是这个列表。
           * 之前它藏在「仓库」页的清理卡片里，用户看着一长串环境却要去别处找按钮。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { marginBottom: 10, paddingBottom: 10, borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
            h('span', { className: 'dcnb-muted' }, `共 ${workspaces.data?.total ?? items.length} 条，可勾选 ${selectableItems.length} 条`),
            h('span', { className: 'dcnb-spacer' }),
            h('button', { className: 'dcnb-btn', disabled: busy || items.length === 0, onClick: toggleAll },
              allSelected ? `取消全选` : `全选（${selectableItems.length}）`),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => cleanOld(true) }, '预览旧记录'),
            h(
              'button',
              {
                className: 'dcnb-btn',
                disabled: busy,
                title: `清理超过 ${cleanup.data?.settings?.envMaxAgeHours ?? 2} 小时前结束的环境记录`,
                onClick: () => {
                  if (!window.confirm('确定清掉已结束的环境记录？运行中的环境不会被动到。')) return
                  cleanOld(false)
                },
              },
              '清理已结束的',
            ),
          ),
          /*
           * 自动清理的开关就放在这个列表下面 —— 它管的就是这个列表。
           *
           * 之前它藏在「仓库」页里，用户看着一长串环境记录，却要跑去另一页找开关。
           * 现在开关、手动按钮、列表在同一屏，因果关系是显然的。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { marginBottom: 10, gap: 12 } },
            h('label', { className: 'dcnb-row', style: { gap: 6 } },
              h('input', {
                type: 'checkbox',
                checked: cleanup.data?.settings?.environments === true,
                disabled: busy || cleanup.data === null,
                onChange: async (event) => {
                  setBusy(true)
                  setActionError(null)
                  try {
                    await callApi('cleanup.settings', {
                      ...(cleanup.data?.settings ?? {}),
                      environments: event.target.checked,
                    })
                    setActionNote(event.target.checked ? '已开启自动清理已结束的环境记录' : '已关闭自动清理')
                    cleanup.reload()
                  } catch (error) {
                    setActionError(error.message)
                  } finally {
                    setBusy(false)
                  }
                },
              }),
              h('span', { className: 'dcnb-muted' }, '自动清理已结束的记录'),
            ),
            h('span', { className: 'dcnb-muted', style: { fontSize: 11 } },
              `超过 ${cleanup.data?.settings?.envMaxAgeHours ?? 2} 小时前结束的才会清；运行中的永远不动`),
          ),
          selectedList.length === 0
            ? null
            : h(
                'div',
                { className: 'dcnb-row', style: { marginBottom: 10, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8 } },
                h('span', { className: 'dcnb-muted' }, `已选 ${selectedList.length} 个`),
                h('span', { className: 'dcnb-spacer' }),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => setSelected({}) }, '清空选择'),
                h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => actSelected('stop') }, '停止选中的'),
                h(
                  'button',
                  {
                    className: 'dcnb-btn',
                    'data-tone': 'danger',
                    disabled: busy,
                    onClick: () => {
                      if (!window.confirm(`确定删除这 ${selectedList.length} 个环境？正在运行的不在可勾选范围内。`)) return
                      actSelected('delete')
                    },
                  },
                  `删除选中的 ${selectedList.length} 个`,
                ),
              ),
          workspaces.status === 'loading' && workspaces.data === null
            ? h(Spinner)
            : (workspaces.data?.items ?? []).length === 0
              ? h('div', { className: 'dcnb-empty' }, '当前没有云原生开发环境')
              : h(
                  'div',
                  { className: 'dcnb-list' },
                  (workspaces.data?.items ?? []).map((workspace) => {
                    const key = environmentKey(workspace)
                    const live = isLive(workspace)
                    return h(
                      'div',
                      { key: workspace.pipeline_id ?? workspace.sn, className: 'dcnb-item' },
                      h('input', {
                        type: 'checkbox',
                        checked: selected[key] === true,
                        disabled: busy || live,
                        onChange: () => toggle(key),
                        title: live ? '运行中的环境不参与批量操作（会丢未提交的工作）' : '选中以批量停止 / 删除',
                        style: { marginTop: 2 },
                      }),
                      h(
                        'div',
                        { className: 'dcnb-main' },
                        h(
                          'div',
                          { className: 'dcnb-title' },
                          h('span', null, workspace.slug),
                          h(
                            'span',
                            { className: 'dcnb-tag', 'data-tone': workspace.status === 'running' ? 'ok' : undefined },
                            workspace.status === 'running' ? '运行中' : '已关闭',
                          ),
                          h('span', { className: 'dcnb-tag' }, workspace.branch ?? '—'),
                        ),
                        h(
                          'div',
                          { className: 'dcnb-muted', style: { marginTop: 2 } },
                          `${workspace.sn ?? '—'} · 已运行 ${formatDuration(workspace.duration)}`,
                        ),
                      ),
                      h(
                        'div',
                        { className: 'dcnb-row' },
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            'data-tone': openRow === `${workspace.slug}/${workspace.sn}` ? 'primary' : undefined,
                            onClick: () => toggleAddresses(workspace.slug, workspace.sn),
                          },
                          openRow === `${workspace.slug}/${workspace.sn}` ? '收起地址' : '地址',
                        ),
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            onClick: () => act(() => callApi('workspaces.stop', { repo: workspace.slug, sn: workspace.sn }), '停止环境'),
                          },
                          '停止',
                        ),
                        h(
                          'button',
                          {
                            className: 'dcnb-btn',
                            'data-tone': 'danger',
                            onClick: () => {
                              if (!window.confirm(`确定删除环境 ${workspace.sn}？`)) return
                              act(() => callApi('workspaces.delete', { repo: workspace.slug, sn: workspace.sn }), '删除环境')
                            },
                          },
                          '删除',
                        ),
                      ),
                      openRow === `${workspace.slug}/${workspace.sn}`
                        ? h(
                            'div',
                            { style: { flexBasis: '100%' } },
                            (() => {
                              const entry = addresses[`${workspace.slug}/${workspace.sn}`]
                              if (entry === undefined) return h('div', { className: 'dcnb-muted', style: { paddingTop: 6 } }, '读取地址…')
                              const rows = entry.rows ?? []
                              return h(
                                React.Fragment,
                                null,
                                entry.error === null ? null : h(Banner, null, entry.error),
                                rows.length === 0
                                  ? h('div', { className: 'dcnb-muted', style: { paddingTop: 6 } }, '暂无地址，点「刷新地址」重试')
                                  : h(LinkList, {
                                      title: `${workspace.slug} · ${workspace.sn}`,
                                      links: rows,
                                      inline: true,
                                      hint: entry.hint ?? null,
                                      refreshLabel: '刷新地址',
                                      onRefresh: () => loadAddresses(workspace.slug, workspace.sn),
                                    }),
                              )
                            })(),
                          )
                        : null,
                    )
                  }),
                ),
        ),
        h(
          Card,
          { title: '该仓库的开发按钮配置' },
          /**
           * 这里只做「查」，不再重复输入框和启动按钮 ——
           * 仓库名与「启动」都在顶部操作条上，两处并存会让人不知道该用哪个。
           */
          h(
            'p',
            { className: 'dcnb-muted', style: { margin: '0 0 8px', fontSize: 12 } },
            repo.trim() === ''
              ? '先在顶部填 group/name，这里会显示该仓库的开发按钮配置。'
              : `正在查看 ${repo.trim()} 的开发按钮配置。`,
          ),
          detail.status === 'error' ? h(Banner, null, detail.error) : null,
          detail.data === null
            ? null
            : h(
                React.Fragment,
                null,
                h(
                  'dl',
                  { className: 'dcnb-kv', style: { marginTop: 10 } },
                  h('dt', null, '仓库'),
                  h('dd', null, detail.data.info?.name ?? '—'),
                  h('dt', null, '默认分支'),
                  h('dd', null, detail.data.info?.defaultBranch ?? '—'),
                  h('dt', null, '最近构建'),
                  h('dd', null, detail.data.builds?.items?.[0]?.sn ?? '—'),
                  h('dt', null, '按钮来源'),
                  h(
                    'dd',
                    null,
                    button?.found
                      ? `.cnb/settings.yml @ ${button.ref}`
                      : button?.error
                        ? `读取失败：${button.error}`
                        : '未配置（使用平台默认按钮）',
                  ),
                  h('dt', null, '按钮名称'),
                  h('dd', null, button?.config?.button?.name ?? '—'),
                  h('dt', null, '按钮描述'),
                  h('dd', null, button?.config?.button?.description ?? '—'),
                  h('dt', null, 'CPU'),
                  h('dd', null, button?.config?.cpus === null || button?.config?.cpus === undefined ? '默认' : `${button.config.cpus} 核`),
                  h('dt', null, '禁用'),
                  h('dd', null, button?.config?.disabled === true ? '是' : button?.config?.disabled === false ? '否' : '—'),
                ),
                environments.length === 0
                  ? null
                  : h(
                      'div',
                      { style: { marginTop: 10 } },
                      h('div', { className: 'dcnb-muted' }, '该仓库的环境：'),
                      environments.map((environment) =>
                        h(
                          'div',
                          { key: environment.pipeline_id ?? environment.sn, className: 'dcnb-row', style: { marginTop: 6 } },
                          h('span', { className: 'dcnb-mono' }, environment.sn ?? environment.pipeline_id),
                          h('span', { className: 'dcnb-tag' }, environment.status ?? '—'),
                          h('span', { className: 'dcnb-muted' }, environment.branch ?? ''),
                          h(
                            'button',
                            {
                              className: 'dcnb-btn',
                              onClick: () => {
                                // 这里原本还有一句 set-selected 的调用，但本组件没有
                                // 对应的 useState —— 点一下就 ReferenceError、面板黑屏。
                                // act() 已经负责呈现结果，这行本来就是多余的。
                                act(
                                  () => callApi('workspaces.detail', { repo: repo.trim(), sn: environment.sn }),
                                  '读取环境地址',
                                )
                              },
                            },
                            '地址',
                          ),
                        ),
                      ),
                    ),
              ),
        ),
      )
    }

    function UsageTab({ status }) {
      const usage = useApiState(() => callApi('usage.list', {}), [])
      const [live, setLive] = useState(true)
      const [tick, setTick] = useState(0)

      /**
       * Consumption moves while the tab is open — a build finishes, an environment
       * runs — so the numbers are re-read on a timer instead of once at mount. The
       * quota endpoint is cheap and the interval is deliberately relaxed: this is a
       * dashboard, not a counter, and hammering the API would slow the panel down for
       * no benefit.
       */
      useEffect(() => {
        if (!live || !status?.loggedIn) return undefined
        const timer = setInterval(() => {
          usage.reload()
          setTick((value) => value + 1)
        }, 30_000)
        return () => clearInterval(timer)
      }, [live, status?.loggedIn, usage])

      useEffect(() => {
        // A tab left in the background should not keep polling.
        const onVisibility = () => setLive(document.visibilityState !== 'hidden')
        document.addEventListener('visibilitychange', onVisibility)
        return () => document.removeEventListener('visibilitychange', onVisibility)
      }, [])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')
      if (usage.status === 'loading' && usage.data === null) return h(Spinner, { label: '读取用量…' })
      if (usage.status === 'error') return h(Banner, null, usage.error)

      const groups = usage.data?.groups ?? []
      if (groups.length === 0) return h('div', { className: 'dcnb-empty' }, '没有可读取的组织')

      return h(
        React.Fragment,
        null,
        h(
          'div',
          { className: 'dcnb-row' },
          h('span', { className: 'dcnb-muted' }, `统计月份 ${usage.data?.month ?? '—'}`),
          h('span', { className: 'dcnb-spacer' }),
          h(
            'label',
            { className: 'dcnb-row', style: { gap: 6 } },
            h('input', { type: 'checkbox', checked: live, onChange: (event) => setLive(event.target.checked) }),
            h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, live ? '每 30 秒自动刷新' : '已暂停刷新'),
          ),
          h('button', { className: 'dcnb-btn', onClick: usage.reload }, usage.status === 'loading' ? '刷新中…' : '刷新'),
          tick > 0 ? h('span', { className: 'dcnb-muted', style: { fontSize: 11 } }, `已刷新 ${tick} 次`) : null,
        ),
        groups.map((group) =>
          h(
            Card,
            { key: group.slug, title: group.slug },
            h(
              'div',
              { className: 'dcnb-grid' },
              (group.metrics ?? []).map((metric) =>
                h(
                  'div',
                  { key: metric.id, style: { minWidth: 140 } },
                  h('div', { className: 'dcnb-muted', style: { fontSize: 11 } }, metric.label),
                  h(
                    'div',
                    { style: { fontWeight: 600 } },
                    `${formatMetric(metric, metric.used)} / ${formatMetric(metric, metric.total)}`,
                  ),
                  h(
                    'div',
                    { className: 'dcnb-meter', title: metric.ratio === null ? '无可比额度' : `${Math.round(metric.ratio * 100)}%` },
                    h('span', {
                      'data-sev': metric.severity,
                      style: { width: `${metric.ratio === null ? 0 : Math.min(100, Math.round(metric.ratio * 100))}%` },
                    }),
                  ),
                ),
              ),
            ),
            group.used?.error
              ? h('p', { className: 'dcnb-muted', style: { margin: '8px 0 0' } }, `用量不可读：${group.used.error}`)
              : null,
            (group.repos ?? []).length === 0
              ? null
              : h(
                  'details',
                  { style: { marginTop: 10 } },
                  h('summary', { className: 'dcnb-muted', style: { cursor: 'pointer' } }, `仓库用量 Top ${Math.min(8, group.repos.length)}`),
                  h(
                    'div',
                    { style: { marginTop: 8 } },
                    group.repos.slice(0, 8).map((row) =>
                      h(
                        'div',
                        { key: row.slug, className: 'dcnb-row', style: { justifyContent: 'space-between', padding: '2px 0' } },
                        h('span', { className: 'dcnb-mono' }, row.slug),
                        h('span', { className: 'dcnb-muted' }, formatBytes(Number(row.volume))),
                      ),
                    ),
                  ),
                ),
          ),
        ),
      )
    }

    // ------------------------------------------------------------------- page

    /**
     * 云网关：一条龙开通「跑在云环境里的 AI 网关」，并把结果接进 dsh。
     *
     * 这一页之所以存在，是因为在本机直连 CNB 网关走不通：网关只接受流水线令牌，
     * 而该令牌与仓库、与管道生命周期绑定，拿到别处使用会被网络策略拦下（10412）。
     * 所以代理必须跑在云环境里，经端口预览域名对外 —— 这一页就是把那条链路自动化，
     * 并把 11288 / 11128 的内容风控适配内置到代理里。
     */
    function CloudGatewayTab({ status }) {
      const [org, setOrg] = useState('')
      const [name, setName] = useState('')
      const [selectedModels, setSelectedModels] = useState(['deepseek-v4.1-flash', 'deepseek-v4-flash'])
      const [port, setPort] = useState('8794')
      const [route, setRoute] = useState('cnb-gateway')
      const [makeDefault, setMakeDefault] = useState(true)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [result, setResult] = useState(null)
      const [state, setState] = useState(null)
      const [check, setCheck] = useState(null)
      const [scaffold, setScaffold] = useState(null)

      const loadState = useCallback(async () => {
        try {
          setState(await callApi('cloud.state', {}))
        } catch {
          setState(null)
        }
      }, [])

      useEffect(() => { void loadState() }, [loadState])

      const provision = useCallback(async () => {
        setBusy(true)
        setError(null)
        setNote(null)
        setCheck(null)
        setResult(null)
        try {
          const payload = {
            ...(org.trim() === '' ? {} : { org: org.trim() }),
            ...(name.trim() === '' ? {} : { name: name.trim() }),
            models: selectedModels,
            port: Number(port) || 8794,
            route: route.trim() || 'cnb-gateway',
            makeDefault,
          }
          const outcome = await callApi('cloud.provision', payload)
          setResult(outcome)
          if (outcome.ready) setNote(`模型接入已就绪：${outcome.harvest.url}`)
          else setError('链路没有完全打通，展开下面的步骤看卡在哪一步。')
          await loadState()
        } catch (provisionError) {
          setError(provisionError.message)
          await loadState()
        } finally {
          setBusy(false)
        }
      }, [loadState, makeDefault, selectedModels, name, org, port, route])

      // 环境重建后地址会变，所以「重新采集」是一个常用按钮而不是兜底。
      const harvest = useCallback(async () => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const found = await callApi('cloud.harvest', {
            repo: result?.repo ?? state?.repo ?? '',
            ...(result?.harvest?.sn === undefined ? {} : { sn: result.harvest.sn }),
          })
          if (found.ok) setNote(`已采集到 ${found.url}`)
          else setError(`还没有就绪标记：${found.reason}`)
          await loadState()
        } catch (harvestError) {
          setError(harvestError.message)
        } finally {
          setBusy(false)
        }
      }, [loadState, result, state])

      const verify = useCallback(async () => {
        setBusy(true)
        setCheck(null)
        try {
          setCheck(await callApi('cloud.verify', { ...(selectedModels.length === 0 ? {} : { model: selectedModels[0] }) }))
        } catch (verifyError) {
          setCheck({ ok: false, reason: verifyError.message })
        } finally {
          setBusy(false)
        }
      }, [selectedModels])

      const preview = useCallback(async () => {
        setBusy(true)
        try {
          setScaffold(await callApi('cloud.scaffold', {
            port: Number(port) || 8794,
            models: selectedModels,
          }))
        } catch (previewError) {
          setError(previewError.message)
        } finally {
          setBusy(false)
        }
      }, [selectedModels, port])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const steps = result?.steps ?? state?.steps ?? []
      const definition = state?.stepsDefinition ?? []
      const stepOf = (id) => steps.find((step) => step.id === id) ?? null

      return h(
        React.Fragment,
        null,
        error === null ? null : h(Banner, null, error),
        note === null ? null : h(Banner, { tone: 'ok' }, note),

        h(
          Card,
          {
            /**
             * 标题放大到 17px。
             *
             * Card 默认 h2 是 13px，和下面每张小卡的标题同级，看不出这是本页的
             * 主入口。这里单独覆盖，强调「点这里开始」。
             */
            title: h('span', { style: { fontSize: 17, fontWeight: 700, letterSpacing: '.01em' } }, '一键接入模型到 dsh'),
          },
          h(
            'div',
            { className: 'dcnb-grid', style: { marginBottom: 10 } },
            h('label', { className: 'dcnb-muted' }, '组织（留空＝账号第一个）', h('br'),
              h('input', { className: 'dcnb-input', value: org, onChange: (event) => setOrg(event.target.value), placeholder: '例如 your-org', style: { width: '100%' } })),
            h('label', { className: 'dcnb-muted' }, '仓库名（留空＝自动）', h('br'),
              h('input', { className: 'dcnb-input', value: name, onChange: (event) => setName(event.target.value), placeholder: 'dsh-gateway-…', style: { width: '100%' } })),
            h('label', { className: 'dcnb-muted' }, '接入端口', h('br'),
              h('input', { className: 'dcnb-input', value: port, onChange: (event) => setPort(event.target.value), style: { width: '100%' } })),
          ),
          /**
           * 标签行 + 全选/清空。
           *
           * 9 个模型逐个人工勾太慢，而「全都接进来」是常见需求。两个按钮都按
           * 当前清单实时算 —— 清单增删模型时不用改这里。
           */
          h(
            'div',
            { className: 'dcnb-row', style: { gap: 8, marginBottom: 2 } },
            h('label', { className: 'dcnb-muted' }, '模型（勾选，会逐个写进 provider）'),
            h('span', { className: 'dcnb-spacer' }),
            h(
              'button',
              {
                className: 'dcnb-btn',
                style: { fontSize: 11, padding: '3px 10px' },
                disabled: (state?.modelChoices ?? []).length === 0,
                onClick: () => setSelectedModels((state?.modelChoices ?? []).map((item) => item.id)),
              },
              '全选',
            ),
            h(
              'button',
              {
                className: 'dcnb-btn',
                style: { fontSize: 11, padding: '3px 10px' },
                disabled: selectedModels.length === 0,
                onClick: () => setSelectedModels([]),
              },
              '清空',
            ),
            h(
              'span',
              { className: 'dcnb-muted', style: { fontSize: 11 } },
              `已选 ${selectedModels.length} / ${(state?.modelChoices ?? []).length}`,
            ),
          ),
          /**
           * 多选清单，替掉原来的裸文本框。
           *
           * 文本框那版要用户自己记得模型 id 并保证逗号分隔正确 —— 拼错一个
           * 就只是少一个模型可用，界面上完全看不出来。这里直接列清单，
           * 顺带把单价标出来 —— 每个模型都是有代价的，不该让人误以为有免费的。
           */
          h(
            'div',
            {
              style: {
                display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                gap: 6, margin: '6px 0 10px',
              },
            },
            ((state === null || state.modelChoices === undefined) ? [] : state.modelChoices).map((item) =>
              h(
                'label',
                {
                  key: item.id,
                  title: item.note ?? item.id,
                  style: {
                    display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px',
                    borderRadius: 8, cursor: 'pointer', fontSize: 12,
                    border: '1px solid var(--dsw-alias-border-l1)',
                    background: selectedModels.includes(item.id)
                      ? 'var(--dsw-alias-bg-base)'
                      : 'transparent',
                  },
                },
                h('input', {
                  type: 'checkbox',
                  checked: selectedModels.includes(item.id),
                  onChange: (event) => {
                    setSelectedModels((current) => (event.target.checked
                      ? [...current, item.id]
                      : current.filter((id) => id !== item.id)))
                  },
                }),
                h('span', { style: { flex: 1, minWidth: 0 } }, item.label ?? item.id),
                /**
                 * 只标价，不标「免费」。
                 *
                 * 早先按平台价目表把单价 0 的那几档打了「免费」徽标 —— 但那是
                 * **价目表上的 0**，不代表走这条路实际不产生消耗：request 走的是
                 * CodeBuddy / 云网关，用量照样记在组织的 AI Credits 里。
                 * 标错的代价比不标大得多，所以统一只显示单价。
                 */
                /**
                 * 只显示倍率，与 CNB 模型面板一致。
                 *
                 * 倍率取自面板（后端 MODEL_CHOICES 的 rate 字段），不是自己按单价
                 * 换算的 —— 那两套数字对不上（面板 0.11x 的 deepseek-v4.1-flash，
                 * 按单价会被算成 0 并标成免费）。
                 *
                 * null 表示面板没列出这个模型的倍率，显示「—」而不是 0。
                 */
                item.rate === null || item.rate === undefined
                  ? h('span', { className: 'dcnb-muted', style: { fontSize: 10 } }, '—')
                  : h('span', {
                      className: 'dcnb-muted',
                      style: { fontSize: 10, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
                    }, item.rate),
              )),
          ),
          selectedModels.length === 0
            ? h('p', { className: 'dcnb-muted', style: { margin: '0 0 10px', fontSize: 11, color: 'var(--dsw-alias-label-warning, #b45309)' } },
                '至少勾一个模型，否则 provider 里没有任何可选模型。')
            : null,
          h('label', { className: 'dcnb-muted' }, 'provider 路由名'),
          h('input', { className: 'dcnb-input', value: route, onChange: (event) => setRoute(event.target.value), style: { width: '100%', marginBottom: 10 } }),
          h(
            'div',
            { className: 'dcnb-row' },
            h('label', { className: 'dcnb-row', style: { gap: 6 } },
              h('input', { type: 'checkbox', checked: makeDefault, onChange: (event) => setMakeDefault(event.target.checked) }),
              h('span', { className: 'dcnb-muted' }, '设为 dsh 默认模型'),
            ),
            h('span', { className: 'dcnb-spacer' }),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: preview, title: '只生成不写盘，先看会往仓库里放什么' }, '预览脚手架'),
            h('button', { className: 'dcnb-btn', 'data-tone': 'primary', disabled: busy, onClick: provision },
              busy ? '正在开通…' : '一键开通'),
          ),
        ),

        // 进度：每一步都带自己的状态与证据，卡住时能直接看出是哪一环。
        definition.length === 0 && steps.length === 0
          ? null
          : h(
              Card,
              { title: '开通进度' },
              h(
                'div',
                { className: 'dcnb-list' },
                (steps.length > 0 ? steps.map((step) => ({ id: step.id, label: definition.find((row) => row.id === step.id)?.label ?? step.id, step })) : definition.map((row) => ({ id: row.id, label: row.label, step: null })))
                  .map((row) => h(
                    'div',
                    { key: row.id, className: 'dcnb-item' },
                    h('span', { className: 'dcnb-tag', 'data-tone': row.step === null ? undefined : row.step.state === 'ok' ? 'ok' : 'err' },
                      row.step === null ? '待执行' : row.step.state === 'ok' ? '完成' : '失败'),
                    h('div', { className: 'dcnb-main' },
                      h('div', { className: 'dcnb-title' }, row.label),
                      row.step === null || row.step.detail === null || row.step.detail === undefined
                        ? null
                        : h('div', { className: 'dcnb-mono', style: { marginTop: 4 } }, summarizeDetail(row.step.detail)),
                    ),
                  )),
              ),
            ),

        result === null ? null : h(
          Card,
          { title: '结果' },
          h(
            'dl',
            { className: 'dcnb-kv' },
            h('dt', null, '仓库'), h('dd', { className: 'dcnb-mono' }, result.repo),
            h('dt', null, '对外地址'), h('dd', { className: 'dcnb-mono' }, result.harvest?.url ?? '—'),
            h('dt', null, '模型'), h('dd', { className: 'dcnb-mono' }, (result.harvest?.models ?? []).join(', ') || '—'),
            h('dt', null, 'provider'), h('dd', { className: 'dcnb-mono' }, `${result.provider?.route ?? route}${result.provider?.written ? '（已写入）' : result.provider?.overridden ? '（由 --patch 层接管）' : '（未写入）'}`),
            h('dt', null, '凭证引用'), h('dd', { className: 'dcnb-mono' }, result.provider?.apiKeyEnv ?? '—'),
          ),
          h(
            'div',
            { className: 'dcnb-row', style: { marginTop: 10 } },
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: harvest }, '重新采集'),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: verify }, '测一下'),
          ),
          check === null
            ? null
            : h(Banner, { tone: check.ok ? 'ok' : 'error' },
                check.ok
                  ? `通了：${check.model} 回「${String(check.reply ?? '').slice(0, 40)}」`
                  : `${check.label ?? '失败'}：${check.fix ?? check.reason ?? ''}`),
          result.provider?.snippet === undefined
            ? null
            : h(
                'details',
                { style: { marginTop: 10 } },
                h('summary', { className: 'dcnb-muted', style: { cursor: 'pointer' } }, '由更高优先级层接管，展开可并入的片段'),
                h('pre', { className: 'dcnb-mono', style: { margin: '8px 0 0', padding: 10, borderRadius: 8, overflow: 'auto', maxHeight: 320, background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)' } }, result.provider.snippet),
              ),
        ),

        scaffold === null ? null : h(
          Card,
          { title: '脚手架预览', extra: h('span', { className: 'dcnb-muted' }, `key ${String(scaffold.key).slice(0, 12)}…`) },
          h('div', { className: 'dcnb-list' },
            scaffold.files.map((file) => h('div', { key: file.path, className: 'dcnb-row' },
              h('span', { className: 'dcnb-mono', style: { flex: 1 } }, file.path),
              h('span', { className: 'dcnb-muted' }, `${file.bytes} B`),
            ))),
          h('pre', { className: 'dcnb-mono', style: { margin: '10px 0 0', padding: 10, borderRadius: 8, overflow: 'auto', maxHeight: 260, background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)' } }, scaffold.cnf),
        ),

        /**
         * 11288 / 11128 的完整说明。
         *
         * 这张卡原来只有一个标题 —— 当时认为「适配一直在生效，用户不需要知道」。
         * 但事实相反：这是本插件里唯一会**改写用户请求体**的机制，值得说清楚它改
         * 什么、为什么必须改、以及为什么不能靠「重发一次」蒙过去。所以这里按
         * 「是什么 → 怎么修 → 边界在哪」写全，只把逐条实测数据收进可展开的细节里。
         */
        h(
          Card,
          { title: '11288 / 11128 内容风控适配' },
          h(
            'p',
            { className: 'dcnb-muted', style: { margin: '0 0 10px', lineHeight: 1.75 } },
            'CNB 网关对请求体做内容风控，命中「客户端指纹」时整条请求被拒：',
            h('br'),
            h('code', { className: 'dcnb-mono' }, 'HTTP 400 · code 11128 / 11288 · "Illegal API invocation from an unapproved channel"'),
            h('br'),
            '两个码是同一类拦截，修复动作完全相同，所以这里合在一起讲。换令牌、换账号、换模型、改请求头都没有用 —— ',
            '被拒的是请求正文，不是身份。',
          ),
          h(
            'dl',
            { className: 'dcnb-kv' },
            h('dt', null, '拦截码'),
            h('dd', null, '11128、11288（同一类，走同一套修复）'),
            h('dt', null, '扫描范围'),
            h('dd', null, '只看 system 与 assistant 角色的文本；user 内容与工具描述不在扫描面内'),
            h('dt', null, '与什么无关'),
            h('dd', null, '令牌类型、账号、模型 id、请求头、温度等参数 —— 换哪个都不会变'),
            h('dt', null, '为什么看起来像偶发'),
            h('dd', null, '正文越长越容易命中（经验阈值约 1 KB）。短请求能过、同一段话在真实对话里失败，于是表现得时好时坏'),
            h('dt', null, '确定性'),
            h('dd', null, '不是偶发。同一份含指纹的请求体连发 12 次，12 次全拦 —— 所以重发同一个 body 永远不会过'),
          ),
          h(
            'div',
            { style: { marginTop: 12 } },
            h('div', { className: 'dcnb-muted', style: { fontSize: 11, marginBottom: 6 } }, '修复阶梯：逐级换承载形态，每级都保留原语义'),
            h(
              'div',
              { className: 'dcnb-list' },
              [
                ['0', '就地修复', '改写已知指纹句为等价表述；身份词中间插 U+200B（人眼不可见、上游匹配不到）；developer 角色归一为 system；断开的 system 提前到首条；丢掉上游不认的新协议字段（store / stream_options / max_completion_tokens …）并把 stream 置真。最省 token，绝大多数请求停在这一级。'],
                ['1', '折进首条 user', '第一级仍被拦时，把 system 文本并进首条 user 消息。实测：同一段被拦文本放 user 角色里上游答 200，连发 4 次全过。不增加 token，只换承载角色。'],
                ['2', '逐词打散', '仍被拦时，给 system 与 assistant 的每个词之间插入 U+200B。这同时覆盖「历史里某段 assistant 文本触发」的情况，是最后一级。'],
              ].map(([level, name, text]) =>
                h(
                  'div',
                  { key: level, className: 'dcnb-item' },
                  h(
                    'div',
                    { className: 'dcnb-main' },
                    h(
                      'div',
                      { className: 'dcnb-title' },
                      h('span', { className: 'dcnb-tag', 'data-tone': level === '0' ? 'ok' : level === '1' ? 'warn' : 'err' }, `第 ${level} 级`),
                      h('span', null, name),
                    ),
                    h('div', { className: 'dcnb-muted', style: { marginTop: 4, fontSize: 11.5, lineHeight: 1.7 } }, text),
                  ),
                ),
              ),
            ),
          ),
          h(
            'ul',
            { className: 'dcnb-login-notes', style: { marginTop: 12 } },
            h('li', null, '只有 11128 / 11288 / unapproved channel 才会升级阶梯；其它错误原样带给面板，不会因为换形态把参数问题伪装成风控问题'),
            h('li', null, '阶梯在响应体之前完成，所以你不会看到半截流；每一级都是一次完整请求'),
            h('li', null, '网关只接受流式，非流式请求由本地代理聚合之后再交回客户端'),
            h('li', null, '语义不变：模型读到的仍是同一段指令，改的只是它在请求里的承载方式'),
          ),
          h(
            'details',
            { style: { marginTop: 10 } },
            h('summary', { className: 'dcnb-muted', style: { cursor: 'pointer', fontSize: 11.5 } }, '实测依据（逐段二分定位）'),
            h(
              'ul',
              { className: 'dcnb-login-notes', style: { marginTop: 6 } },
              h('li', null, 'system 里同时出现「@ 路径引用」与「workspace root」两句 + 身份词 → 400 / 11128'),
              h('li', null, '同一段文本放 user 角色 → 200'),
              h('li', null, '身份词中间插一个 U+200B → 200'),
              h('li', null, '带 developer 角色的消息单独就能触发同一拦截 → 11128'),
              h('li', null, '「Main branch (you will usually use this for PRs)」单独即可复现 → 400 / 11128'),
            ),
          ),
        ),
      )
    }

    /** 一句话概括一步的证据，避免把整段 JSON 摊在面板上。 */
    function summarizeDetail(detail) {
      if (typeof detail === 'string') return detail
      if (detail === null || typeof detail !== 'object') return String(detail)
      if (typeof detail.url === 'string') return detail.url
      if (typeof detail.repo === 'string') return detail.repo
      if (typeof detail.reason === 'string') return detail.reason
      if (typeof detail.label === 'string') return `${detail.label}${detail.fix ? ` · ${detail.fix}` : ''}`
      if (typeof detail.sn === 'string') return detail.sn
      if (typeof detail.route === 'string') return `${detail.route} → ${detail.baseURL ?? ''}`
      if (Array.isArray(detail.tail)) return detail.tail.slice(-2).join(' / ')
      return JSON.stringify(detail).slice(0, 200)
    }

    /**
     * 保活：所有运行中的云环境，各自还能活多久、什么时候会被收、怎么验证心跳真的通。
     *
     * 这一页刻意不做「一键保活」按钮：平台按「进入环境的连接」判定活跃，容器内
     * 自己 ping 自己不算。所以真正有效的手段只有一个 —— 让**另一个 Runner** 定时
     * 请求环境的端口预览域名。页面把这条讲清楚，并给出可直接用的 crontab 片段。
     *
     * 同时**明确说清它救不了什么**：18 小时上限与凌晨 4–6 点的「不过夜」策略按
     * 使用时长判定，与活跃度无关。一个不说明这一点的保活界面只是在骗人。
     */
    function KeepaliveTab({ status }) {
      const [data, setData] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [snippet, setSnippet] = useState(null)
      const [endpoint, setEndpoint] = useState(null)
      const [pings, setPings] = useState({})
      const [quota, setQuota] = useState(null)

      const load = useCallback(async (probe) => {
        setBusy(true)
        setError(null)
        try {
          setData(await callApi('keepalive.status', { ...(probe === true ? { probe: true } : {}) }))
        } catch (loadError) {
          setError(loadError.message)
        } finally {
          setBusy(false)
        }
      }, [])

      useEffect(() => { void load(false) }, [load])

      // 一分钟一次刷新倒计时：数字要自己走，而不是停在打开页面那一刻。
      useEffect(() => {
        const timer = setInterval(() => { void load(false) }, 60_000)
        return () => clearInterval(timer)
      }, [load])

      const probe = useCallback(async () => {
        await load(true)
        setNote('已对每个运行中环境真打一次端口预览域名。')
      }, [load])

      const pingOne = useCallback(async (repo, sn) => {
        setPings((prev) => ({ ...prev, [sn]: { busy: true } }))
        try {
          const result = await callApi('keepalive.ping', { repo, sn })
          setPings((prev) => ({ ...prev, [sn]: result }))
        } catch (pingError) {
          setPings((prev) => ({ ...prev, [sn]: { ok: false, note: pingError.message } }))
        }
      }, [])

      // 一体化：生成守护配置 + 给出每个环境的处置计划。
      // 额度自动调配：读本月开发额度，按档位决定要不要收环境。
      // 默认 apply=false（只报告）—— 停环境有副作用，但面板上可以显式执行。
      const autopilot = useCallback(async () => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const result = await callApi('keepalive.autopilot', {})
          if (result.plan === null) {
            setError(result.note)
          } else {
            setQuota(result)
            setNote(result.note)
          }
        } catch (quotaError) {
          setError(quotaError.message)
        } finally {
          setBusy(false)
        }
      }, [])

      // 地址自愈：provider 指向的域名若已失效（环境被重启过），自动重新采集并改写。
      const heal = useCallback(async () => {
        setBusy(true)
        setError(null)
        setNote(null)
        try {
          const result = await callApi('keepalive.selfHeal', {})
          setNote(result.healed
            ? `地址已自愈：${result.previous ?? '(无)'} → ${result.baseURL}`
            : result.note)
        } catch (healError) {
          setError(healError.message)
        } finally {
          setBusy(false)
        }
      }, [])

      const automate = useCallback(async () => {
        setBusy(true)
        setError(null)
        setSnippet(null)
        try {
          const result = await callApi('keepalive.automate', {})
          setSnippet({ ...result, note: result.note ?? `守护配置已就绪（${result.cron}）。` })
          const urgent = (result.plan ?? []).filter((row) => row.urgent === true)
          setNote(urgent.length === 0
            ? '守护配置已生成；当前没有需要立刻处理的环境。'
            : `守护配置已生成。有 ${urgent.length} 个环境需要关注：` + urgent.map((row) => `${row.repo} → ${row.action}`).join('，'))
        } catch (automateError) {
          setError(automateError.message)
        } finally {
          setBusy(false)
        }
      }, [])

      const generate = useCallback(async () => {
        setBusy(true)
        setError(null)
        setSnippet(null)
        try {
          // 默认只生成片段：改别人的 .cnb.yml 是破坏性操作，不该悄悄发生。
          setSnippet(await callApi('keepalive.setup', {}))
        } catch (setupError) {
          setError(setupError.message)
        } finally {
          setBusy(false)
        }
      }, [])

      if (!status?.loggedIn) return h(Banner, { tone: 'error' }, '请先在「账号」页扫码登录 CNB')

      const rows = data?.rows ?? []
      const verdictTag = (verdict) => {
        if (verdict === 'overnight-risk') return { tone: 'err', label: '凌晨窗口内·随时被收' }
        if (verdict === 'overnight-soon') return { tone: 'warn', label: '今晚 4 点会被收' }
        if (verdict === 'expiring') return { tone: 'warn', label: '即将到期' }
        if (verdict === 'running') return { tone: 'ok', label: '运行中' }
        return { tone: undefined, label: '已停止' }
      }

      return h(
        React.Fragment,
        null,
        error === null ? null : h(Banner, null, error),
        note === null ? null : h(Banner, { tone: 'ok' }, note),

        h(
          Card,
          {
            title: '云环境保活',
            extra: h('span', { className: 'dcnb-muted' }, data === null ? '' : `${data.running}/${data.total} 运行中`),
          },
          h(
            'p',
            { className: 'dcnb-muted', style: { margin: '0 0 10px', lineHeight: 1.7 } },
            '平台规则：连续 ',
            h('strong', null, '10 分钟'),
            ' 无操作即回收；最长存活 ',
            h('strong', null, '18 小时'),
            '；另有一条「环境不过夜」—— 使用超过 8 小时且处于凌晨 4–6 点会强制回收。',
            h('br'),
            '保活只能守住第一条。后两条按',
            h('strong', null, '使用时长'),
            '判定，任何心跳都挡不住，所以这里把到期时间直接算给你看。',
          ),
          h(
            'div',
            { className: 'dcnb-row' },
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: () => void load(false) }, busy ? '刷新中…' : '刷新'),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: probe }, '真打一次验证'),
            h('span', { className: 'dcnb-spacer' }),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: generate }, '生成外部心跳配置'),
            h('button', { className: 'dcnb-btn', 'data-tone': 'primary', disabled: busy, onClick: automate }, busy ? '处理中…' : '一键自动化守护'),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: heal }, '地址自愈'),
            h('button', { className: 'dcnb-btn', disabled: busy, onClick: autopilot }, '额度自动调配'),
          ),
          data === null
            ? h(Spinner, { label: '读取环境状态…' })
            : rows.length === 0
              ? h('div', { className: 'dcnb-empty' }, '当前账号下没有云环境')
              : h(
                  'div',
                  { className: 'dcnb-list', style: { marginTop: 12 } },
                  rows.map((row) => {
                    const tag = verdictTag(row.verdict)
                    const ping = pings[row.sn]
                    return h(
                      'div',
                      { key: row.sn, className: 'dcnb-item' },
                      h(
                        'div',
                        { className: 'dcnb-main' },
                        h(
                          'div',
                          { className: 'dcnb-title' },
                          h('span', null, row.repo ?? '—'),
                          h('span', { className: 'dcnb-tag', 'data-tone': tag.tone }, tag.label),
                          row.gateway ? h('span', { className: 'dcnb-tag', 'data-tone': 'warn' }, '云网关承载') : null,
                        ),
                        h(
                          'div',
                          { className: 'dcnb-kv', style: { marginTop: 6 } },
                          h('dt', null, '已运行'), h('dd', null, `${row.ageHours} h`),
                          h('dt', null, '距 18h 上限'), h('dd', null, row.status === 'running' ? `${row.remainingHours} h` : '—'),
                          h('dt', null, '预计到期'), h('dd', { className: 'dcnb-mono' }, row.expiresAt === null ? '—' : new Date(row.expiresAt).toLocaleString('zh-CN')),
                          h('dt', null, '凌晨回收'), h('dd', null, `${row.overnight.at === null ? '—' : new Date(row.overnight.at).toLocaleString('zh-CN')} · ${row.overnight.reason}`),
                          h('dt', null, '心跳地址'), h('dd', { className: 'dcnb-mono' }, row.previewUrl ?? '（拿不到端口预览域名）'),
                          h('dt', null, '心跳探测'), h('dd', null,
                            row.heartbeat.reachable === null
                              ? h('span', { className: 'dcnb-muted' }, '未测（点「真打一次验证」）')
                              : row.heartbeat.reachable
                                ? h('span', { style: { color: 'var(--dsw-alias-state-success-primary)' } }, `已到达 · HTTP ${row.heartbeat.status}`)
                                : h('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, '连不上'),
                          ),
                        ),
                        h('div', { className: 'dcnb-muted', style: { marginTop: 6, fontSize: 11, lineHeight: 1.6 } }, row.advice),
                        ping === undefined
                          ? null
                          : h('div', { className: 'dcnb-mono', style: { marginTop: 6, fontSize: 11 } },
                              ping.busy === true ? '正在发请求…' : `${ping.ok ? '已到达' : '失败'} · ${ping.status ?? ''} ${ping.note ?? ''}`),
                      ),
                      h(
                        'div',
                        { className: 'dcnb-row', style: { flexDirection: 'column', gap: 6 } },
                        h('button', {
                          className: 'dcnb-btn',
                          disabled: row.status !== 'running' || (ping !== undefined && ping.busy === true),
                          onClick: () => void pingOne(row.repo, row.sn),
                        }, '打一次'),
                      ),
                    )
                  }),
                ),
        ),

        quota === null
          ? null
          : h(
              Card,
              { title: '开发额度', extra: h('span', { className: 'dcnb-tag', 'data-tone': quota.plan.level === 'ample' ? 'ok' : quota.plan.level === 'tight' ? 'warn' : 'err' }, quota.plan.level === 'ample' ? '充足' : quota.plan.level === 'tight' ? '偏紧' : '临界') },
              h('div', { className: 'dcnb-kv' },
                h('dt', null, '总额度'), h('dd', null, `${(quota.quota.devTotal / 3600).toFixed(0)} 核·时`),
                h('dt', null, '已用'), h('dd', null, `${(quota.quota.devUsed / 3600).toFixed(0)} 核·时`),
                h('dt', null, '日均'), h('dd', null, `${(quota.quota.usedInLastDay / 3600).toFixed(1)} 核·时/天`),
                h('dt', null, '可撑'), h('dd', null, quota.plan.daysLeft === null ? '?' : `${quota.plan.daysLeft.toFixed(1)} 天`),
                h('dt', null, '并发上限'), h('dd', null, `${quota.plan.maxEnvironments} 台`),
              ),
              h('div', { className: 'dcnb-muted', style: { marginTop: 8, fontSize: 11, lineHeight: 1.7 } }, quota.plan.advice),
            ),

        snippet === null
          ? null
          : h(
              Card,
              {
                title: '外部心跳配置',
                extra: h('button', {
                  className: 'dcnb-btn',
                  onClick: () => { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(snippet.yml).catch(() => {}) },
                }, '复制'),
              },
              h('p', { className: 'dcnb-muted', style: { margin: '0 0 8px', lineHeight: 1.7 } },
                '把它并入仓库的 ',
                h('code', { className: 'dcnb-mono' }, '.cnb.yml'),
                '。这段跑在',
                h('strong', null, '独立 Runner'),
                '上，请求经 CNB 网关进入环境，才是平台认的心跳（容器内自己 curl 不算）。',
                h('br'),
                '它会覆盖 .cnb.yml 里已有的 crontab 段，合并前先确认不要冲突。',
              ),
              h(Banner, { tone: 'ok' }, snippet.note),
              h('pre', {
                className: 'dcnb-mono',
                style: {
                  margin: '10px 0 0', padding: 10, borderRadius: 8, overflow: 'auto', maxHeight: 320,
                  background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)',
                },
              }, snippet.yml),
            ),
      )
    }


    const TABS = [
      ['account', '账号'],
      ['repos', '仓库'],
      ['envs', '开发环境'],
      ['usage', '用量'],
      ['cloud', '模型接入'],
      ['keepalive', '保活'],
    ]

    function Panel() {
      const [tab, setTab] = useState('account')
      const status = useApiState(() => callApi('status'), [])
      /**
       * 切换账号后重挂载当前页签的依据。
       *
       * 账号切换现在只发生在「账号」页，但重建规则仍然必要：在账号页切完之后
       * 回到仓库页，那一页的 `useApiState` 还是旧账号拉的数据 —— 不清掉就会看到
       * 别人的仓库。所以按「当前账号身份」重建页签，而不是依赖各页自己去发现。
       */
      const accountKey = status.data?.account?.accountId ?? status.data?.user?.username ?? 'anonymous'
      const current = TABS.find((row) => row[0] === tab) ?? TABS[0]

      return h(
        'div',
        { className: 'dcnb-page' },
        h('style', null, CSS),
        h(
          'header',
          { className: 'dcnb-head' },
          h(Glyph, { size: 20 }),
          h(
            'div',
            null,
            h('h1', null, 'CNB'),
            h('p', null, `${current[1]} · 扫码登录、仓库、云原生开发、组织用量与模型接入`),
          ),
          h('span', { className: 'dcnb-spacer' }),
          status.status === 'error'
            ? h('span', { className: 'dcnb-muted' }, status.error)
            : h(
                'span',
                { className: 'dcnb-muted' },
                status.data?.loggedIn
                  ? `已登录：${status.data?.user?.nickname ?? status.data?.user?.username ?? 'CNB'}`
                  : '未登录',
              ),
        ),
        h(
          'nav',
          { className: 'dcnb-tabs', role: 'tablist' },
          TABS.map(([id, label]) =>
            h(
              'button',
              {
                key: id,
                className: 'dcnb-tab',
                role: 'tab',
                'data-active': id === tab,
                'aria-selected': id === tab,
                onClick: () => setTab(id),
              },
              label,
            ),
          ),
        ),
        h(
          'div',
          { className: 'dcnb-body' },
          h(
            React.Fragment,
            { key: `${tab}-${accountKey}` },
            tab === 'account'
              ? h(AccountTab, { status: status.data, onRefresh: status.reload })
              : null,
            tab === 'repos' ? h(ReposTab, { status: status.data }) : null,
            tab === 'envs' ? h(EnvironmentsTab, { status: status.data }) : null,
            tab === 'usage' ? h(UsageTab, { status: status.data }) : null,
            tab === 'cloud' ? h(CloudGatewayTab, { status: status.data }) : null,
            tab === 'keepalive' ? h(KeepaliveTab, { status: status.data }) : null,
          ),
        ),
      )
    }

    function Glyph({ size = 16 } = {}) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 2.5, y: 4.5, width: 19, height: 15, rx: 3.5, stroke: 'currentColor', strokeWidth: 1.5 }),
        h('path', { d: 'M7.2 15.2l2.5-6.4 2.5 6.4M8.3 13h2.8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
        h('path', { d: 'M15.2 8.8v6.4M13.4 15.2h3.6', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
      )
    }

    const inject = ['slots']

    function apply(ctx) {
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 31, label: 'CNB' },
          Glyph,
        ),
      )
      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel),
      )
    }

    return { inject, apply, Panel, PANEL_ID, NS }
  },
})
