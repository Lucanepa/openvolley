// First: the error reporter listens while the rest loads (utils/errorReport, privacy 1.22)
import './utils/errorReport/boot'
import { setErrorTool } from './utils/errorReport'
import React from 'react'
import ReactDOM from 'react-dom/client'
import DictateApp from './DictateApp'
import './tailwind.css' // also brings in styles.css (legacy layer) and the volleyui tokens
import './ui/selectMenu.js' // the lists of the <select>s, in the app's look
import './i18n'
import ErrorBoundary from './components/ErrorBoundary'
import { setAppEntry } from './utils/appEntry'

// Not the scoretable: a read-only page, it never saves a match backup (utils/appEntry)
setAppEntry('dictate')
setErrorTool('dictate')

// The page scrolls as a document (styles.css: html.ov-page-scroll); the
// full-screen scoring views lock html, body and #root instead
document.documentElement.classList.add('ov-page-scroll')

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary name="dictate">
      <DictateApp />
    </ErrorBoundary>
  </React.StrictMode>
)
