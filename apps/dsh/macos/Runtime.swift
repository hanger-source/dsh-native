import Foundation
import Darwin

// AppKit 只收发原生命令与状态；安装、服务和更新都由共享运行时负责。
final class Runtime {
    let data: URL
    let state: URL
    private var process: Process?
    private var input: FileHandle?
    private var stopping = false
    var onEvent: (([String: Any]) -> Void)?

    init() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        data = support.appendingPathComponent("DSH Desktop")
        state = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DSH Desktop")
    }

    func start() {
        do {
            try FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
            let resources = Bundle.main.resourceURL!
            let child = Process()
            let incoming = Pipe()
            let outgoing = Pipe()
            child.executableURL = resources.appendingPathComponent("node/bin/node")
            let home = ProcessInfo.processInfo.environment["DSH_HOME"]
                ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".dsh").path
            child.arguments = [resources.appendingPathComponent("runtime.mjs").path, data.path, state.path, home]
            child.standardInput = incoming
            child.standardOutput = outgoing
            let logURL = state.appendingPathComponent("desktop.log")
            if !FileManager.default.fileExists(atPath: logURL.path) {
                FileManager.default.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
            }
            let log = try FileHandle(forWritingTo: logURL)
            try log.seekToEnd()
            child.standardError = log
            input = incoming.fileHandleForWriting
            process = child
            try child.run()
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                var pending = Data()
                let output = outgoing.fileHandleForReading
                while true {
                    let chunk = output.availableData
                    if chunk.isEmpty { break }
                    pending.append(chunk)
                    while let newline = pending.firstIndex(of: 10) {
                        let line = pending.subdata(in: 0..<newline)
                        pending.removeSubrange(0...newline)
                        do {
                            let event = try JSONSerialization.jsonObject(with: line) as! [String: Any]
                            DispatchQueue.main.async { self?.onEvent?(event) }
                        } catch {
                            DispatchQueue.main.async { self?.onEvent?(["type": "error", "message": "运行时状态无法解析：\(error)"]) }
                        }
                    }
                }
                child.waitUntilExit()
                try? log.close()
                DispatchQueue.main.async {
                    guard let self, !self.stopping else { return }
                    self.onEvent?(["type": "error", "message": "桌面运行时退出（\(child.terminationStatus)）。日志：\(self.state.path)"])
                }
            }
        } catch {
            onEvent?(["type": "error", "message": "无法启动 Harness：\(error.localizedDescription)"])
        }
    }

    func command(_ action: String, channel: String? = nil, values: [String: Any] = [:]) {
        guard let process, process.isRunning, let input, !stopping else { return }
        var command = values
        command["action"] = action
        if let channel { command["channel"] = channel }
        do {
            var data = try JSONSerialization.data(withJSONObject: command)
            data.append(10)
            try input.write(contentsOf: data)
        } catch {
            onEvent?(["type": "error", "message": "无法发送原生命令：\(error.localizedDescription)"])
        }
    }

    func stop(_ completion: @escaping () -> Void) {
        stopping = true
        guard let process, process.isRunning else { DispatchQueue.main.async { completion() }; return }
        process.terminate()
        DispatchQueue.global().async {
            let deadline = Date().addingTimeInterval(12)
            while process.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            process.waitUntilExit()
            DispatchQueue.main.async { completion() }
        }
    }
}
