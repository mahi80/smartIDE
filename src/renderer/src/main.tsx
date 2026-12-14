import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { IdeApp } from './IdeApp'
import { RunsMonitor } from './RunsMonitor'
import './styles.css'

const hash = window.location.hash
const page = hash.startsWith('#ide') ? <IdeApp /> : hash.startsWith('#runs') ? <RunsMonitor /> : <App />

createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>)
