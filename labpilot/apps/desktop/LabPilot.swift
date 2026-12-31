import AppKit
import Darwin
import WebKit

// A new WKWebView uses a fresh, nonpersistent store. Keep only these display preferences.
private struct ReadingPreferences: Codable {
    let accent: String
    let density: String
    let messageFont: Int

    static func validated(_ data: Data) -> ReadingPreferences? {
        guard let preferences = try? JSONDecoder().decode(Self.self, from: data),
            ["indigo", "violet", "blue"].contains(preferences.accent),
            ["comfortable", "compact"].contains(preferences.density),
            (12...22).contains(preferences.messageFont) else { return nil }
        return preferences
    }
}

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
        styleMask: [.titled, .closable, .miniaturizable, .resizable],
        backing: .buffered, defer: false
    )
    private var service: Process?
    private var control: FileHandle?
    private var origin: URL?
    private var lockFile: Int32 = -1
    private var state: URL?
    private var webView: WKWebView?
    private var isExiting = false
    private let verify = CommandLine.arguments.contains("--verify")
    private var statusReader: Task<Void, Never>?
    private var appearanceMode = "system"
    private let workbenchBackground = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 21.0 / 255.0, green: 22.0 / 255.0, blue: 27.0 / 255.0, alpha: 1)
            : .white
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        let menu = NSMenu()
        let appItem = NSMenuItem()
        menu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "退出 LabPilot", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        // Leave targets nil so AppKit routes edits through the focused WebKit field or native control.
        let editItem = menu.addItem(withTitle: "编辑", action: nil, keyEquivalent: "")
        let edit = NSMenu(title: "编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(.separator())
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        NSApp.mainMenu = menu
#if LABPILOT_ISOLATED_TEST_BUILD
        window.title = "LabPilot 0.54 测试版"
#else
        window.title = "LabPilot 工作台"
#endif
        window.minSize = NSSize(width: 700, height: 520)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        do {
            let folder: URL
            if verify {
                guard let index = CommandLine.arguments.firstIndex(of: "--state-dir"),
                    CommandLine.arguments.indices.contains(index + 1)
                else { throw CocoaError(.fileNoSuchFile) }
                guard let path = realpath(CommandLine.arguments[index + 1], nil)
                else { throw CocoaError(.fileNoSuchFile) }
                defer { free(path) }
                let resolved = String(cString: path)
                let prefix = "/private/tmp/labpilot-desktop-verify."
                guard resolved.hasPrefix(prefix), !resolved.dropFirst(prefix.count).contains("/")
                else { throw CocoaError(.fileReadNoPermission) }
                folder = URL(fileURLWithPath: resolved, isDirectory: true)
            } else {
                let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                    appropriateFor: nil, create: true).resolvingSymlinksInPath()
#if LABPILOT_ISOLATED_TEST_BUILD
                folder = support.appendingPathComponent("LabPilot 0.54 Test", isDirectory: true)
                if (try? FileManager.default.destinationOfSymbolicLink(atPath: folder.path)) != nil
                    || folder.resolvingSymlinksInPath().path != folder.path {
                    throw CocoaError(.fileReadNoPermission)
                }
#else
                folder = support.appendingPathComponent("LabPilot Desktop", isDirectory: true)
#endif
            }
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            lockFile = open(folder.appendingPathComponent("instance.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
            guard lockFile >= 0, flock(lockFile, LOCK_EX | LOCK_NB) == 0 else {
                show(title: "LabPilot 已经打开", detail: "请切换到已经运行的窗口。", retry: false)
                window.makeKeyAndOrderFront(nil)
                NSApp.activate(ignoringOtherApps: true)
                return
            }
            state = folder
            if let saved = try? String(contentsOf: folder.appendingPathComponent("appearance"), encoding: .utf8),
                ["system", "light", "dark"].contains(saved) {
                appearanceMode = saved
            }
            applyAppearance()
            start()
        } catch {
            show(title: "无法打开应用数据目录", detail: "请检查该目录的权限，然后重新打开 LabPilot。", retry: false)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowWillClose(_ notification: Notification) {
        NSApp.terminate(nil)
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        isExiting = true
        stop()
        return .terminateNow
    }

    private func stop() {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "saveResearchReport")
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "saveAppearance", contentWorld: .page)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "saveReadingPreferences", contentWorld: .page)
        webView?.stopLoading()
        webView = nil
        origin = nil
        try? control?.close()
        control = nil
    }

    @objc private func start() {
        guard !isExiting, let state, let resources = Bundle.main.resourceURL, service?.isRunning != true else { return }
        show(title: "正在启动 LabPilot", detail: "正在检查本机 Agent Bridge 和实验服务。", retry: false)
        if verify {
            Task {
                while !isExiting {
                    if FileManager.default.fileExists(atPath: state.appendingPathComponent("quit").path) {
                        NSApp.terminate(nil)
                        return
                    }
                    try? await Task.sleep(for: .milliseconds(150))
                }
            }
        }
        let process = Process()
        process.executableURL = resources.appendingPathComponent("node/bin/node")
        process.arguments = [resources.appendingPathComponent("supervisor.mjs").path, state.path] + (verify ? ["--verify"] : [])
        process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"]
        let source = Pipe()
        let sink = Pipe()
        process.standardInput = sink
        process.standardOutput = source
        if verify {
            let log = state.appendingPathComponent("diagnostics.log")
            _ = FileManager.default.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600])
            process.standardError = (try? FileHandle(forWritingTo: log)) ?? FileHandle.nullDevice
        } else {
            process.standardError = FileHandle.nullDevice
        }
        service = process
        control = sink.fileHandleForWriting
        process.terminationHandler = { [weak self] child in
            Task { @MainActor in
                guard let self, self.service === child, !self.isExiting else { return }
                self.stop()
                self.show(title: "本机服务已停止", detail: "可以重新启动服务。项目和会话保存在此 Mac 上。", retry: true)
            }
        }
        do {
            try process.run()
            statusReader?.cancel()
            statusReader = Task { [weak self] in
                do {
                    for try await line in source.fileHandleForReading.bytes.lines {
                        guard !Task.isCancelled, let self, self.service === process, !self.isExiting else { break }
                        guard let data = line.data(using: .utf8),
                            let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                            let port = body["port"] as? Int, (1...65535).contains(port),
                            let token = body["token"] as? String, token.count == 64, token.allSatisfy({ $0.isHexDigit })
                        else { continue }
                        self.openWorkspace(port: port, token: token)
                    }
                } catch { /* Exit handler updates the startup screen. */ }
            }
        } catch {
            stop()
            show(title: "无法启动本机服务", detail: "此测试包可能不完整。请重新解压后再试。", retry: true)
        }
    }

    private func show(title: String, detail: String, retry: Bool) {
        let heading = NSTextField(labelWithString: title)
        heading.font = .systemFont(ofSize: 28, weight: .semibold)
        let paragraph = NSTextField(wrappingLabelWithString: detail)
        paragraph.alignment = .center
        let stack = NSStackView(views: [heading, paragraph])
        stack.orientation = .vertical
        stack.spacing = 16
        stack.alignment = .centerX
        if retry {
            stack.addArrangedSubview(NSButton(title: "重新启动服务", target: self, action: #selector(start)))
        }
        let container = NSView()
        container.addSubview(stack)
        stack.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: container.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: container.widthAnchor, constant: -56),
        ])
        window.contentView = container
    }

    private func openWorkspace(port: Int, token: String) {
        guard let address = URL(string: "http://127.0.0.1:\(port)") else { return }
        origin = address
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "saveResearchReport")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "saveAppearance")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "saveReadingPreferences")
        var reading = "null"
        if let state, let saved = try? Data(contentsOf: state.appendingPathComponent("reading-preferences.json")),
            let preferences = ReadingPreferences.validated(saved),
            let encoded = try? JSONEncoder().encode(preferences) {
            reading = String(decoding: encoded, as: UTF8.self)
        }
        config.userContentController.addUserScript(WKUserScript(
            source: """
            if (location.origin === "\(address.absoluteString)") {
                const mode = "\(appearanceMode)";
                Object.defineProperty(window, "labpilotDesktop", { value: Object.freeze({
                    token: "\(token)", appearance: mode, reading: \(reading)
                }) });
                const color = mode === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : mode;
                const apply = () => {
                    if (!document.documentElement) return false;
                    document.documentElement.dataset.theme = color;
                    document.documentElement.dataset.appearance = mode;
                    document.documentElement.style.colorScheme = color;
                    return true;
                };
                if (!apply()) {
                    const root = new MutationObserver(() => { if (apply()) root.disconnect(); });
                    root.observe(document, { childList: true });
                }
            }
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if verify {
            if let state {
                config.userContentController.addScriptMessageHandler(
                    ReadingFixture(state: state, origin: address), contentWorld: .page, name: "verifyReading")
            }
            config.userContentController.addUserScript(WKUserScript(
                source: """
                let verificationSocket;
                window.WebSocket = class extends WebSocket {
                    constructor(...args) {
                        super(...args);
                        verificationSocket = this;
                    }
                };
                window.labpilotVerifyDisconnect = () => verificationSocket?.close();
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.uiDelegate = self
        webView = view
        applyAppearance()
        window.contentView = view
        view.load(URLRequest(url: URL(string: address.absoluteString + "/")!))
    }

    private func applyAppearance() {
        switch appearanceMode {
        case "light": window.appearance = NSAppearance(named: .aqua)
        case "dark": window.appearance = NSAppearance(named: .darkAqua)
        default: window.appearance = nil
        }
        window.backgroundColor = workbenchBackground
        webView?.underPageBackgroundColor = workbenchBackground
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.webView === webView,
            let state, let origin, message.frameInfo.securityOrigin.host == "127.0.0.1",
            message.frameInfo.securityOrigin.protocol == "http", message.frameInfo.securityOrigin.port == origin.port else {
            replyHandler(nil, "无效的外观设置。")
            return
        }
        do {
            if message.name == "saveReadingPreferences" {
                guard let fields = message.body as? [String: Any], fields.count == 3,
                    let preferences = ReadingPreferences.validated(try JSONSerialization.data(withJSONObject: fields)) else {
                    replyHandler(nil, "无效的阅读设置。")
                    return
                }
                try JSONEncoder().encode(preferences).write(to: state.appendingPathComponent("reading-preferences.json"), options: .atomic)
                replyHandler(true, nil)
                return
            }
            guard message.name == "saveAppearance", let mode = message.body as? String,
                ["system", "light", "dark"].contains(mode) else {
                replyHandler(nil, "无效的外观设置。")
                return
            }
            try mode.write(to: state.appendingPathComponent("appearance"), atomically: true, encoding: .utf8)
            appearanceMode = mode
            applyAppearance()
            replyHandler(true, nil)
        } catch {
            replyHandler(nil, "无法保存外观设置。")
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        let url = action.request.url
        let allowed = url?.scheme == "http" && url?.host == "127.0.0.1" && url?.port == origin?.port
        decisionHandler(allowed && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void
    ) {
        guard frame.isMainFrame, view === webView else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "saveResearchReport", message.frameInfo.isMainFrame, message.webView === webView,
            let origin, message.frameInfo.securityOrigin.host == "127.0.0.1",
            message.frameInfo.securityOrigin.protocol == "http", message.frameInfo.securityOrigin.port == origin.port,
            let report = message.body as? String, report.hasPrefix("# LabPilot 深度学习研究报告\n"),
            report.utf8.count <= 512_000, window.attachedSheet == nil else { return }
        let panel = NSSavePanel()
        panel.title = "导出研究报告"
        panel.nameFieldStringValue = "LabPilot-research-report.md"
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let target = panel.url else { return }
            do {
                try report.write(to: target, atomically: true, encoding: .utf8)
            } catch {
                let alert = NSAlert()
                alert.messageText = "无法保存研究报告"
                alert.informativeText = "请检查目标目录权限或选择其他位置。"
                alert.beginSheetModal(for: self.window)
            }
        }
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        view.reload()
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard verify, let state else { return }
        Task {
            do {
                let onboarding = state.appendingPathComponent("onboarding")
                if FileManager.default.fileExists(atPath: onboarding.path) {
                    let mode = try String(contentsOf: onboarding, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
                    if mode.hasPrefix("terminal-") {
                        try await verifyTerminal(view, state: state, mode: mode)
                    } else {
                        try await verifyOnboarding(view, state: state, mode: mode)
                    }
                    return
                }
                guard let script = Bundle.main.url(forResource: "verify-window", withExtension: "js") else {
                    throw CocoaError(.fileNoSuchFile)
                }
                let restart = FileManager.default.fileExists(atPath: state.appendingPathComponent("restart").path)
                let verification = try String(contentsOf: script, encoding: .utf8)
                guard let result = try await view.callAsyncJavaScript(verification,
                    arguments: ["restart": restart, "readingWidth": 0], in: nil, contentWorld: .page) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                let snapshot = WKSnapshotConfiguration()
                window.setContentSize(NSSize(width: 1280, height: 820))
                window.contentView?.layoutSubtreeIfNeeded()
                try? await Task.sleep(for: .milliseconds(200))
                let wideLayout = try await view.evaluateJavaScript("innerWidth + '×' + innerHeight")
                snapshot.rect = view.bounds
                let previewLines = 3
                var wideTeamDensity: [String: Any]?
                let bubbleLayout = """
                    const log = document.querySelector('.team-transcript');
                    const user = [...log.querySelectorAll('.team-user')].find(row => row.querySelector('p')?.textContent.includes('请核对证据与设计'));
                    const agent = [...log.querySelectorAll('.team-answer')].find(row => row.querySelector('p')?.textContent.includes('角色交接-34'));
                    if (!user || !agent) return 'Missing the quoted exchange';
                    user.scrollIntoView({block: 'start'});
                    // WebKit can suspend animation frames while the verification window is covered.
                    await new Promise(resolve => setTimeout(resolve, 120));
                    const view = log.getBoundingClientRect();
                    const padding = getComputedStyle(log);
                    const left = view.left + parseFloat(padding.paddingLeft);
                    const right = view.left + log.clientWidth - parseFloat(padding.paddingRight);
                    const userBox = user.getBoundingClientRect();
                    const agentBox = agent.getBoundingClientRect();
                    const short = [...log.querySelectorAll('.team-answer')].find(row => row.querySelector('p')?.textContent.includes('角色回应-77'));
                    const aligned = Math.abs(right - userBox.right) <= 2 && Math.abs(left - agentBox.left) <= 2
                        && userBox.left > left + 20 && agentBox.right < right - 20;
                    const visible = userBox.bottom > view.top + 25 && userBox.top < view.bottom - 25
                        && agentBox.bottom > view.top + 35 && agentBox.top < view.bottom - 35;
                    const prose = [user, agent].every(row => {
                        const style = getComputedStyle(row.querySelector('p'));
                        return style.textAlign === 'left' && style.fontSize === '14px';
                    });
                    const compact = short && short.getBoundingClientRect().width < right - left - 35;
                    const noOverflow = log.scrollWidth <= log.clientWidth + 1
                        && [user, agent].every(row => {
                            // Avatars intentionally sit outside the bubble, inside the transcript gutter.
                            const avatar = row.querySelector(':scope > header > .team-identity-avatar')?.getBoundingClientRect();
                            return avatar && avatar.left >= view.left - 1 && avatar.right <= view.left + log.clientWidth + 1
                                && [...row.children].every(child => child.scrollWidth <= child.clientWidth + 1);
                        });
                    const measure = rect => ({width: Math.round(rect.width), height: Math.round(rect.height)});
                    const visibleMessages = [...log.querySelectorAll('.team-message')].filter(row => {
                        const rect = row.getBoundingClientRect();
                        return rect.top >= view.top && rect.bottom <= view.bottom;
                    }).length;
                    return aligned && visible && prose && compact && noOverflow ? {
                        long: measure(agentBox), short: measure(short.getBoundingClientRect()),
                        user: measure(userBox), composerHeight: document.querySelector('.team-compose').offsetHeight,
                        transcriptHeight: log.clientHeight, fullyVisibleMessages: visibleMessages,
                        previewHeight: agent.querySelector('.team-message-preview').clientHeight,
                        toggleHeight: agent.querySelector('.team-message-toggle').offsetHeight,
                        sendHeight: document.querySelector('.team-compose button.primary').offsetHeight
                    }
                        : JSON.stringify({aligned, visible, prose, compact, noOverflow, left, right, user: userBox.toJSON(), agent: agentBox.toJSON()});
                    """
                if restart {
                    _ = try await view.evaluateJavaScript("""
                        document.querySelectorAll('.team-workflow-board details, .team-task-activity').forEach(item => item.open = false);
                        document.querySelector('.team-close-inspector')?.click();
                        """)
                    try? await Task.sleep(for: .milliseconds(180))
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Default.png"))
                    _ = try await view.evaluateJavaScript("document.querySelector('.team-inspector-toggle').click()")
                    try? await Task.sleep(for: .milliseconds(180))
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Tasks.png"))
                    _ = try await view.evaluateJavaScript("document.querySelector('.team-close-inspector').click()")
                    let preview = try await view.callAsyncJavaScript("""
                        const body = [...document.querySelectorAll('.team-message-preview')].find(item => item.textContent.includes('最后定位-013'));
                        body?.closest('article').scrollIntoView({block: 'start'});
                        if (!body) return 'missing long reply';
                        const style = getComputedStyle(body);
                        const height = Math.abs(body.clientHeight - previewLines * parseFloat(style.lineHeight));
                        if (body.dataset.expanded === 'false' && style.fontSize === '14px' && height < 2) return 'ok';
                        return JSON.stringify({ expanded: body.dataset.expanded, font: style.fontSize, height: body.clientHeight, lineHeight: style.lineHeight });
                        """, arguments: ["previewLines": previewLines], in: nil, contentWorld: .page)
                    guard preview as? String == "ok" else {
                        throw NSError(domain: "LabPilot verification", code: 13, userInfo: [NSLocalizedDescriptionKey: "Folded preview: \(String(describing: preview))"])
                    }
                    let wideBubbles = try await view.callAsyncJavaScript(bubbleLayout, arguments: [:], in: nil, contentWorld: .page)
                    guard let measured = wideBubbles as? [String: Any] else {
                        throw NSError(domain: "LabPilot verification", code: 14, userInfo: [NSLocalizedDescriptionKey: "Wide bubbles: \(String(describing: wideBubbles))"])
                    }
                    wideTeamDensity = measured
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Message-Collapsed.png"))
                    let expanded = try await view.callAsyncJavaScript("""
                        const body = [...document.querySelectorAll('.team-message-preview')].find(item => item.textContent.includes('最后定位-013'));
                        const row = body.closest('article');
                        const control = row.querySelector('.team-message-toggle');
                        control.focus();
                        if (document.activeElement !== control || control.getAttribute('aria-controls') !== body.id) {
                            return JSON.stringify({ focus: document.activeElement?.className, controls: control.getAttribute('aria-controls'), body: body.id });
                        }
                        control.click();
                        await new Promise(resolve => setTimeout(resolve, 120));
                        row.scrollIntoView({block: 'start'});
                        const range = document.createRange();
                        range.selectNodeContents(body);
                        const state = { expanded: control.getAttribute('aria-expanded'), height: body.clientHeight,
                            lineHeight: parseFloat(getComputedStyle(body).lineHeight), complete: range.toString().includes('最后定位-013'),
                            indented: range.toString().includes('        check_loss_and_gradients(batch)') };
                        return state.expanded === 'true' && state.height > previewLines * state.lineHeight && state.complete && state.indented ? 'ok' : JSON.stringify(state);
                        """, arguments: ["previewLines": previewLines], in: nil, contentWorld: .page)
                    guard expanded as? String == "ok" else {
                        throw NSError(domain: "LabPilot verification", code: 13, userInfo: [NSLocalizedDescriptionKey: "Expanded preview: \(String(describing: expanded))"])
                    }
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Message-Expanded.png"))
                }
                try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("LabPilot.png"))
                let paletteScript = #"window.dispatchEvent(new KeyboardEvent("keydown", {key: "k", metaKey: true, cancelable: true}));"#
                _ = try await view.evaluateJavaScript(paletteScript)
                try? await Task.sleep(for: .milliseconds(250))
                try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Palette.png"))
                _ = try await view.evaluateJavaScript("document.querySelector('.desktop-palette[open]')?.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}))")
                window.setContentSize(NSSize(width: 760, height: 568))
                window.contentView?.layoutSubtreeIfNeeded()
                try? await Task.sleep(for: .milliseconds(250))
                let narrow = try await view.callAsyncJavaScript("""
                        const toggle = document.querySelector('.team-inspector-toggle');
                        const editor = document.querySelector('.team-draft textarea');
                        const root = document.querySelector('.team-conversation');
                        const wait = () => new Promise(resolve => setTimeout(resolve, 120));
                        if (!document.querySelector('.desktop-team-inspector')) { toggle.click(); await wait(); }
                        const composerClear = () => {
                            const draft = editor.getBoundingClientRect();
                            const send = document.querySelector('.team-compose button.primary').getBoundingClientRect();
                            return draft.height >= 38 && send.bottom <= innerHeight
                                && editor.contains(document.elementFromPoint(draft.left + 12, draft.top + 12));
                        };
                        editor.focus();
                        const pane = document.querySelector('.desktop-team-inspector');
                        const drawerClear = pane && document.activeElement === editor && composerClear();
                        const close = pane.querySelector('.team-close-inspector');
                        close.focus();
                        close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                        await wait();
                        const log = document.querySelector('.team-transcript');
                        return innerWidth <= 775 && root.scrollWidth <= root.clientWidth + 1
                            && document.querySelector('.app-sidebar.collapsed') !== null
                            && log.getBoundingClientRect().height >= 105 && getComputedStyle(log).visibility === 'visible'
                            && composerClear() && drawerClear && document.activeElement === toggle;
                    """, arguments: [:], in: nil, contentWorld: .page)
                guard let fits = narrow as? Bool, fits, var evidence = result as? [String: Any] else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                evidence["narrowLayout"] = "760x568, transcript and send visible, open drawer leaves composer clickable"
                evidence["wideLayout"] = wideLayout
                snapshot.rect = view.bounds
                try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Narrow.png"))
                if restart {
                    let narrowFold = try await view.callAsyncJavaScript("""
                        const body = [...document.querySelectorAll('.team-message-preview')].find(item => item.textContent.includes('最后定位-013'));
                        const row = body?.closest('article');
                        const control = row?.querySelector('.team-message-toggle');
                        if (control?.getAttribute('aria-expanded') !== 'true' || body.scrollWidth > body.clientWidth + 1) {
                            return JSON.stringify({ expanded: control?.getAttribute('aria-expanded'), width: body?.clientWidth, scrollWidth: body?.scrollWidth });
                        }
                        control.click();
                        await new Promise(resolve => setTimeout(resolve, 120));
                        row.scrollIntoView({block: 'start'});
                        const fullHeight = row.querySelector('.team-message-preview > span').clientHeight;
                        return control.getAttribute('aria-expanded') === 'false' && body.clientHeight < fullHeight
                            ? 'ok' : JSON.stringify({ expanded: control.getAttribute('aria-expanded'), height: body.clientHeight, fullHeight });
                        """, arguments: [:], in: nil, contentWorld: .page)
                    guard narrowFold as? String == "ok" else {
                        throw NSError(domain: "LabPilot verification", code: 13, userInfo: [NSLocalizedDescriptionKey: "Narrow preview: \(String(describing: narrowFold))"])
                    }
                    evidence["foldSurvivesResize"] = true
                    evidence["messagePreviewLines"] = previewLines
                    evidence["expandedTextSelectable"] = true
                    let narrowBubbles = try await view.callAsyncJavaScript(bubbleLayout, arguments: [:], in: nil, contentWorld: .page)
                    guard let measured = narrowBubbles as? [String: Any] else {
                        throw NSError(domain: "LabPilot verification", code: 14, userInfo: [NSLocalizedDescriptionKey: "Narrow bubbles: \(String(describing: narrowBubbles))"])
                    }
                    evidence["teamDensityWide"] = wideTeamDensity
                    evidence["teamDensityNarrow"] = measured
                    evidence["wideAndNarrowBubbleSides"] = true
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Message-Narrow.png"))
                    _ = try await view.evaluateJavaScript("document.querySelector('.team-inspector-toggle').click()")
                    try? await Task.sleep(for: .milliseconds(180))
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Narrow-Tasks.png"))
                    _ = try await view.evaluateJavaScript("document.querySelector('.team-close-inspector').click()")
                    window.setContentSize(NSSize(width: 1280, height: 820))
                    window.contentView?.layoutSubtreeIfNeeded()
                    try await Task.sleep(for: .milliseconds(200))
                    evidence["teamReadingWide"] = try await view.callAsyncJavaScript(verification,
                        arguments: ["restart": restart, "readingWidth": 1280], in: nil, contentWorld: .page)
                    snapshot.rect = view.bounds
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Reading-Wide.png"))
                    let markerScript = """
                        const log = document.querySelector('.team-transcript');
                        const marker = [...log.querySelectorAll('.team-answer > p')].find(body => body.textContent.includes('角色回应-77'));
                        return marker.getBoundingClientRect().top - log.getBoundingClientRect().top;
                        """
                    let before = try await view.callAsyncJavaScript(markerScript, arguments: [:], in: nil, contentWorld: .page)
                    window.setContentSize(NSSize(width: 760, height: 568))
                    window.contentView?.layoutSubtreeIfNeeded()
                    try await Task.sleep(for: .milliseconds(250))
                    let after = try await view.callAsyncJavaScript(markerScript, arguments: [:], in: nil, contentWorld: .page)
                    guard let before = before as? Double, let after = after as? Double, abs(after - before) <= 2 else {
                        throw NSError(domain: "LabPilot verification", code: 16,
                            userInfo: [NSLocalizedDescriptionKey: "Reading marker after resize: \(String(describing: before)) → \(String(describing: after))"])
                    }
                    evidence["readingResizeDelta"] = after - before
                    evidence["teamReadingNarrow"] = try await view.callAsyncJavaScript(verification,
                        arguments: ["restart": restart, "readingWidth": 760], in: nil, contentWorld: .page)
                    snapshot.rect = view.bounds
                    try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Team-Reading-Narrow.png"))
                    let returned = try await view.callAsyncJavaScript("""
                        const latest = document.querySelector('.team-return-latest button');
                        const log = document.querySelector('.team-transcript');
                        latest.focus({preventScroll: true});
                        latest.click();
                        await new Promise(resolve => setTimeout(resolve, 120));
                        return !document.querySelector('.team-return-latest')
                            && log.scrollHeight - log.clientHeight - log.scrollTop <= 2 && document.activeElement === log;
                        """, arguments: [:], in: nil, contentWorld: .page)
                    guard returned as? Bool == true else {
                        throw NSError(domain: "LabPilot verification", code: 16, userInfo: [NSLocalizedDescriptionKey: "Return to latest failed"])
                    }
                    evidence["explicitReturnToLatest"] = true
                }
                window.setContentSize(NSSize(width: 1280, height: 820))
                window.contentView?.layoutSubtreeIfNeeded()
                _ = try await view.evaluateJavaScript("""
                    document.querySelector('button[aria-label="运行中心"]').click();
                    """)
                let center = try await view.callAsyncJavaScript("""
                    const deadline = Date.now() + 5000;
                    while (!document.querySelector('.desktop-runs nav')) {
                        if (Date.now() >= deadline) return false;
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                    [...document.querySelectorAll('.desktop-runs nav button')].find(button => button.textContent === '已结束').click();
                    while (!document.querySelector('.desktop-run-list li')) {
                        if (Date.now() >= deadline) return false;
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                    return true;
                    """, arguments: [:], in: nil, contentWorld: .page)
                guard center as? Bool == true else { throw CocoaError(.fileReadCorruptFile) }
                snapshot.rect = view.bounds
                try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("RunCenter.png"))
                evidence["runCenterScreenshot"] = true
                let dialogue = try await view.callAsyncJavaScript("""
                    document.querySelector('.run-panel-close').click();
                    document.querySelector('.desktop-spaces button[aria-label="普通对话"]').click();
                    const end = Date.now() + 5000;
                    while (!document.querySelector('.desktop-dialogue-surface:not([hidden]) .composer')) {
                        if (Date.now() >= end) return false;
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                    return !document.querySelector('.desktop-team-surface:not([hidden]), .workbench-reports, .desktop-runs[open]')
                        && !!document.querySelector('.desktop-run-trigger[aria-expanded=false]');
                    """, arguments: [:], in: nil, contentWorld: .page)
                guard dialogue as? Bool == true else { throw CocoaError(.fileReadCorruptFile) }
                try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Dialogue.png"))
                window.setContentSize(NSSize(width: 760, height: 568))
                window.contentView?.layoutSubtreeIfNeeded()
                try? await Task.sleep(for: .milliseconds(250))
                let narrowDialogue = try await view.evaluateJavaScript("""
                    (() => {
                        const root = document.querySelector('.desktop-dialogue-surface:not([hidden])');
                        const draft = root.querySelector('.composer textarea');
                        const send = root.querySelector('.send-button').getBoundingClientRect();
                        const box = draft.getBoundingClientRect();
                        const hit = document.elementFromPoint(box.left + 12, box.top + 12);
                        return innerWidth <= 775 && root.scrollWidth <= root.clientWidth + 1
                            && draft.contains(hit) && send.bottom <= innerHeight && !document.querySelector('.workbench-reports')
                            && !!document.querySelector('.desktop-run-trigger[aria-expanded=false]');
                    })()
                    """)
                guard narrowDialogue as? Bool == true else { throw CocoaError(.fileReadCorruptFile) }
                snapshot.rect = view.bounds
                try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("DialogueNarrow.png"))
                let restored = try await view.callAsyncJavaScript("""
                    document.querySelector('.desktop-spaces button[aria-label="团队"]').click();
                    const end = Date.now() + 5000;
                    while (!document.querySelector('.desktop-team-surface:not([hidden])')) {
                        if (Date.now() >= end) return false;
                        await new Promise(resolve => setTimeout(resolve, 100));
                    }
                    return true;
                    """, arguments: [:], in: nil, contentWorld: .page)
                guard restored as? Bool == true else { throw CocoaError(.fileReadCorruptFile) }
                evidence["narrowDialogue"] = "760x568, composer clickable, team controls hidden"
                try JSONSerialization.data(withJSONObject: evidence).write(to: state.appendingPathComponent("window-evidence.json"), options: .atomic)
            } catch {
                let snapshot = WKSnapshotConfiguration()
                snapshot.rect = view.bounds
                try? await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Failure.png"))
                try? String(describing: error).write(to: state.appendingPathComponent("window-error.log"),
                    atomically: true, encoding: .utf8)
            }
        }
    }

    private func verifyOnboarding(_ view: WKWebView, state: URL, mode: String) async throws {
        guard let script = Bundle.main.url(forResource: "verify-onboarding", withExtension: "js") else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let address: String
        let stages: [String]
        let restart = FileManager.default.fileExists(atPath: state.appendingPathComponent("restart").path)
        if mode == "offline-example" {
            address = ""
            stages = ["example-review", "example-setup"]
        } else {
            guard let port = Int(try String(contentsOf: state.appendingPathComponent("mock-port"), encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines)), (1...65535).contains(port) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            address = "http://127.0.0.1:\(port)/v1"
            stages = restart ? ["restart"] : mode == "unavailable" ? ["open", "unavailable"] : ["open", "invalid", "save", "reply"]
        }
        let source = try String(contentsOf: script, encoding: .utf8)
        var evidence = [String: Any]()
        for stage in stages {
            let result = try await view.callAsyncJavaScript(source,
                arguments: ["mode": mode, "stage": stage, "address": address],
                in: nil, contentWorld: .page)
            evidence[stage] = result
            if !restart && stage != "save" {
                let snapshot = WKSnapshotConfiguration()
                snapshot.rect = view.bounds
                try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Onboarding-\(stage).png"))
            }
        }
        try JSONSerialization.data(withJSONObject: evidence, options: [.prettyPrinted, .sortedKeys])
            .write(to: state.appendingPathComponent("window-evidence.json"), options: .atomic)
    }

    private func verifyTerminal(_ view: WKWebView, state: URL, mode: String) async throws {
        guard let script = Bundle.main.url(forResource: "verify-terminal-ui", withExtension: "js") else {
            throw CocoaError(.fileNoSuchFile)
        }
        let source = try String(contentsOf: script, encoding: .utf8)
        let restart = FileManager.default.fileExists(atPath: state.appendingPathComponent("restart").path)
        let stages = mode == "terminal-baseline" ? ["baseline-blocked", "baseline-command"] :
            restart ? ["restored"] : ["light", "dark", "narrow", "scope", "team-empty"]
        var evidence = [String: Any]()
        for stage in stages {
            if stage == "narrow" {
                window.setContentSize(NSSize(width: 760, height: 568))
                window.contentView?.layoutSubtreeIfNeeded()
            }
            let activity = try await view.callAsyncJavaScript(source,
                arguments: ["mode": mode, "stage": stage], in: nil, contentWorld: .page)
            var details = activity as? [String: Any] ?? [:]
            let effective = window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? "dark" : "light"
            details["nativeAppearance"] = effective
            if ["light", "dark", "restored"].contains(stage) && effective != (stage == "dark" ? "dark" : "light") {
                throw CocoaError(.fileReadCorruptFile)
            }
            evidence[stage] = details
            let snapshot = WKSnapshotConfiguration()
            snapshot.rect = view.bounds
            try await saveSnapshot(view, config: snapshot, to: state.appendingPathComponent("Terminal-\(stage).png"))
        }
        evidence["nativeAppearance"] = window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? "dark" : "light"
        if restart && mode == "terminal-release" && evidence["nativeAppearance"] as? String != "light" {
            throw CocoaError(.fileReadCorruptFile)
        }
        try JSONSerialization.data(withJSONObject: evidence, options: [.prettyPrinted, .sortedKeys])
            .write(to: state.appendingPathComponent("window-evidence.json"), options: .atomic)
    }

    private func saveSnapshot(_ view: WKWebView, config: WKSnapshotConfiguration, to url: URL) async throws {
        let image = try await view.takeSnapshot(configuration: config)
        guard let tiff = image.tiffRepresentation,
            let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        try png.write(to: url, options: .atomic)
    }
}

// Only installed for --verify. The reading fixture waits for WebKit to observe each stream phase.
@MainActor
private final class ReadingFixture: NSObject, WKScriptMessageHandlerWithReply {
    let state: URL
    let origin: URL

    init(state: URL, origin: URL) {
        self.state = state
        self.origin = origin
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void) {
        let source = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, source.host == "127.0.0.1",
            source.protocol == "http", source.port == origin.port,
            let step = message.body as? String,
            ["wide-ready", "wide-chunk", "narrow-ready", "narrow-chunk"].contains(step) else {
            replyHandler(nil, "Unexpected reading verification step")
            return
        }
        do {
            try Data().write(to: state.appendingPathComponent("reading-" + step), options: .atomic)
            replyHandler(true, nil)
        } catch {
            replyHandler(nil, "Could not acknowledge reading step " + step)
        }
    }
}

@main
struct LabPilot {
    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = Desktop()
        app.delegate = delegate
        app.run()
    }
}
