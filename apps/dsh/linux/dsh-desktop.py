#!/usr/bin/python
"""GTK 4 + WebKitGTK 6.0 的 DSH 原生 Linux 壳。"""
import os
from pathlib import Path
import signal
import sys
import threading
from urllib.parse import urlsplit

import gi

gi.require_version("Gdk", "4.0")
gi.require_version("Gtk", "4.0")
gi.require_version("WebKit", "6.0")
from gi.repository import Gdk, Gio, GLib, Gtk, WebKit

from runtime import Runtime


APP_ID = "com.hanger.DSHDesktop"
TITLEBAR_HEIGHT = 32


class Desktop(Gtk.Application):
    def __init__(self, smoke=False):
        super().__init__(application_id=APP_ID)
        self.smoke = smoke
        self.window = None
        self.origin = None
        self.loaded = False
        self.failed = False
        self.runtime = Runtime(lambda event: GLib.idle_add(self.runtime_event, event))
        self.update_state = {"phase": "starting"}
        self.manual_check = False
        self.update_dialog = None
        self.connect("activate", self.activate_window)
        self.connect("shutdown", lambda *_: self.runtime.stop())

    def activate_window(self, *_):
        if self.window:
            self.window.present()
            return
        self.window = Gtk.ApplicationWindow(application=self, title="DeepSeek Harness")
        self.window.set_icon_name(APP_ID)
        self.window.set_default_size(1200, 820)
        self.window.add_css_class("dsh-window")
        # Keep the GTK frame and resize edges while drawing the controls over the page.
        self.window.set_titlebar(Gtk.Box())
        self.install_titlebar_style()
        self.content = Gtk.Overlay()
        self.window.set_child(self.content)
        self.titlebar = Gtk.WindowHandle(valign=Gtk.Align.START, height_request=TITLEBAR_HEIGHT)
        self.titlebar.add_css_class("dsh-titlebar")
        controls = Gtk.WindowControls(side=Gtk.PackType.END, halign=Gtk.Align.END,
                                     valign=Gtk.Align.CENTER, margin_end=8)
        controls.set_decoration_layout(":minimize,maximize,close")
        bar = Gtk.Box()
        self.menu = Gtk.MenuButton(icon_name="open-menu-symbolic", margin_start=8)
        popover = Gtk.Popover()
        menu = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8,
                       margin_top=12, margin_bottom=12, margin_start=12, margin_end=12)
        self.update_label = Gtk.Label(label="正在启动…", xalign=0)
        menu.append(self.update_label)
        self.check_button = Gtk.Button(label="检查更新…", sensitive=False)
        self.check_button.connect("clicked", self.check_updates)
        menu.append(self.check_button)
        self.channel_buttons = []
        for channel, label in (("stable", "正式版"), ("preview", "预览版")):
            button = Gtk.CheckButton(label=label)
            if self.channel_buttons:
                button.set_group(self.channel_buttons[0])
            button.connect("toggled", self.channel_changed, channel)
            self.channel_buttons.append(button)
            menu.append(button)
        popover.set_child(menu)
        self.menu.set_popover(popover)
        bar.append(self.menu)
        self.update_button = Gtk.Button(label="有可用更新", visible=False)
        self.update_button.connect("clicked", lambda *_: self.show_update())
        bar.append(self.update_button)
        bar.append(Gtk.Box(hexpand=True))
        bar.append(controls)
        self.titlebar.set_child(bar)
        self.content.add_overlay(self.titlebar)
        self.message = Gtk.Label(label="正在启动 DeepSeek Harness…", wrap=True, selectable=True)
        self.message.set_margin_start(32)
        self.message.set_margin_end(32)
        self.content.set_child(self.message)
        self.window.present()
        self.window.connect("notify::is-active", lambda window, *_: self.runtime.command("wake") if window.is_active() and self.loaded else None)
        threading.Thread(target=self.runtime.start, daemon=True).start()
        GLib.timeout_add_seconds(90, self.startup_timeout)

    def install_titlebar_style(self):
        style = Gtk.CssProvider()
        style.load_from_string("""
            .dsh-window > .titlebar {
                min-height: 0;
                padding: 0;
                margin: 0;
                border: 0;
                box-shadow: none;
                background: transparent;
            }
            .dsh-titlebar windowcontrols button {
                color: #777780;
                background: transparent;
                border: 0;
                box-shadow: none;
                padding: 0;
                min-width: 26px;
                min-height: 26px;
            }
            .dsh-titlebar windowcontrols button:hover {
                background: alpha(#777780, 0.17);
            }
            .dsh-titlebar windowcontrols button.close:hover {
                background: #c42b36;
                color: white;
            }
        """)
        Gtk.StyleContext.add_provider_for_display(
            Gdk.Display.get_default(), style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
        )

    def startup_timeout(self):
        if not self.loaded and not self.failed:
            self.error(f"DSH 启动超时。日志：{self.runtime.log_path}")
        return GLib.SOURCE_REMOVE

    def runtime_event(self, event):
        if event["type"] == "ready":
            self.ready(event["url"])
        elif event["type"] == "error":
            self.error(event["message"])
        elif event["type"] == "update":
            self.update_state = event
            phase = event["phase"]
            self.updating_channel = True
            for button, channel in zip(self.channel_buttons, ("stable", "preview")):
                button.set_active(event["channel"] == channel)
                button.set_sensitive(phase not in ("downloading", "ready", "installing", "checking"))
            self.updating_channel = False
            self.check_button.set_sensitive(phase != "installing")
            self.update_label.set_text(f"Harness {event['currentVersion']}")
            labels = {"checking": "正在检查更新…", "available": "有可用更新", "downloading": "正在下载更新…", "ready": "重启并更新…", "installing": "正在更新…", "error": "更新失败"}
            self.update_button.set_label(labels.get(phase, "检查更新…"))
            self.update_button.set_visible(phase in labels and (phase != "checking" or self.manual_check))
            if self.manual_check and phase != "checking":
                self.manual_check = False
                self.show_update()
            elif phase == "ready" and not self.smoke:
                self.show_update()
        return GLib.SOURCE_REMOVE

    def check_updates(self, *_):
        self.menu.popdown()
        if self.update_state["phase"] in ("downloading", "ready", "installing"):
            self.show_update()
        else:
            self.manual_check = True
            self.update_button.set_label("正在检查更新…")
            self.update_button.set_visible(True)
            self.runtime.command("check")

    def channel_changed(self, button, channel):
        if not getattr(self, "updating_channel", False) and button.get_active():
            self.manual_check = True
            self.runtime.command("channel", channel=channel)

    def show_update(self):
        if self.update_dialog:
            return
        state = self.update_state
        phase = state["phase"]
        version = state.get("version", "")
        title, detail, buttons, action = "已是最新版本", f"当前 Harness 版本：{state.get('currentVersion', '')}", ["好"], None
        if phase == "available":
            title, detail, buttons, action = "有可用更新", f"Harness {version}\n当前版本：{state['currentVersion']}\n下载期间可以继续使用。", ["稍后", "下载更新"], "download"
        elif phase == "ready":
            title, detail, buttons, action = "更新已准备好", f"Harness {version}\n重启服务将中断正在运行的任务。未发送的输入请先保存。", ["稍后", "重启并更新"], "install"
        elif phase == "downloading":
            title, detail = "正在下载更新", f"Harness {version}\n你可以继续使用，下载完成后会通知你。"
        elif phase == "installing":
            title, detail = "正在更新", "正在重启 Harness 服务…"
        elif phase == "checking":
            title, detail = "正在检查更新", "请稍候…"
        elif phase == "error":
            title, detail = "更新失败", f"{state['message']}\n日志：{self.runtime.state}"
        dialog = Gtk.AlertDialog(message=title, detail=detail, buttons=buttons,
                                 cancel_button=0, default_button=len(buttons) - 1)
        self.update_dialog = dialog

        def chosen(dialog, result):
            self.update_dialog = None
            try:
                response = dialog.choose_finish(result)
                if action and response == 1 and self.update_state == state:
                    self.runtime.command(action)
            except GLib.Error:
                pass
        dialog.choose(self.window, None, chosen)

    def error(self, message):
        self.failed = True
        print(message, file=sys.stderr, flush=True)
        self.message.set_text(message)
        self.content.set_child(self.message)
        if self.smoke:
            self.quit()
        return GLib.SOURCE_REMOVE

    def ready(self, url):
        if self.failed:
            return GLib.SOURCE_REMOVE
        self.origin = urlsplit(url)[:2]
        if hasattr(self, "web"):
            self.web.load_uri(url)
            return GLib.SOURCE_REMOVE
        cache = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "dsh-desktop/webkit"
        session = WebKit.NetworkSession.new(str(self.runtime.data / "webkit"), str(cache))
        content_manager = WebKit.UserContentManager()
        # 壳固定视口，各个页面面板负责自己的滚动。
        content_manager.add_style_sheet(WebKit.UserStyleSheet.new(f"""
            html {{
                overflow: hidden !important;
            }}
            body {{
                background-color: var(--dsw-alias-bg-base) !important;
                position: relative;
                overflow: clip !important;
            }}
            #root {{
                box-sizing: border-box !important;
                position: absolute !important;
                inset: {TITLEBAR_HEIGHT}px 0 0 !important;
                height: auto !important;
                contain: layout;
                overflow: clip !important;
            }}
        """, WebKit.UserContentInjectedFrames.TOP_FRAME, WebKit.UserStyleLevel.USER, None, None))
        self.web = WebKit.WebView(network_session=session, user_content_manager=content_manager)
        self.web.connect("decide-policy", self.decide_policy)
        self.web.connect("load-changed", self.load_changed)
        self.web.connect("load-failed", self.load_failed)
        self.web.connect("web-process-terminated", lambda *_: self.error("页面进程退出，请重新启动 DSH Desktop。"))
        self.content.set_child(self.web)
        self.web.load_uri(url)
        return GLib.SOURCE_REMOVE

    def decide_policy(self, web, decision, kind):
        if kind not in (WebKit.PolicyDecisionType.NAVIGATION_ACTION, WebKit.PolicyDecisionType.NEW_WINDOW_ACTION):
            return False
        uri = decision.get_navigation_action().get_request().get_uri()
        parts = urlsplit(uri)
        if parts[:2] == self.origin:
            if kind == WebKit.PolicyDecisionType.NEW_WINDOW_ACTION:
                decision.ignore()
                web.load_uri(uri)
                return True
            return False
        decision.ignore()
        if parts.scheme in ("https", "http", "mailto"):
            try:
                Gio.AppInfo.launch_default_for_uri(uri, None)
            except GLib.Error as error:
                print(f"无法打开外部链接：{error}", file=sys.stderr)
        return True

    def load_failed(self, web, event, uri, error):
        self.error(f"无法载入 DSH 页面：{error.message}")
        return True

    def load_changed(self, web, event):
        if event != WebKit.LoadEvent.FINISHED or self.failed:
            return
        self.loaded = True
        if self.smoke:
            GLib.timeout_add_seconds(5, self.check_page)

    def check_page(self):
        self.web.evaluate_javascript(
            "JSON.stringify({text:document.body.innerText, html:document.documentElement.outerHTML})",
            -1, None, None, None, self.checked_page, None,
        )
        return GLib.SOURCE_REMOVE

    def checked_page(self, web, result, _):
        import json
        try:
            value = json.loads(web.evaluate_javascript_finish(result).to_string())
            if len(value["text"].strip()) < 20:
                raise RuntimeError("页面没有渲染可见内容")
            if "@hanger" in value["html"]:
                raise RuntimeError("页面含有额外绑定的 Hang 插件")
            print("DSH_DESKTOP_SMOKE_OK", flush=True)
        except Exception as error:
            self.failed = True
            print(f"页面验收失败：{error}", file=sys.stderr, flush=True)
        self.quit()


if __name__ == "__main__":
    smoke = "--smoke-test" in sys.argv
    app = Desktop(smoke)
    for sig in (signal.SIGINT, signal.SIGTERM):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, lambda: (app.quit(), False)[1])
    status = app.run([sys.argv[0]])
    sys.exit(1 if app.failed else status)
