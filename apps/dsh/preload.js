// 原生壳只提供官方 Desktop preload 契约；界面、布局和文案由 Harness 渲染。
(() => {
  const pending = new Map()
  const listeners = new Set()
  const channelListeners = new Set()
  const shortcutListeners = new Set()
  const keyboardListeners = new Set()
  let sequence = 0
  let snapshot = { phase: 'idle', channel: 'stable' }
  let changing = false
  const request = (action, values = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    window.webkit.messageHandlers.dshNative.postMessage({ id, action, ...values })
  })
  const presentation = () => ({
    phase: snapshot.phase === 'starting' ? 'idle' : snapshot.phase,
    ...(snapshot.version ? { version: snapshot.version } : {}),
    ...(snapshot.phase === 'downloading' && Number.isFinite(snapshot.percent) ? { percent: snapshot.percent } : {}),
    ...(snapshot.phase === 'error' ? { failure: snapshot.operation || 'check' } : {}),
  })
  const channelState = () => ({
    channel: snapshot.channel === 'preview' ? 'nightly' : 'stable',
    packagedChannel: 'stable', changing,
  })
  const subscribe = set => listener => { set.add(listener); return () => set.delete(listener) }
  const publish = () => {
    for (const listener of listeners) listener(presentation())
    for (const listener of channelListeners) listener(channelState())
  }
  Object.defineProperty(window, '__dshNative', { value: Object.freeze({
    receive(message) {
      if (message.shortcutSnapshot) {
        for (const listener of shortcutListeners) listener(message.shortcutSnapshot)
        return
      }
      if (message.keyboard) {
        let target = document.activeElement
        while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement
        const input = { ...message.keyboard }
        if (target?.matches('iframe[data-sidebar-browser-frame], iframe[data-html-preview]') && target.name) {
          input.kind = 'iframe'
          input.frameName = target.name
        }
        for (const listener of keyboardListeners) listener(input)
        return
      }
      if (message.event) { snapshot = message.event; publish(); return }
      const operation = pending.get(message.id)
      if (!operation) return
      pending.delete(message.id)
      if (message.error) operation.reject(new Error(message.error))
      else operation.resolve(message.value)
    },
  }) })
  Object.defineProperty(window, 'dshDesktop', { value: Object.freeze({
    protocolVersion: 1,
    keyboard: Object.freeze({
      subscribe: subscribe(keyboardListeners),
      closeWindow: revision => request('closeWindow', { revision }),
    }),
    shortcuts: Object.freeze({
      get: definitions => request('shortcuts', { operation: 'get', definitions }),
      edit: (edit, revision) => request('shortcuts', { operation: 'edit', edit, revision }),
      subscribe: subscribe(shortcutListeners),
      recording: active => request('recording', { active }),
    }),
    updates: Object.freeze({
      status: async () => { snapshot = await request('status'); return presentation() },
      open: () => request('open'),
      subscribe: subscribe(listeners),
      channels: Object.freeze({
        get: async () => { snapshot = await request('status'); return channelState() },
        subscribe: subscribe(channelListeners),
        async set(channel) {
          if (!['stable', 'nightly'].includes(channel)) throw new Error('无效更新频道')
          if (channelState().channel === channel) return { kind: 'unchanged', state: channelState() }
          changing = true
          publish()
          try {
            snapshot = await request('channel', { channel: channel === 'nightly' ? 'preview' : 'stable' })
            return { kind: 'applied', state: { ...channelState(), changing: false } }
          } finally { changing = false; publish() }
        },
      }),
    }),
  }) })

  // 官方账号 UI 在 Desktop 模式下把授权页交给壳打开。沿用同一个已鉴权 Host 流，
  // 只传递公开的 authorizeUrl，不读取或向原生消息通道传递凭据。
  async function invoke(method, args = {}) {
    const rpcId = crypto.randomUUID()
    const response = await fetch(`/api/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    })
    if (!response.ok) throw new Error(`原生账号请求失败：HTTP ${response.status}`)
    const envelope = await response.json()
    if (envelope.rpcId !== rpcId || envelope.result?.ok !== true) throw new Error('原生账号请求失败')
    return envelope.result.value
  }
  Object.defineProperty(window, 'dshOnboarding', { value: Object.freeze({
    async hasApiKey() {
      const settings = await invoke('settings/describe')
      const providers = await invoke('llm/listConfigurableProviders')
      const refs = new Set()
      for (const provider of providers) {
        let value = settings.namespaces.find(item => item.ns === provider.settingsNs)?.value
        for (const key of provider.settingsPath) value = value?.[key]
        if (typeof value?.apiKeyEnv === 'string') refs.add(value.apiKeyEnv)
      }
      const official = settings.namespaces.find(item => item.ns === 'llm-deepseek')?.value?.apiKeyEnv
      if (typeof official === 'string') refs.add(official)
      const all = [...refs]
      for (let offset = 0; offset < all.length; offset += 64) {
        const metadata = await invoke('credentials/describe', { refs: all.slice(offset, offset + 64) })
        if (Object.values(metadata).some(value => value.configured === true)) return true
      }
      return false
    },
  }) })
  document.addEventListener('DOMContentLoaded', () => {
    let stopped = false
    let socket
    let retry
    const opened = new Set()
    const connect = () => {
      const url = new URL('/api/remote.mux', location.href)
      url.protocol = 'ws:'
      const streamId = crypto.randomUUID()
      socket = new WebSocket(url)
      socket.onopen = () => socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'account/watch', payload: { args: {} } }))
      socket.onmessage = ({ data }) => {
        const frame = JSON.parse(data)
        if (frame.streamId !== streamId) return
        if (frame.type !== 'item') { socket.close(); return }
        const attempt = frame.value.state.attempt
        if (attempt?.phase !== 'waiting-browser' || !attempt.authorizeUrl || opened.has(attempt.id)) return
        const destination = new URL(attempt.authorizeUrl)
        if (destination.protocol !== 'https:' || destination.username || destination.password) throw new Error('无效授权页地址')
        opened.add(attempt.id)
        void request('openExternal', { url: destination.href }).catch(console.error)
      }
      socket.onerror = () => socket.close()
      socket.onclose = () => { if (!stopped) { console.error('[dsh-native] 账号状态连接断开'); retry = setTimeout(connect, 1000) } }
    }
    connect()
    window.addEventListener('pagehide', () => { stopped = true; clearTimeout(retry); socket.close() }, { once: true })
  }, { once: true })
})()
