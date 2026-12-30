import type { Shared } from './App'
import { attempt, call, say } from './api'
import { addFolder } from './Folders'
import { Icon } from './ui'

export function Welcome({ state, go }: Shared) {
  const library = state.photos.filter((p) => p.firstPosted).length
  const folder = state.inboxFolders[0]
  const found = state.suggestedFolders[0]
  const step = (done: boolean, n: number) => <span className={done ? 'step done' : 'step'}>{done ? <Icon name="check" size={16} /> : n}</span>
  const bringOver = (folder?: string) => attempt(call('importAutopilot', { folder }).then((r) => { if (r) say(`Imported ${r.photos} photos${r.drafts ? ` and ${r.drafts} drafts` : ''}.`) }))
  return (
    <div className="welcome">
      <div className="drag-region" />
      <h1>Your photos, planned and posted</h1>
      <p className="lead">Pick photos, approve the post, and it goes out on its day. When you have no time, an older set goes out instead.</p>
      <ol>
        <li>{step(!!folder, 1)}<div><h2>Your inbox folder</h2><p>{folder?.path ?? (found ? `Found the one the autopilot uses: ${found}` : 'The folder you save finished photos to. New ones show up in the app by themselves.')}</p>
          <div className="group">{found && !folder && <button className="primary" onClick={() => void addFolder({ folder: found })}>Use this folder</button>}<button className={!found && !folder ? 'primary' : ''} onClick={() => void addFolder({ instead: folder?.path })}>{folder ? 'Choose another' : 'Choose folder'}</button></div></div></li>
        {(found || library > 0) && <li>{step(library > 0, 2)}<div><h2>Your older photos</h2><p>{state.importing ? `Importing ${state.importing.done} of ${state.importing.total}` : library ? `${library} photos are in the library.` : 'Bring over the autopilot’s library, so remixes have something to draw on.'}</p>
          {!library && <button disabled={!!state.importing} onClick={() => void bringOver(found.replace(/[\\/]inbox$/, ''))}>Import from the autopilot</button>}</div></li>}
        <li>{step(state.connected, found || library ? 3 : 2)}<div><h2>Posting</h2><p>A small online half does the posting, even with your computer off. The next page guides you through it, or gives your AI a prompt that does most of the work. You can also look around first: nothing is posted until you say so.</p></div></li>
      </ol>
      <button className="primary big" disabled={!folder} onClick={() => { go(state.connected ? 'calendar' : 'setup'); void call('finishWelcome') }}>Start</button>
    </div>
  )
}
