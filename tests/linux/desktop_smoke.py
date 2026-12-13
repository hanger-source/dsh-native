"""运行已安装的原生窗口，验收真实页面和退出后的进程清理。"""
import os
from pathlib import Path
import subprocess
import sys
import tempfile


launcher = Path(sys.argv[1] if len(sys.argv) > 1 else "/usr/bin/dsh-desktop").resolve()
runtime = launcher.parent.parent / "lib/dsh-desktop"
bundled_bin = runtime / "node/bin"
for program in ("node", "npm", "pnpm"):
    version = subprocess.check_output([bundled_bin / program, "--version"], text=True,
                                      env={**os.environ, "PATH": f"{bundled_bin}:/usr/bin"})
    print(f"{program} {version.strip()}", flush=True)

with tempfile.TemporaryDirectory(prefix="dsh-desktop-smoke-") as directory:
    env = {**os.environ, "XDG_DATA_HOME": f"{directory}/data",
           "XDG_STATE_HOME": f"{directory}/state", "XDG_CACHE_HOME": f"{directory}/cache",
           "DSH_HOME": f"{directory}/data/dsh-desktop/dsh"}
    child = subprocess.Popen([launcher, "--smoke-test"], env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        output, _ = child.communicate(timeout=120)
    except subprocess.TimeoutExpired:
        child.terminate()
        output, _ = child.communicate(timeout=15)
        raise RuntimeError(f"原生窗口验收超时：\n{output}")
    log = Path(directory, "state/dsh-desktop/server.log")
    if child.returncode or "DSH_DESKTOP_SMOKE_OK" not in output:
        raise RuntimeError(f"原生窗口验收失败：\n{output}\n{log.read_text() if log.exists() else '未生成日志'}")
    profile = Path(directory, "data/dsh-desktop/dsh")
    assert profile.exists(), "DSH 没有创建独立数据目录"
    for config in profile.rglob("cordis*.yml"):
        assert "@hanger" not in config.read_text(), f"存在额外绑定插件：{config}"
    processes = subprocess.check_output(["ps", "-eo", "args="], text=True)
    assert str(runtime / "runtime.mjs") not in processes, "窗口关闭后管理进程仍在运行"
    assert str(runtime / "runtime/node_modules/@deepseek-ai/dsh/lib/bin.js") not in processes, "窗口关闭后 DSH 仍在运行"
    assert "?token=<redacted>" in log.read_text(), "没有观察到真实鉴权启动"
    print("已验证：官方 DSH 启动、WebKit 鉴权与页面渲染、独立 profile、无 Hang 插件、退出清理。")
