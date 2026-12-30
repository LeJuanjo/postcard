import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('picture', {
  onJob: (f: (id: number, job: string, args: unknown) => void) => { ipcRenderer.on('picture', (_, id, job, args) => f(id, job, args)) },
  done: (id: number, error: string | null, result?: unknown) => ipcRenderer.send('picture-done', id, error, result),
})
