"""在 Xvfb 中用真实鼠标、键盘操作已安装 App 的会话菜单。"""
from concurrent.futures import Future
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid

resources = Path(sys.argv[1] if len(sys.argv) > 1 else '/usr/lib/dsh-desktop').resolve()
core = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else None
work = Path(tempfile.mkdtemp(prefix='dsh-sidebar-menu-'))
project = work / 'Menu test workspace'
project.mkdir()
os.environ.update(GDK_BACKEND='x11', GTK_A11Y='none', HOME=str(work / 'home'),
                  XDG_CONFIG_HOME=str(work / 'config'), XDG_DATA_HOME=str(work / 'data'),
                  XDG_CACHE_HOME=str(work / 'cache'), XDG_STATE_HOME=str(work / 'state'),
                  DSH_HOME=str(work / 'dsh'), LANG='C.UTF-8', LC_ALL='C.UTF-8')
# 此试验只创建没有模型凭据的本地会话，不继承调用者的模型密钥。
for name in list(os.environ):
    if 'KEY' in name.upper() or 'TOKEN' in name.upper():
        os.environ.pop(name)
if core is not None:
    versions = work / 'data/dsh-desktop/versions'
    versions.mkdir(parents=True)
    slot = str(uuid.uuid4())
    (versions / slot).symlink_to(core)
    (versions.parent / 'current.json').write_text(json.dumps({'slot': slot}))
sys.path.insert(0, str(resources))
spec = importlib.util.spec_from_file_location('desktop', resources / 'dsh-desktop.py')
desktop = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desktop)
import gi
gi.require_version('GdkX11', '4.0')
gi.require_version('Graphene', '1.0')
from gi.repository import GdkX11, GLib, Graphene

app = desktop.Desktop()
passed = False


def on_main(operation):
    future = Future()

    def run():
        try:
            future.set_result(operation())
        except Exception as error:
            future.set_exception(error)
        return False

    GLib.idle_add(run)
    return future.result(timeout=15)


def js(expression):
    future = Future()

    def completed(web, result, _):
        try:
            future.set_result(json.loads(web.evaluate_javascript_finish(result).to_string()))
        except Exception as error:
            future.set_exception(error)

    GLib.idle_add(lambda: (app.web.evaluate_javascript(
        'JSON.stringify(' + expression + ')', -1, None, None, None, completed, None), False)[1])
    return future.result(timeout=15)


def wait(expression, description, seconds=12):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = js(expression)
        if value:
            return value
        time.sleep(0.1)
    raise AssertionError(description)


def point(selector):
    return wait("(()=>{const e=document.querySelector(" + json.dumps(selector) + ");"
                "if(!e)return null;const r=e.getBoundingClientRect();"
                "return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()",
                '找不到可见的操作目标：' + selector)


