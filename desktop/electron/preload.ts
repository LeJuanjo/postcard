import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('organizer', {
  call: async (name: string, args?: unknown) => {
    const answer = await ipcRenderer.invoke('call', name, args)
    if ('error' in answer) throw new Error(answer.error)
    return answer.value
  },
  onState: (f: (state: unknown) => void) => {
    const listen = (_: unknown, state: unknown) => f(state)
    ipcRenderer.on('state', listen)
    return () => { ipcRenderer.off('state', listen) }
  },
  onOpen: (f: (what: string) => void) => {
    const listen = (_: unknown, what: string) => f(what)
    ipcRenderer.on('open', listen)
    return () => { ipcRenderer.off('open', listen) }
  },
  pathOf: (file: File) => webUtils.getPathForFile(file),
})
