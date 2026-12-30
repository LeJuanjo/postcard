import { Component, type ReactNode } from 'react'
import '@fontsource-variable/hanken-grotesk'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './style.css'

/** If a screen ever breaks, offer a way back instead of an empty window. Nothing is lost: every change is already saved. */
class Safe extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false }
  static getDerivedStateFromError() { return { broken: true } }
  render() {
    if (!this.state.broken) return this.props.children
    return <div className="empty broken" role="alert"><h2>Something went wrong on this screen</h2><p>Your posts and photos are safe. Open the app’s first screen again to go on.</p><button className="primary" onClick={() => location.reload()}>Go on</button></div>
  }
}

createRoot(document.getElementById('root')!).render(<Safe><App /></Safe>)
