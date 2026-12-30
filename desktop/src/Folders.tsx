import type { AppState } from '../shared/types'
import { attempt, call, say } from './api'
import { Icon } from './ui'

/** Ask for a folder and watch it; `instead` replaces one that is watched now. */
export async function addFolder(o: { folder?: string; instead?: string } = {}): Promise<void> {
  const added = await attempt(call('addInbox', o))
  if (added) say(added.days ? `“${added.name}” holds many photos, so the last ${added.days} days are shown. You can change that under Folders.` : `Photos from “${added.name}” now appear in your inbox.`)
}

const PERIODS: [number, string][] = [[0, 'All photos'], [365, 'The last year'], [30, 'The last 30 days'], [7, 'The last week'], [1, 'The last day']]

/** The folders the inbox reads on this computer. */
export function Folders({ state }: { state: AppState }) {
  return (
    <div className="folders">
      {state.inboxFolders.map((f) => (
        <div className="folder" key={f.path}>
          <Icon name="folder" size={20} />
          <div>
            <b>{f.name}</b><small className="path">{f.path}</small>
            {f.problem ? <small className="problem">{f.problem}</small> : <small>{f.found} {f.found === 1 ? 'photo' : 'photos'}{f.older > 0 && `, ${f.older} older ${f.older === 1 ? 'one' : 'ones'} hidden`}</small>}
            <div className="group">
              <select aria-label={`Show from ${f.name}`} value={f.days} onChange={(e) => void attempt(call('setInbox', { path: f.path, days: Number(e.target.value) }))}>{PERIODS.map(([days, name]) => <option key={days} value={days}>{name}</option>)}</select>
              <button onClick={() => void addFolder({ instead: f.path })}>Change folder</button>
              <button onClick={() => void call('openFolder', { which: 'inbox', folder: f.path })}>Open</button>
              {state.inboxFolders.length > 1 && <button onClick={() => void attempt(call('removeInbox', { path: f.path }).then(() => say(`“${f.name}” is no longer read. Nothing in it was changed.`, { undo: () => void call('addInbox', { folder: f.path }) })))}>Remove</button>}
            </div>
          </div>
        </div>
      ))}
      <button className={state.inboxFolders.length ? '' : 'primary'} onClick={() => void addFolder()}><Icon name="plus" size={16} />{state.inboxFolders.length ? 'Add another folder' : 'Choose folder'}</button>
    </div>
  )
}
