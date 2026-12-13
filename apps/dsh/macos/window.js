// 使用官方 macOS 布局；窗口装饰和拖动仍由 AppKit 负责。
(() => {
  document.documentElement.dataset.platform = 'darwin'
  const controls = 'button,a,input,select,textarea,summary,[contenteditable=true],[tabindex],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tooltip],[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],[role=switch],[role=slider],[role=combobox],[role=textbox]'
  document.addEventListener('mousedown', event => {
    if (event.button !== 0 || !(event.target instanceof Element)) return
    const row = event.target.closest('[data-window-drag]')
    if (!row) return
    const control = event.target.closest(controls)
    if (control && row.contains(control) && !control.parentElement?.closest('[data-window-drag-exclude]')) return
    event.preventDefault()
    window.webkit.messageHandlers.dshNative.postMessage({ action: 'drag' })
  }, true)
})()
