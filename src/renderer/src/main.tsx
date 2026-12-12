import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { IdeApp } from './IdeApp'
import './styles.css'

const isIde = window.location.hash.startsWith('#ide')

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isIde ? <IdeApp /> : <App />}</StrictMode>
)
