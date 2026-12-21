import { connect as netConnect, isIP } from 'node:net'
import { checkServerIdentity, connect as tlsConnect, type PeerCertificate } from 'node:tls'
import type { buildConnector } from 'undici'

/** Trust value that accepts any certificate, for users who explicitly opt out of verification */
export const TRUST_ANY_CERTIFICATE = 'any'

/** Normalise a SHA-256 fingerprint to 64 lowercase hex characters, accepting the colon separated form browsers show */
export function normalizeFingerprint(value: string): string {
	return value.replace(/[\s:]/g, '').toLowerCase()
}

/** Format a fingerprint the way browsers and openssl display it, so it is easy to compare */
export function formatFingerprint(fingerprint: string): string {
	return (fingerprint.toUpperCase().match(/.{2}/g) ?? []).join(':')
}

export function isFingerprint(value: string): boolean {
	return /^[0-9a-f]{64}$/.test(normalizeFingerprint(value))
}

function describeVerifyError(authorizationError: Error | string | null | undefined, identityError?: Error): string {
	const code = String(authorizationError ?? '')
	if (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN') return 'self-signed'
	if (code === 'CERT_HAS_EXPIRED') return 'expired'
	if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY')
		return 'unknown issuer'
	if (code) return code
	if (identityError) return 'wrong hostname'
	return 'not trusted'
}

export interface UntrustedCertificate {
	/** SHA-256 of the certificate DER, lowercase hex */
	fingerprint: string
	/** Why normal verification failed */
	reason: string
}

/**
 * Build an undici connector that accepts a TLS certificate if it passes normal verification (trusted chain and
 * matching hostname), or if its SHA-256 fingerprint matches the one the user approved. Anything else is refused,
 * and reported so the user can inspect and approve it. Buttons uses a self-signed certificate by default, so in
 * practice the approved fingerprint is what makes wss:// work, without opening the door to a man-in-the-middle.
 */
export function createPinningConnector(
	getTrustedFingerprint: () => string | null,
	onUntrusted: (certificate: UntrustedCertificate) => void,
	/** Additional CA certificates to trust, on top of the system store. Used by tests */
	extraCa?: string[],
): buildConnector.connector {
	return (options, callback) => {
		let done = false
		const finish: buildConnector.Callback = (...args) => {
			if (done) return
			done = true
			callback(...args)
		}

		const host = options.hostname.replace(/^\[|\]$/g, '')

		if (options.protocol !== 'https:') {
			const socket = netConnect({ host, port: Number(options.port) || 80 })
			socket.once('connect', () => finish(null, socket))
			socket.once('error', (err) => finish(err, null))
			return
		}

		const servername = options.servername || (isIP(host) ? undefined : host)
		const socket = tlsConnect({
			host,
			port: Number(options.port) || 443,
			servername,
			ALPNProtocols: ['http/1.1'],
			...(extraCa ? { ca: extraCa } : {}),
			// Verified by hand below, so an untrusted certificate can be reported with its fingerprint
			rejectUnauthorized: false,
		})

		socket.once('error', (err) => finish(err, null))
		socket.once('secureConnect', () => {
			const certificate: PeerCertificate = socket.getPeerCertificate()
			if (!certificate?.fingerprint256) {
				socket.destroy()
				finish(new Error('Buttons did not present a TLS certificate'), null)
				return
			}

			const fingerprint = normalizeFingerprint(certificate.fingerprint256)
			const identityError = checkServerIdentity(host, certificate)
			const caValid = socket.authorized && !identityError
			const trusted = getTrustedFingerprint()

			if (caValid || trusted === TRUST_ANY_CERTIFICATE || (trusted && trusted === fingerprint)) {
				finish(null, socket)
				return
			}

			const reason = describeVerifyError(socket.authorizationError, identityError)
			onUntrusted({ fingerprint, reason: trusted ? 'changed' : reason })
			socket.destroy()
			finish(new Error(`Untrusted TLS certificate: ${reason}`), null)
		})
	}
}
