// manager-beach.openvolley.app: OpenBeach's manager console, the same code as
// OpenVolley's with the OpenBeach brand (src/managerBrand.js, src/managerRoot.jsx).
// First: the error reporter listens while the rest loads (utils/errorReport, privacy 1.22)
import './utils/errorReport/boot'
import { setErrorTool } from './utils/errorReport'
import { installDiagnostics } from './diagnostics'
import { renderManager } from './managerRoot'

setErrorTool('manager', 'openbeach')
// The always-on technical log, as in OpenVolley's manager (privacy 1.35, owner 08.12.2026)
installDiagnostics({ light: true, tool: 'manager', app: 'beach' })
renderManager('beach')
