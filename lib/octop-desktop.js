import { randomUUID } from 'node:crypto'
import { CnbError } from './cnb-client.js'

// Keep the Octop bearer on the DSH server. Stream only while a viewer polls.
export function createDesktop() {
  const viewers = new WeakMap()
  const installs = new WeakMap()
  function stop(space, view) {
    if (viewers.get(space) === view) viewers.delete(space)
    clearTimeout(view.timeout)
    view.socket.close()
    view.frame = null
  }
  function touch(space, view) {
    clearTimeout(view.timeout)
    view.timeout = setTimeout(() => stop(space, view), 20000)
    view.timeout.unref?.()
  }
  return async function desktop(space, input, { request, origin, token }) {
    const { command, session } = input
    const current = viewers.get(space)
    if (command === 'desktop' || command === 'desktopInstall') {
      const status = await (await request('desktop/status')).json()
      let job = installs.get(space)
      if (job?.sn !== space.sn) job = null
      if (!status.ok && command === 'desktopInstall' && !job?.busy) {
        if (!status.desktop_supported) throw new CnbError('当前环境不支持虚拟桌面')
        job = { sn: space.sn, busy: true, line: '准备安装虚拟桌面' }
        installs.set(space, job)
        void (async () => {
          const result = await request('desktop/install', 'POST', undefined, 900000)
          let buffer = ''
          const decoder = new TextDecoder()
          for await (const chunk of result.body) {
            buffer += decoder.decode(chunk, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop()
            for (const line of lines) {
              if (!line.startsWith('data: ')) continue
              const event = JSON.parse(line.slice(6))
              if (event.done) job.line = event.success ? '安装完成' : '安装失败，请检查环境日志'
              else if (event.log) job.line = String(event.log).slice(0, 140)
            }
          }
        })().catch(() => { job.line = '安装连接中断，请刷新检查桌面状态' }).finally(() => { job.busy = false })
      }
      return { ready: status.ok && status.setup_state === 'ready', geometry: status.geometry,
        supported: status.desktop_supported, busy: !!job?.busy, line: job?.line || status.reason || status.setup_state }
    }
    if (command === 'desktopOpen') {
      if (current) stop(space, current)
      const socket = new WebSocket(origin.replace(/^https:/, 'wss:') + 'desktop-stream/ws')
      const view = { socket, id: randomUUID(), sn: space.sn, seq: 0 }
      viewers.set(space, view)
      touch(space, view)
      socket.onopen = () => socket.send(JSON.stringify({ type: 'start', token, quality: 55, max_fps: 3 }))
      socket.onmessage = event => {
        try {
          const data = JSON.parse(event.data)
          if (data.type === 'frame' && typeof data.data === 'string' && data.data.length < 6000000) {
            view.frame = data.data
            view.seq++
          }
          if (data.type === 'error') view.failed = true
        } catch { view.failed = true }
      }
      socket.onerror = socket.onclose = () => { view.failed = true }
      return { session: view.id }
    }
    if (!current || current.sn !== space.sn || current.id !== session) throw new CnbError('桌面会话已结束，请重新连接')
    if (command === 'desktopClose') {
      stop(space, current)
      return { closed: true }
    }
    if (current.failed) throw new CnbError('远程桌面连接中断，请重新连接')
    touch(space, current)
    if (command === 'desktopFrame') {
      return { seq: current.seq, frame: current.seq === input.seq ? undefined : current.frame }
    }
    if (command !== 'desktopInput' || !current.frame) throw new CnbError('请先连接桌面')
    const { type, x, y, text, key } = input
    if (['click', 'dblclick', 'scroll'].includes(type) && [x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      current.socket.send(JSON.stringify({ type, x: x * 10000, y: y * 10000, canvas_width: 10000, canvas_height: 10000,
        button: input.right ? 'right' : 'left', delta_y: input.up ? -240 : 240 }))
    } else if (type === 'type' && typeof text === 'string' && text.length <= 1000) {
      current.socket.send(JSON.stringify({ type, text }))
    } else if (type === 'key' && ['Enter','Backspace','Escape','Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(key)) {
      for (const event of ['keydown','keyup']) current.socket.send(JSON.stringify({ type: event, key }))
    } else throw new CnbError('无效的桌面操作')
    return { sent: true }
  }
}
