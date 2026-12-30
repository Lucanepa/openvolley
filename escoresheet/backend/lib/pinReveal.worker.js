/**
 * Worker of pinHash.js reveal(): the 6-digit PIN whose stored form is
 * `stored`, or null. Up to a million HMACs (seconds of CPU), so never on the
 * server's own thread, which relays live matches.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { createPinHasher } from './pinHash.js'

const { secret, kind, stored } = workerData
const { hash } = createPinHasher(secret)
let found = null
for (let i = 0; i < 1000000 && found === null; i++) {
  const pin = String(i).padStart(6, '0')
  if (hash(kind, pin) === stored) found = pin
}
parentPort.postMessage(found)
