"""原生窗口到共享运行时的私有管道，不实现 DSH 安装或插件管理。"""
import json
import os
from pathlib import Path
import subprocess
import threading


class Runtime:
    def __init__(self, event):
        self.event = event
        self.process = None
        self.stopping = False
        self.lock = threading.Lock()
        self.state = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local/state")) / "dsh-desktop"
        self.data = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "dsh-desktop"
        self.home = Path(os.environ.get("DSH_HOME", self.data / "dsh"))
        self.log_path = self.state / "server.log"

    def start(self):
        try:
            self.state.mkdir(parents=True, exist_ok=True, mode=0o700)
            root = Path(__file__).resolve().parent
            with (self.state / "desktop.log").open("a", encoding="utf-8") as log:
                with self.lock:
                    if self.stopping:
                        return
                    self.process = subprocess.Popen(
                        [str(root / "node/bin/node"), str(root / "runtime.mjs"),
                         str(self.data), str(self.state), str(self.home)],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log,
                        text=True, bufsize=1,
                    )
                for line in self.process.stdout:
                    self.event(json.loads(line))
                code = self.process.wait()
                if not self.stopping:
                    self.event({"type": "error", "message": f"桌面运行时退出（{code}）。日志：{self.state / 'desktop.log'}"})
        except Exception as error:
            if not self.stopping:
                self.event({"type": "error", "message": f"无法启动 DSH：{error}"})

    def command(self, action, **values):
        with self.lock:
            if self.process and self.process.poll() is None and not self.stopping:
                self.process.stdin.write(json.dumps({"action": action, **values}) + "\n")
                self.process.stdin.flush()

    def stop(self):
        with self.lock:
            self.stopping = True
            child = self.process
        if child is None or child.poll() is not None:
            return
        child.terminate()
        try:
            child.wait(timeout=12)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