def interact():
    global passed
    try:
        deadline = time.monotonic() + 95
        while not app.loaded:
            if app.failed or time.monotonic() > deadline:
                raise AssertionError('原生页面启动失败')
            time.sleep(0.1)

        def coordinates():
            surface = app.window.get_surface()
            tx, ty = app.window.get_surface_transform()
            ok, origin = app.web.compute_point(app.window, Graphene.Point().init(0, 0))
            assert ok
            return GdkX11.X11Surface.get_xid(surface), origin.x + tx, origin.y + ty

        window, offset_x, offset_y = on_main(coordinates)
        subprocess.run(['xdotool', 'windowfocus', '--sync', str(window)], check=True)

        def mouse(position, button=None):
            command = ['xdotool', 'mousemove', '--window', str(window),
                       str(round(position['x'] + offset_x)), str(round(position['y'] + offset_y))]
            if button is not None:
                command += ['click', str(button)]
            subprocess.run(command, check=True)

        seed = """(()=>{
          window.__menuFixture=null;window.__trustedMenuClicks=0;
          window.__menuClicks=[];
          document.addEventListener('click',e=>{window.__menuClicks.push({x:e.clientX,y:e.clientY,target:e.target.outerHTML?.slice(0,180)});window.__menuClicks=window.__menuClicks.slice(-12)},true);
          document.addEventListener('click',e=>{if(e.isTrusted&&e.target.closest?.('[role=menuitem]'))window.__trustedMenuClicks++},true);
          const call=async(method,request)=>{
            const rpcId=crypto.randomUUID();
            const response=await fetch('/api/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'client-request',rpcId,method,payload:{args:{request}}})});
            const envelope=await response.json();
            if(envelope.result?.ok!==true)throw new Error(JSON.stringify(envelope));
            return envelope.result.value;
          };
          void(async()=>{
            const {workspace}=await call('workspace/create',{path:PROJECT});
            const {sessionId}=await call('session/create',{workspaceId:workspace.workspaceId});
            await call('session/prompt',{sessionId,requestId:crypto.randomUUID(),mode:'queue',content:[{type:'text',text:'Local menu interaction test without model credentials'}]});
            await call('session/rename',{sessionId,title:'Menu interaction session'});
            window.__menuFixture={id:sessionId,workspaceId:workspace.workspaceId};
          })().catch(error=>{window.__menuFixture={error:String(error)}});
          return true;
        })()""".replace('PROJECT', json.dumps(str(project)))
        js(seed)
        fixture = wait('window.__menuFixture', '本地会话准备超时', 30)
        assert 'error' not in fixture, fixture
        workspace = '[data-row-key="workspace:' + fixture['workspaceId'] + '"]'
        point(workspace)
        if js('document.querySelector(' + json.dumps(workspace) + ').getAttribute("aria-expanded")') != 'true':
            mouse(point(workspace), 1)
        row = '[data-row-key="session:' + fixture['id'] + '"]'
        mouse(point(row))
        mouse(point(row + ' [data-context-menu-trigger]'), 1)
        wait('document.querySelector("[role=menuitem]")!==null', '三个点未打开会话菜单')
        rename = js("[...document.querySelectorAll('[role=menuitem]')].find(e=>e.innerText==='Rename')?.getBoundingClientRect().toJSON()")
        assert rename, '会话菜单缺少重命名操作'
        mouse({'x': rename['x'] + rename['width']/2, 'y': rename['y'] + rename['height']/2}, 1)
        wait('document.querySelector("[role=dialog] input")!==null', '鼠标点击菜单项未打开重命名窗口')
        mouse(point('[role=dialog] input'), 1)
        subprocess.run(['xdotool', 'key', '--clearmodifiers', 'ctrl+a'], check=True)
        subprocess.run(['xdotool', 'type', '--clearmodifiers', '--delay', '1', 'Renamed through session menu'], check=True)
        wait('document.querySelector("[role=dialog] input")?.value==="Renamed through session menu"',
             '真实键盘输入没有到达重命名输入框')
        button = js("(()=>{const r=[...document.querySelectorAll('[role=dialog] button')].find(e=>e.innerText==='Rename').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()")
        mouse(button, 1)
        wait('document.querySelector(' + json.dumps(row) + ')?.innerText.includes("Renamed through session menu")',
             '确认重命名后会话列表没有更新')
        wait('document.querySelector("[role=dialog]")===null', '确认重命名后窗口没有关闭')
        mouse(point(row), 3)
        wait('document.querySelector("[role=menuitem]")!==null', '右键未打开会话菜单')
        rename = js("(()=>{const r=[...document.querySelectorAll('[role=menuitem]')].find(e=>e.innerText==='Rename').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()")
        mouse(rename, 1)
        wait('document.querySelector("[role=dialog] input")!==null', '右键菜单中的重命名项无法点击')
        subprocess.run(['xdotool', 'key', '--clearmodifiers', 'Escape'], check=True)
        wait('document.querySelector("[role=dialog]")===null', '无法关闭重命名窗口')
        assert js('window.__trustedMenuClicks') >= 2, '未观察到真实鼠标命中菜单项'
        print('DSH_SIDEBAR_MENU_OK：三个点、右键菜单、真实鼠标选择、键盘输入和会话重命名均通过。', flush=True)
        passed = True
    except Exception:
        traceback.print_exc()
        if hasattr(app, 'web'):
            try:
                print('页面现场：', js("({text:document.body.innerText.slice(-1800),clicks:window.__menuClicks,inputs:[...document.querySelectorAll('input')].map(e=>({value:e.value,rect:e.getBoundingClientRect().toJSON()}))})"), flush=True)
            except Exception as error:
                print('无法读取页面现场：', str(error), flush=True)
        print('交互试验现场：', work, flush=True)
    finally:
        GLib.idle_add(lambda: (app.quit(), False)[1])


worker = threading.Thread(target=interact, daemon=True)
worker.start()
app.run([sys.argv[0]])
worker.join(timeout=20)
if passed and not app.failed:
    shutil.rmtree(work)
    sys.exit(0)
sys.exit(1)
