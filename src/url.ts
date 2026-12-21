import { connect as tlsConnect } from 'node:tls'
import { DEFAULT_WS_PATH } from './protocol.js'

const PROBE_TIMEOUT_MS = 3_000

/**
 * Turn whatever the user typed into a websocket URL. Accepts a full ws(s) URL, an http(s) URL of the Buttons web UI,
 * or a bare host[:port]. When no path is given the documented endpoint path is used.
 */
export function normalizeButtonsUrl(input: string): string | null {
	let value = input.trim()
	if (!value) return null
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `ws://${value}`

	let url: URL
	try {
		url = new URL(value)
	} catch {
		return null
	}

	if (url.protocol === 'http:') url.protocol = 'ws:'
	else if (url.protocol === 'https:') url.protocol = 'wss:'
	else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null

	if (!url.hostname) return null
	if (url.pathname === '' || url.pathname === '/') url.pathname = DEFAULT_WS_PATH
	url.hash = ''
	return url.toString()
}

/** Split the `address:port` value of a bonjour-device field */
export function parseHostPort(value: string): { host: string; port: number } | null {
	const index = value.lastIndexOf(':')
	if (index <= 0) return null
	const host = value.slice(0, index).replace(/^\[|\]$/g, '')
	const port = Number(value.slice(index + 1))
	if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return null
	return { host, port }
}

/** Whether the port speaks TLS. The certificate itself is checked later, when connecting */
async function speaksTls(host: string, port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = tlsConnect({ host, port, rejectUnauthorized: false })
		const finish = (result: boolean) => {
			clearTimeout(timer)
			socket.destroy()
			resolve(result)
		}
		const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS)
		socket.once('secureConnect', () => finish(true))
		socket.once('error', () => finish(false))
	})
}

/**
 * Build the websocket URL for an install picked from Companion's bonjour field. That field only provides
 * `address:port`, while Buttons advertises ws/wss in a TXT record, so find out by probing the port for TLS.
 */
export async function urlForBonjourHost(value: string): Promise<string | null> {
	const parsed = parseHostPort(value)
	if (!parsed) return null
	const proto = (await speaksTls(parsed.host, parsed.port)) ? 'wss' : 'ws'
	const host = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host
	return `${proto}://${host}:${parsed.port}${DEFAULT_WS_PATH}`
}
