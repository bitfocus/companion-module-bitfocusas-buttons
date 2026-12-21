import { Bonjour, type Browser, type Service } from 'bonjour-service'
import { isIPv4 } from 'node:net'
import { DEFAULT_WS_PATH, MDNS_SERVICE_TYPE } from './protocol.js'

export interface DiscoveredEndpoint {
	/** The websocket URL to connect to */
	url: string
	/** A human readable label for the config dropdown */
	label: string
}

/** How often to re-query, so installs that missed our first query (or came up later) are found */
const REQUERY_INTERVAL_MS = 30_000

function txtValue(txt: unknown, key: string): string | undefined {
	if (typeof txt !== 'object' || txt === null) return undefined
	const value = (txt as Record<string, unknown>)[key]
	if (typeof value === 'string') return value
	if (Buffer.isBuffer(value)) return value.toString('utf8')
	return undefined
}

/** Build the candidate websocket URLs advertised by one Buttons install */
export function endpointsForService(
	service: Pick<Service, 'name' | 'host' | 'port' | 'txt' | 'addresses'>,
): DiscoveredEndpoint[] {
	const proto = txtValue(service.txt, 'proto') === 'wss' ? 'wss' : 'ws'
	let path = txtValue(service.txt, 'path') || DEFAULT_WS_PATH
	if (!path.startsWith('/')) path = `/${path}`

	const defaultPort = proto === 'wss' ? 443 : 80
	const portSuffix = service.port && service.port !== defaultPort ? `:${service.port}` : ''

	const hosts: string[] = []
	const hostname = service.host?.replace(/\.$/, '')
	if (hostname) hosts.push(hostname)

	// Not every client resolves mDNS hostnames, so Buttons also advertises its IPv4 addresses
	const ipv4 = (txtValue(service.txt, 'ipv4') ?? '')
		.split(',')
		.map((address) => address.trim())
		.filter((address) => isIPv4(address))
	for (const address of [...ipv4, ...(service.addresses ?? []).filter((address) => isIPv4(address))]) {
		if (!hosts.includes(address)) hosts.push(address)
	}

	return hosts.map((host) => {
		const url = `${proto}://${host}${portSuffix}${path}`
		return { url, label: `${service.name} (${url})` }
	})
}

/**
 * Browses for Buttons installs advertising the third-party surface endpoint over mDNS (`_btns-ws-surf._tcp`).
 * Companion's own bonjour support does not expose TXT records, which carry the protocol and path, so the
 * module browses itself.
 */
export class ButtonsDiscovery {
	#bonjour: Bonjour | null = null
	#browser: Browser | null = null
	#requeryTimer: NodeJS.Timeout | null = null
	readonly #onError: (message: string) => void

	constructor(onError: (message: string) => void) {
		this.#onError = onError
	}

	start(): void {
		if (this.#bonjour) return
		try {
			this.#bonjour = new Bonjour({}, (err: unknown) => {
				this.#onError(`mDNS error: ${err instanceof Error ? err.message : String(err)}`)
			})
			this.#browser = this.#bonjour.find({ type: MDNS_SERVICE_TYPE, protocol: 'tcp' })
			this.#requeryTimer = setInterval(() => this.#browser?.update(), REQUERY_INTERVAL_MS)
		} catch (e) {
			this.#onError(`Unable to start mDNS discovery: ${e instanceof Error ? e.message : String(e)}`)
			this.stop()
		}
	}

	stop(): void {
		if (this.#requeryTimer) clearInterval(this.#requeryTimer)
		this.#requeryTimer = null
		this.#browser?.stop()
		this.#browser = null
		try {
			this.#bonjour?.destroy()
		} catch {
			// ignore
		}
		this.#bonjour = null
	}

	get endpoints(): DiscoveredEndpoint[] {
		const result: DiscoveredEndpoint[] = []
		const seen = new Set<string>()
		for (const service of this.#browser?.services ?? []) {
			for (const endpoint of endpointsForService(service)) {
				if (seen.has(endpoint.url)) continue
				seen.add(endpoint.url)
				result.push(endpoint)
			}
		}
		return result
	}
}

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
