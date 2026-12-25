/**
 * A phone's passkey store in software (tests/passkeys.test.js, tests/adminPasskey*.test.js):
 * a P-256 key pair and a signature counter. The ceremonies run for real, so the
 * library's checks (challenge, origin, RP ID hash, user verification, signature,
 * counter) are the ones the server makes in production.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers'

const b64u = (buf) => Buffer.from(buf).toString('base64url')

/** A phone's passkey store, in software: one key pair, a signature counter. */
export function softAuthenticator() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const credId = randomBytes(16)
  let counter = 0
  let userHandle = null
  const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, isoBase64URL.toBuffer(jwk.x)], [-3, isoBase64URL.toBuffer(jwk.y)]])
  const authData = (rpId, flags, withKey) => {
    const cnt = Buffer.alloc(4)
    cnt.writeUInt32BE(counter)
    const parts = [createHash('sha256').update(rpId).digest(), Buffer.from([flags]), cnt]
    if (withKey) {
      const len = Buffer.alloc(2)
      len.writeUInt16BE(credId.length)
      parts.push(Buffer.alloc(16), len, credId, Buffer.from(isoCBOR.encode(cose)))
    }
    return Buffer.concat(parts)
  }
  return {
    id: b64u(credId),
    /** navigator.credentials.create(): flags UP|UV|AT. */
    create(options, origin, rpId = options.rp.id) {
      userHandle = options.user.id
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }))
      const att = isoCBOR.encode(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData(rpId, 0x45, true)]]))
      return {
        id: b64u(credId), rawId: b64u(credId), type: 'public-key',
        response: { clientDataJSON: b64u(clientData), attestationObject: b64u(att), transports: ['internal', 'x-bogus'] },
        clientExtensionResults: {}, authenticatorAttachment: 'platform'
      }
    },
    /** navigator.credentials.get(): flags UP|UV, the counter moves on. */
    get(options, origin, { flags = 0x05 } = {}) {
      counter++
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin, crossOrigin: false }))
      const ad = authData(options.rpId, flags, false)
      const signature = sign('sha256', Buffer.concat([ad, createHash('sha256').update(clientData).digest()]), privateKey)
      return {
        id: b64u(credId), rawId: b64u(credId), type: 'public-key',
        response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(ad), signature: b64u(signature), userHandle },
        clientExtensionResults: {}, authenticatorAttachment: 'platform'
      }
    }
  }
}
