import { connect as netConnect, isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { randomBytes } from 'node:crypto'
import { DEFAULT_WS_PATH } from './protocol.js'

const DIAGNOSE_TIMEOUT_MS = 3_000

const ERROR_CODES: Record<string, string> = {
	ECONNREFUSED: 'Connection refused',
	ENOTFOUND: 'Unknown host',
	EAI_AGAIN: 'Unable to resolve host',
	EHOSTUNREACH: 'Host unreachable',
	ENETUNREACH: 'Network unreachable',
	ETIMEDOUT: 'Connection timed out',
	ECONNRESET: 'Connection reset',
	EPIPE: 'Connection closed unexpectedly',
}

function describeError(err: unknown, target: string): string {
	const code = (err as { code?: unknown })?.code
	const message = err instanceof Error ? err.message : String(err)
	if (typeof code === 'string' && ERROR_CODES[code]) return `${ERROR_CODES[code]} (${target})`
	if (/wrong version number|packet length too long|http request/i.test(message)) {
		return `TLS handshake failed (${target}); is this a plain ws:// endpoint?`
	}
	return `${message || 'Connection failed'} (${target})`
}

/**
 * The websocket API reports a failed connection as a bare close 1006 with no detail. To give the user something
 * actionable, repeat the connection by hand and report what went wrong: network errors, TLS errors, or the HTTP
 * response Buttons sent instead of upgrading.
 */
export async function diagnoseConnectionFailure(urlString: string): Promise<string> {
	let url: URL
	try {
		url = new URL(urlString)
	} catch {
		return `Invalid URL ${urlString}`
	}

	const secure = url.protocol === 'wss:'
	const host = url.hostname.replace(/^\[|\]$/g, '')
	const port = Number(url.port) || (secure ? 443 : 80)
	const target = `${host}:${port}`

	return new Promise<string>((resolve) => {
		let socket: Socket
		let settled = false
		let response = ''

		const finish = (result: string) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			socket.destroy()
			resolve(result)
		}

		const timer = setTimeout(() => finish(`Connection timed out (${target})`), DIAGNOSE_TIMEOUT_MS)

		const sendUpgrade = () => {
			socket.write(
				`GET ${url.pathname}${url.search} HTTP/1.1\r\n` +
					`Host: ${url.host}\r\n` +
					'Connection: Upgrade\r\n' +
					'Upgrade: websocket\r\n' +
					'Sec-WebSocket-Version: 13\r\n' +
					`Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`,
			)
		}

		if (secure) {
			socket = tlsConnect(
				{ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: false },
				sendUpgrade,
			)
		} else {
			socket = netConnect({ host, port }, sendUpgrade)
		}

		socket.setEncoding('utf8')
		socket.on('error', (err) => finish(describeError(err, target)))
		socket.on('data', (chunk: string) => {
			response += chunk
			const statusLine = response.split('\r\n')[0] ?? ''
			const match = /^HTTP\/\d(?:\.\d)? (\d{3})\s*(.*)$/.exec(statusLine)
			if (!match) {
				if (response.length > 1024) finish(`Unexpected response from ${target}; is this a Buttons websocket URL?`)
				return
			}
			const status = Number(match[1])
			if (status === 101) {
				finish(`${target} accepted the connection but then closed it; check the path (expected ${DEFAULT_WS_PATH})`)
			} else if (status === 404) {
				finish(`Buttons websocket path not found (HTTP 404 for ${url.pathname})`)
			} else {
				finish(`Buttons refused the websocket (HTTP ${status}${match[2] ? ` ${match[2]}` : ''})`)
			}
		})
		socket.on('close', () => {
			if (response) finish(`Unexpected response from ${target}; is this a Buttons websocket URL?`)
			else if (!secure)
				finish(`Connection closed by ${target} without a response; does it need wss:// instead of ws://?`)
			else finish(`Connection closed by ${target} without a response`)
		})
	})
}
