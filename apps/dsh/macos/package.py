"""构建紧凑的安装镜像，并验证实际分发内容与安装后的原生 App。"""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import stat
import struct
import subprocess
import sys
import tempfile


source = Path(sys.argv[1]).resolve()
output = Path(sys.argv[2]).resolve()
if sys.platform != "darwin" or not source.is_dir() or output.exists():
    raise RuntimeError("需要 macOS、现有 App 和尚不存在的 DMG 输出路径")
work = Path(tempfile.mkdtemp(prefix=".dmg-build-", dir=output.parent))
stage = work / "root"
stage.mkdir()
subprocess.run(["ditto", str(source), str(stage / "DSH.app")], check=True)
(stage / "Applications").symlink_to("/Applications")
raw = work / "staging.dmg"
# 文件系统和压缩分开处理；单个压缩写入者连续生成最终数据区。
subprocess.run(["hdiutil", "create", "-srcfolder", str(stage), "-volname", "DSH Desktop",
                "-fs", "HFS+", "-format", "UDRW", str(raw)], check=True)
subprocess.run(["hdiutil", "convert", str(raw), "-format", "UDZO", "-imagekey",
                "zlib-level=9", "-tasks", "1", "-o", str(output)], check=True)
subprocess.run(["hdiutil", "verify", str(output)], check=True)

# 镜像的逻辑长度不能靠文件系统稀疏区或未引用字节虚增。
with output.open("rb") as image:
    image.seek(-512, 2)
    footer = image.read(512)
    if footer[:4] != b"koly":
        raise RuntimeError("缺少 UDIF 镜像尾部")
    fork_start, fork_length = struct.unpack_from(">QQ", footer, 24)
    xml_start, xml_length = struct.unpack_from(">QQ", footer, 216)
    image.seek(xml_start)
    metadata = plistlib.loads(image.read(xml_length))
    ranges = []
    for partition in metadata["resource-fork"]["blkx"]:
        block = partition["Data"]
        start, = struct.unpack_from(">Q", block, 24)
        count, = struct.unpack_from(">I", block, 200)
        for index in range(count):
            _, _, _, _, offset, length = struct.unpack_from(">IIQQQQ", block, 204 + index * 40)
            if length:
                ranges.append((fork_start + start + offset, fork_start + start + offset + length))
    end = fork_start
    unused = 0
    for first, last in sorted(ranges):
        if first < fork_start or last > fork_start + fork_length:
            raise RuntimeError("镜像数据块越界")
        unused += max(0, first - end)
        end = max(end, last)
    unused += fork_start + fork_length - end
    if unused > 1024 * 1024:
        raise RuntimeError(f"DMG 包含 {unused} 字节未引用数据，拒绝发布")


def manifest(directory):
    """比较路径、权限、链接目标与完整文件内容，不跟随符号链接。"""
    result = {}

    def visit(parent):
        for item in parent.iterdir():
            info = item.lstat()
            mode = stat.S_IMODE(info.st_mode)
            relative = str(item.relative_to(directory))
            if item.is_symlink():
                result[relative] = ("link", mode, os.readlink(item))
            elif item.is_dir():
                result[relative] = ("directory", mode)
                visit(item)
            elif item.is_file():
                with item.open("rb") as incoming:
                    digest = hashlib.sha256()
                    while chunk := incoming.read(1024 * 1024):
                        digest.update(chunk)
                result[relative] = ("file", mode, digest.hexdigest())
            else:
                raise RuntimeError(f"不支持的 App 内容：{item}")

    visit(directory)
    return result


mount = work / "mounted"
mount.mkdir()
installed = work / "installed" / "DSH.app"
subprocess.run(["hdiutil", "attach", str(output), "-readonly", "-nobrowse", "-mountpoint", str(mount)], check=True)
try:
    if os.readlink(mount / "Applications") != "/Applications":
        raise RuntimeError("缺少正确的 Applications 安装快捷方式")
    expected = manifest(source)
    if manifest(mount / "DSH.app") != expected:
        raise RuntimeError("镜像中的 App 内容与构建产物不一致")
    installed.parent.mkdir()
    subprocess.run(["ditto", str(mount / "DSH.app"), str(installed)], check=True)
finally:
    subprocess.run(["hdiutil", "detach", str(mount)], check=True)
if manifest(installed) != expected:
    raise RuntimeError("从 DMG 安装后的 App 内容不一致")
subprocess.run(["codesign", "--verify", "--deep", "--strict", str(installed)], check=True)
result = subprocess.run([str(installed / "Contents/MacOS/DSHApp"), "--smoke-test"],
                        env={**os.environ, "DSH_HOME": str(work / "smoke-home")},
                        capture_output=True, text=True, timeout=120)
print(result.stdout, end="")
if result.returncode or "DSH_DESKTOP_SMOKE_OK" not in result.stdout:
    raise RuntimeError(f"从 DMG 安装后的原生页面验收失败：{result.stderr}")
print(json.dumps({"dmg": str(output), "bytes": output.stat().st_size,
                  "unreferencedBytes": unused, "appEntries": len(expected), "work": str(work)}))
