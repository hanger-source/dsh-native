import AppKit

// 这里只识别物理按键；有效绑定与命令执行分别归官方协议、页面注册表负责。
final class DesktopKeyboard {
    var revision: String?
    var bindings: [[String: Any]] = []
    var recording = false
    private var held = Set<String>()
    private var monitor: Any?

    init(window: NSWindow, send: @escaping ([String: Any]) -> Void) {
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp, .flagsChanged]) { [weak self, weak window] event in
            guard let self, let window, event.window === window, window.isKeyWindow else { return event }
            if event.type == .flagsChanged { self.held.removeAll(); return event }
            guard let code = Self.codes[event.keyCode] else { return event }
            if event.type == .keyUp { self.held.remove(code); return event }
            guard let revision = self.revision, !self.recording,
                  (window.firstResponder as? NSTextInputClient)?.hasMarkedText() != true else { return event }
            self.held.insert(code)
            let flags = event.modifierFlags
            let modifiers = [
                ("control", NSEvent.ModifierFlags.control), ("alt", .option),
                ("shift", .shift), ("meta", .command),
            ].compactMap { flags.contains($0.1) ? $0.0 : nil }
            let candidates = self.bindings.filter { binding in
                guard let first = binding["code"] as? String, binding["modifiers"] as? [String] == modifiers else { return false }
                return first == code || binding["secondCode"] as? String == code
            }
            guard !candidates.isEmpty else { return event }
            guard let binding = candidates.first(where: { binding in
                guard let second = binding["secondCode"] as? String else { return true }
                return self.held.contains(binding["code"] as! String) && self.held.contains(second)
            }) else { return nil }
            var input: [String: Any] = [
                "kind": "keyboard", "frameName": "", "revision": revision,
                "code": binding["code"]!, "control": flags.contains(.control),
                "alt": flags.contains(.option), "shift": flags.contains(.shift),
                "meta": flags.contains(.command), "repeat": event.isARepeat,
            ]
            if let second = binding["secondCode"] { input["secondCode"] = second }
            send(input)
            return nil
        }
    }

    func reset() {
        revision = nil
        bindings = []
        recording = false
        held.removeAll()
    }

    func releaseKeys() { held.removeAll() }

    deinit { if let monitor { NSEvent.removeMonitor(monitor) } }

    private static let codes: [UInt16: String] = [
        0: "KeyA", 1: "KeyS", 2: "KeyD", 3: "KeyF", 4: "KeyH", 5: "KeyG",
        6: "KeyZ", 7: "KeyX", 8: "KeyC", 9: "KeyV", 11: "KeyB",
        12: "KeyQ", 13: "KeyW", 14: "KeyE", 15: "KeyR", 16: "KeyY", 17: "KeyT",
        18: "Digit1", 19: "Digit2", 20: "Digit3", 21: "Digit4", 22: "Digit6", 23: "Digit5",
        24: "Equal", 25: "Digit9", 26: "Digit7", 27: "Minus", 28: "Digit8", 29: "Digit0",
        30: "BracketRight", 31: "KeyO", 32: "KeyU", 33: "BracketLeft", 34: "KeyI",
        35: "KeyP", 36: "Enter", 37: "KeyL", 38: "KeyJ", 39: "Quote", 40: "KeyK",
        41: "Semicolon", 42: "Backslash", 43: "Comma", 44: "Slash", 45: "KeyN",
        46: "KeyM", 47: "Period", 48: "Tab", 49: "Space", 50: "Backquote",
        51: "Backspace", 53: "Escape", 64: "F17", 79: "F18", 80: "F19", 90: "F20",
        96: "F5", 97: "F6", 98: "F7", 99: "F3", 100: "F8", 101: "F9",
        103: "F11", 105: "F13", 106: "F16", 107: "F14", 109: "F10", 111: "F12",
        113: "F15", 117: "Delete", 118: "F4", 120: "F2", 122: "F1",
        123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp",
    ]
}
