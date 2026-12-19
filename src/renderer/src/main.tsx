import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { IdeApp } from './IdeApp'
import { InterviewerPopout } from './InterviewerPopout'
import { MayaAnswersPopout } from './MayaAnswersPopout'
import { RunsMonitor } from './RunsMonitor'
import { initTheme } from './theme'
import './styles.css'
import './light-theme.css'
import './blue-theme.css'

initTheme()

const hash = window.location.hash
const page = hash.startsWith('#ide')
  ? <IdeApp />
  : hash.startsWith('#runs')
    ? <RunsMonitor />
    : hash.startsWith('#maya-answers')
      ? <MayaAnswersPopout />
      : hash.startsWith('#interviewer')
        ? <InterviewerPopout />
        : <App />

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>)
