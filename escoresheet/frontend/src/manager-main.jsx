// manager.openvolley.app: OpenVolley's manager console (src/managerRoot.jsx).
// First: the error reporter listens while the rest loads (utils/errorReport, privacy 1.22)
import './utils/errorReport/boot'
import { setErrorTool } from './utils/errorReport'
import { installDiagnostics } from './diagnostics'
import { renderManager } from './managerRoot'

setErrorTool('manager', 'openvolley')
// The always-on technical log (privacy 1.34: taps, keys, dialogs; a signed-in
// device uploads it), or diagnostics mode when switched on (the header's Logs)
installDiagnostics({ light: true, tool: 'manager', app: 'indoor' })
renderManager('indoor')
