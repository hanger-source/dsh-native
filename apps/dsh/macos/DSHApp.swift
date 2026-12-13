import AppKit
import WebKit

final class WindowControls: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        return hit === self ? nil : hit
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private let runtime = Runtime()
    private var window: NSWindow!
    private var web: WKWebView!
    private var status: NSTextField!
    private var statusPanel: NSVisualEffectView!
    private var spinner: NSProgressIndicator!
    private var origin: URL?
    private var update: [String: Any] = ["phase": "starting"]
    private var manualCheck = false
    private var alert: NSAlert?
    private var checkItem: NSMenuItem!
    private var channelItems: [NSMenuItem] = []
    private var openRequests: [Int] = []
    private var channelRequest: Int?
    private var loaded = false
    private var failed = false
    private var windowControls: WindowControls!
    private var mouseMonitor: Any?
    private var mouseDown: NSEvent?
    private var keyboard: DesktopKeyboard!
    private let smoke = CommandLine.arguments.contains("--smoke-test")

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        buildMenu()
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "DeepSeek Harness"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.isOpaque = false
        window.backgroundColor = .clear
        window.delegate = self
        window.setFrameAutosaveName("DSHMainWindow")
        let content = NSVisualEffectView(frame: window.contentView!.bounds)
        content.material = .sidebar
        content.blendingMode = .behindWindow
        content.autoresizingMask = [.width, .height]
        window.contentView = content
        let config = WKWebViewConfiguration()
        do {
            let windowSource = try String(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("window.js"), encoding: .utf8)
            config.userContentController.addUserScript(WKUserScript(source: windowSource, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            let source = try String(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("preload.js"), encoding: .utf8)
            config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            config.userContentController.addUserScript(WKUserScript(source: """
                (() => {
                    let previous;
                    const sync = () => {
                        const source = document.documentElement.dataset.dsThemeSource;
                        if (!['light', 'dark', 'system'].includes(source) || source === previous) return;
                        previous = source;
                        window.webkit.messageHandlers.dshNative.postMessage({action: 'appearance', source});
                    };
                    new MutationObserver(sync).observe(document.documentElement, {
                        attributes: true, attributeFilter: ['data-ds-theme-source']
                    });
                    sync();
                })();
                """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
            config.userContentController.add(self, name: "dshNative")
        } catch { fatalError("无法读取原生 preload：\(error)") }
        web = WKWebView(frame: window.contentView!.bounds, configuration: config)
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.uiDelegate = self
        web.underPageBackgroundColor = .clear
        web.setValue(false, forKey: "drawsBackground")
        window.contentView!.addSubview(web)
        statusPanel = NSVisualEffectView(frame: window.contentView!.bounds)
        statusPanel.autoresizingMask = [.width, .height]
        statusPanel.material = .windowBackground
        statusPanel.blendingMode = .behindWindow
        window.contentView!.addSubview(statusPanel)
        spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.startAnimation(nil)
        status = NSTextField(wrappingLabelWithString: "正在启动 DeepSeek Harness…")
        status.alignment = .center
        status.font = .systemFont(ofSize: 14)
        status.isSelectable = true
        let stack = NSStackView(views: [spinner, status])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        statusPanel.addSubview(stack)
        let width = stack.widthAnchor.constraint(equalToConstant: 640)
        width.priority = .defaultHigh
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: statusPanel.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: statusPanel.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: statusPanel.widthAnchor, constant: -64),
            status.widthAnchor.constraint(equalTo: stack.widthAnchor),
            width,
        ])
        // 保留 AppKit 按钮本身的行为，将其放到官方布局预留的 48px 顶部区域。
        windowControls = WindowControls(frame: NSRect(x: 0, y: content.bounds.height - 48, width: 80, height: 48))
        windowControls.autoresizingMask = [.minYMargin]
        content.addSubview(windowControls)
        mouseMonitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
            if event.window === self?.window { self?.mouseDown = event }
            return event
        }
        window.center()
        window.makeKeyAndOrderFront(nil)
        layoutWindowControls()
        keyboard = DesktopKeyboard(window: window) { [weak self] input in self?.sendBridge(["keyboard": input]) }
        NSApp.activate(ignoringOtherApps: true)
        runtime.onEvent = { [weak self] event in self?.receive(event) }
        runtime.start()
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(wake), name: NSWorkspace.didWakeNotification, object: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 100) { [weak self] in
            guard let self, !self.loaded else { return }
            self.showError("Harness 启动超时。日志：\(self.runtime.state.path)")
        }
    }

    private func buildMenu() {
        let menu = NSMenu()
        let application = NSMenuItem()
        menu.addItem(application)
        let app = NSMenu(title: "DeepSeek Harness")
        application.submenu = app
        app.addItem(withTitle: "关于 DeepSeek Harness", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        checkItem = app.addItem(withTitle: "检查更新…", action: #selector(checkUpdates), keyEquivalent: "")
        checkItem.target = self
        checkItem.isEnabled = false
        let channels = NSMenuItem(title: "更新频道", action: nil, keyEquivalent: "")
        channels.submenu = NSMenu(title: "更新频道")
        for (channel, title) in [("stable", "正式版"), ("preview", "预览版")] {
            let item = channels.submenu!.addItem(withTitle: title, action: #selector(changeChannel(_:)), keyEquivalent: "")
            item.representedObject = channel
            item.target = self
            item.isEnabled = false
            channelItems.append(item)
        }
        app.addItem(channels)
        channels.submenu!.autoenablesItems = false
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 DeepSeek Harness", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 DeepSeek Harness", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        app.autoenablesItems = false
        let edit = NSMenuItem()
        menu.addItem(edit)
        edit.submenu = NSMenu(title: "编辑")
        for (title, action, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.submenu!.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        let view = NSMenuItem()
        menu.addItem(view)
        view.submenu = NSMenu(title: "显示")
        view.submenu!.addItem(withTitle: "刷新页面", action: #selector(reload), keyEquivalent: "r").target = self
        let fullScreen = view.submenu!.addItem(withTitle: "进入全屏幕", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullScreen.keyEquivalentModifierMask = [.command, .control]
        let windows = NSMenuItem()
        menu.addItem(windows)
        windows.submenu = NSMenu(title: "窗口")
        windows.submenu!.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.submenu!.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows.submenu
        NSApp.mainMenu = menu
    }

    private func receive(_ event: [String: Any]) {
        switch event["type"] as? String {
        case "ready":
            guard let raw = event["url"] as? String, let url = URL(string: raw), url.host == "127.0.0.1" else { return }
            origin = url
            loaded = false
            failed = false
            status.stringValue = "正在启动 DeepSeek Harness…"
            spinner.startAnimation(nil)
            statusPanel.isHidden = false
            web.load(URLRequest(url: url))
        case "shortcuts":
            guard let snapshot = event["snapshot"] as? [String: Any] else { return }
            keyboard.revision = snapshot["revision"] as? String
            keyboard.bindings = event["bindings"] as? [[String: Any]] ?? []
            sendBridge(["shortcutSnapshot": snapshot])
        case "bridge": sendBridge(event)
        case "error": showError(event["message"] as? String ?? "运行时错误")
        case "update":
            update = event
            let phase = event["phase"] as? String ?? ""
            checkItem.isEnabled = phase != "installing"
            for item in channelItems {
                item.state = (item.representedObject as? String) == (event["channel"] as? String) ? .on : .off
                item.isEnabled = !["checking", "downloading", "verifying", "ready", "installing"].contains(phase)
            }
            sendBridge(["event": event])
            if let request = channelRequest, phase != "checking" {
                sendBridge(["id": request, "value": event])
                channelRequest = nil
            }
            if manualCheck && phase != "checking" {
                manualCheck = false
                showUpdate()
            }
        default: break
        }
    }

    private func sendBridge(_ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message), let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.__dshNative?.receive(\(json))", completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let frameURL = message.frameInfo.request.url, sameOrigin(frameURL),
              let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        if action == "appearance" {
            guard let source = body["source"] as? String, ["light", "dark", "system"].contains(source) else { return }
            window.appearance = source == "system" ? nil : NSAppearance(named: source == "dark" ? .darkAqua : .aqua)
            return
        }
        if action == "drag" {
            guard let event = mouseDown, NSEvent.pressedMouseButtons & 1 != 0,
                  ProcessInfo.processInfo.systemUptime - event.timestamp < 1 else { return }
            mouseDown = nil
            if event.clickCount == 2 {
                switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
                case "Minimize": window.performMiniaturize(nil)
                case "None": break
                default: window.performZoom(nil)
                }
            } else {
                window.performDrag(with: event)
            }
            return
        }
        guard let id = body["id"] as? Int else { return }
        switch action {
        case "shortcuts": runtime.command("shortcuts", values: body)
        case "recording":
            guard let active = body["active"] as? Bool else {
                sendBridge(["id": id, "error": "无效快捷键录制状态"]); return
            }
            keyboard.recording = active
            sendBridge(["id": id])
        case "closeWindow":
            guard let revision = body["revision"] as? String, revision == keyboard.revision else {
                sendBridge(["id": id, "error": "快捷键配置已变化"]); return
            }
            sendBridge(["id": id])
            window.performClose(nil)
        case "status": sendBridge(["id": id, "value": update])
        case "open": openRequests.append(id); showUpdate()
        case "channel":
            guard let channel = body["channel"] as? String, ["stable", "preview"].contains(channel), channelRequest == nil,
                  !["downloading", "verifying", "ready", "installing"].contains(update["phase"] as? String ?? "") else {
                sendBridge(["id": id, "error": "请先完成当前更新。"]); return
            }
            channelRequest = id
            runtime.command("channel", channel: channel)
        case "openExternal":
            guard let raw = body["url"] as? String, let url = URL(string: raw), url.scheme == "https", url.host != nil,
                  url.user == nil, url.password == nil else { sendBridge(["id": id, "error": "无效外部地址"]); return }
            NSWorkspace.shared.open(url)
            sendBridge(["id": id])
        default: sendBridge(["id": id, "error": "未知原生操作"])
        }
    }

    private func syncFullscreen() {
        let fullscreen = window.styleMask.contains(.fullScreen)
        windowControls.isHidden = fullscreen
        web.evaluateJavaScript("document.documentElement.toggleAttribute('data-fullscreen', \(fullscreen))", completionHandler: nil)
        if !fullscreen { layoutWindowControls() }
    }

    private func layoutWindowControls() {
        for (index, kind) in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].enumerated() {
            guard let button = window.standardWindowButton(kind) else { continue }
            if button.superview !== windowControls {
                button.removeFromSuperview()
                windowControls.addSubview(button)
            }
            button.setFrameOrigin(NSPoint(x: 16 + CGFloat(index) * 20, y: 24 - button.frame.height / 2))
        }
    }

    func windowDidResize(_ notification: Notification) { if windowControls != nil { layoutWindowControls() } }
    func windowDidResignKey(_ notification: Notification) { keyboard?.releaseKeys() }
    func windowDidEnterFullScreen(_ notification: Notification) { syncFullscreen() }
    func windowDidExitFullScreen(_ notification: Notification) { syncFullscreen() }

    private func showError(_ message: String) {
        failed = true
        status.stringValue = message
        spinner.stopAnimation(nil)
        statusPanel.isHidden = false
        fputs(message + "\n", stderr)
        if smoke { NSApp.terminate(nil) }
    }

    @objc private func checkUpdates() {
        if ["downloading", "verifying", "ready", "installing"].contains(update["phase"] as? String ?? "") { showUpdate(); return }
        manualCheck = true
        runtime.command("check")
    }

    @objc private func changeChannel(_ sender: NSMenuItem) {
        guard let channel = sender.representedObject as? String else { return }
        manualCheck = true
        runtime.command("channel", channel: channel)
    }

    @objc private func showUpdate() {
        guard alert == nil else { return }
        let snapshot = update as NSDictionary
        let phase = update["phase"] as? String ?? ""
        let version = update["version"] as? String ?? ""
        let current = update["currentVersion"] as? String ?? ""
        let dialog = NSAlert()
        var action: String?
        dialog.messageText = "已是最新版本"
        dialog.informativeText = "当前 Harness 版本：\(current)"
        switch phase {
        case "available":
            dialog.messageText = "有可用更新"
            dialog.informativeText = "Harness \(version)\n当前版本：\(current)\n下载期间可以继续使用。"
            action = "download"
        case "ready":
            dialog.messageText = "更新已准备好"
            dialog.informativeText = "Harness \(version)\n重启服务将中断正在运行的任务。未发送的输入请先保存。"
            action = "install"
        case "downloading":
            dialog.messageText = "正在下载更新"
            dialog.informativeText = "Harness \(version)\n你可以继续使用，下载完成后会通知你。"
        case "verifying":
            dialog.messageText = "正在校验更新"
            dialog.informativeText = "Harness \(version)"
        case "installing":
            dialog.messageText = "正在更新"
            dialog.informativeText = "正在重启 Harness 服务…"
        case "checking":
            dialog.messageText = "正在检查更新"
            dialog.informativeText = "请稍候…"
        case "error":
            dialog.messageText = "更新失败"
            dialog.informativeText = "\(update["message"] as? String ?? "")\n日志：\(runtime.state.path)"
            action = "check"
        default: break
        }
        dialog.addButton(withTitle: action == "download" ? "下载更新" : action == "install" ? "重启并更新" : action == "check" ? "重新检查" : "好")
        if action != nil { dialog.addButton(withTitle: "稍后").keyEquivalent = "\u{1b}" }
        alert = dialog
        dialog.beginSheetModal(for: window) { [weak self] response in
            guard let self else { return }
            self.alert = nil
            for id in self.openRequests { self.sendBridge(["id": id]) }
            self.openRequests.removeAll()
            if response == .alertFirstButtonReturn, let action, snapshot.isEqual(self.update as NSDictionary) { self.runtime.command(action) }
        }
    }

    @objc private func reload() { web.reload() }
    @objc private func wake() { if loaded { runtime.command("wake") } }
    func applicationDidBecomeActive(_ notification: Notification) { wake() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        runtime.stop { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    private func sameOrigin(_ url: URL) -> Bool {
        guard let origin else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if sameOrigin(url) { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        if ["https", "http", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if sameOrigin(url) { webView.load(URLRequest(url: url)) }
            else if ["https", "http", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { showError(error.localizedDescription) }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { keyboard.reset() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { showError("页面进程退出，请重新启动。") }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !failed else { return }
        loaded = true
        spinner.stopAnimation(nil)
        statusPanel.isHidden = true
        syncFullscreen()
        guard smoke else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
            webView.evaluateJavaScript("JSON.stringify({text:document.body.innerText,carrier:window.dshDesktop?.protocolVersion,desktop:document.documentElement.dataset.platform === 'darwin' && !!document.querySelector('[data-window-drag]')})") { value, error in
                if error == nil, let json = value as? String, let data = json.data(using: .utf8),
                   let result = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                   result["carrier"] as? Int == 1, result["desktop"] as? Bool == true, let text = result["text"] as? String,
                   text.trimmingCharacters(in: .whitespacesAndNewlines).count >= 20 {
                    print("DSH_DESKTOP_SMOKE_OK")
                } else { self.failed = true; fputs("页面没有渲染可见内容\n", stderr) }
                NSApp.terminate(nil)
            }
        }
    }

    var exitStatus: Int32 { failed ? 1 : 0 }
}

@main
struct DSHApplication {
    static func main() {
        let delegate = AppDelegate()
        let app = NSApplication.shared
        app.delegate = delegate
        app.run()
        exit(delegate.exitStatus)
    }
}
