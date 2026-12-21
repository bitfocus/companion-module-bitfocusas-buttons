import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { Agent } from 'undici'
import { diagnoseConnectionFailure } from './diagnose.js'
import { createPinningConnector, formatFingerprint, type UntrustedCertificate } from './tls.js'
import {
	DEFAULT_WS_PATH,
	PROTOCOL_VERSION,
	parseServerMessage,
	type AnnounceData,
	type OutgoingMessage,
	type ServerEvent,
	type SurfaceSettings,
	type SurfaceStatus,
} from './protocol.js'
import {
	NONCE_LENGTH,
	certificateFingerprint,
	decodeBase64,
	generateNonce,
	signChallenge,
	verifyChallenge,
	type DeviceIdentity,
} from './identity.js'

/** How often we ping once the handshake is complete. Buttons drops us after 15s without one */
const PING_INTERVAL_MS = 5_000
/** How long Buttons may go without answering a ping before we consider the link dead */
const PONG_TIMEOUT_MS = 15_000
/** Bound on the TCP/TLS/websocket upgrade */
const CONNECT_TIMEOUT_MS = 10_000
/** Buttons sends hello immediately; if it doesn't we announce anyway so we stay inside its 15s announce window */
const HELLO_TIMEOUT_MS = 3_000
const RECONNECT_DELAY_MS = 5_000
const RECONNECT_JITTER_MS = 2_000

export type ConnectionState = 'disconnected' | 'connecting' | 'authenticating' | 'connected'

export interface SurfaceClientOptions {
	url: string
	identity: DeviceIdentity & { uuid: string }
	pinnedInstallationFingerprint: string | null
	/** SHA-256 fingerprint of a TLS certificate the user approved, for Buttons installs without a CA-signed certificate */
	trustedTlsFingerprint: string | null
	/** Additional CA certificates to trust. Not exposed in the config; used by tests */
	extraCa?: string[]
	label: string
	model: string
	vendor: string
	gridCols: number
	gridRows: number
	tileWidth: number
	tileHeight: number
	requestSetGridPermission: boolean
}

export interface SurfaceClientEvents {
	connectionState: [state: ConnectionState]
	/** The socket closed; Buttons explains refusals (e.g. the feature being disabled) in the reason */
	closed: [code: number, reason: string]
	/** Lifecycle status from Buttons, or null when there is no session */
	status: [status: SurfaceStatus | null]
	settings: [settings: SurfaceSettings | null]
	frame: [index: number, jpegBase64: string]
	/** Clear all cached frames, e.g. when the session ends or the surface is deleted */
	clearFrames: []
	/** A Buttons installation was trusted for the first time and should be persisted */
	pinned: [fingerprint: string]
	/** Buttons presented a TLS certificate that is neither CA-valid nor approved. The client stops until reconfigured */
	untrustedCertificate: [certificate: UntrustedCertificate]
	/** The client has stopped and will not reconnect by itself */
	terminal: [reason: string]
	log: [level: 'debug' | 'info' | 'warn' | 'error', message: string]
}

interface PendingChallenge {
	nonce: Buffer
	timestamp: number
	installationCertificate: string
	installationFingerprint: string
}

/**
 * A single Buttons third-party surface connection. Handles announce, the mutual identity challenge, keep-alive
 * and reconnection. Buttons never reconnects to us, so this keeps retrying until stopped or a terminal state is hit.
 */
export class ButtonsSurfaceClient extends EventEmitter<SurfaceClientEvents> {
	#options: SurfaceClientOptions
	#running = false

	#socket: WebSocket | null = null
	/**
	 * TLS certificates must pass normal verification or match the fingerprint the user approved. The protocol's
	 * mutual challenge is not bound to the TLS channel, so without this a man-in-the-middle could relay the
	 * handshake and then read frames and inject presses.
	 */
	readonly #dispatcher: Agent
	#untrustedCertificate: UntrustedCertificate | null = null
	/** Aborting this detaches every listener on the current socket */
	#socketListeners: AbortController | null = null
	#connectionState: ConnectionState = 'disconnected'
	#status: SurfaceStatus | null = null
	#announced = false
	#authenticated = false
	#pendingChallenge: PendingChallenge | null = null
	#lastPongAt = 0
	/** Last connection failure reported, so a retry loop with the same cause does not flood the log */
	#lastFailure: string | null = null

	#connectTimer: NodeJS.Timeout | null = null
	#helloTimer: NodeJS.Timeout | null = null
	#pingTimer: NodeJS.Timeout | null = null
	#reconnectTimer: NodeJS.Timeout | null = null

	constructor(options: SurfaceClientOptions) {
		super()
		this.#options = { ...options }
		this.#dispatcher = new Agent({
			connect: createPinningConnector(
				() => this.#options.trustedTlsFingerprint,
				(certificate) => {
					this.#untrustedCertificate = certificate
				},
				this.#options.extraCa,
			),
		})
	}

	get connectionState(): ConnectionState {
		return this.#connectionState
	}

	get status(): SurfaceStatus | null {
		return this.#status
	}

	/** Whether Buttons has an active surface session for us, so presses and resizes are accepted */
	get inSession(): boolean {
		return (
			this.#authenticated &&
			(this.#status === 'adopted' ||
				this.#status === 'ready' ||
				this.#status === 'broken' ||
				this.#status === 'unbroken')
		)
	}

	start(): void {
		this.#running = true
		this.#open()
	}

	stop(): void {
		this.#running = false
		if (this.#socket?.readyState === WebSocket.OPEN && this.#authenticated) {
			this.#send({ type: 'leave' })
		}
		this.#teardown('client stopped')
		this.#setConnectionState('disconnected')
		this.#dispatcher.close().catch(() => {})
	}

	buttonPress(index: number, pressed: boolean): boolean {
		if (!this.inSession) return false
		return this.#send({ type: 'buttonPress/v1', data: { index, state: pressed } })
	}

	/** Update the tile resolution. Sent immediately when in a session, and used for future announces */
	setResolution(width: number, height: number): void {
		this.#options.tileWidth = width
		this.#options.tileHeight = height
		if (this.inSession) this.#send({ type: 'setResolution/v1', data: { width, height } })
	}

	/**
	 * Update the grid. Buttons only accepts this when the surface was adopted with grid resize permission;
	 * the new size is used for future announces either way.
	 */
	setGrid(cols: number, rows: number): void {
		this.#options.gridCols = cols
		this.#options.gridRows = rows
		if (this.inSession && this.#options.requestSetGridPermission) {
			this.#send({ type: 'setGrid/v1', data: { cols, rows } })
		}
	}

	setPinnedInstallationFingerprint(fingerprint: string | null): void {
		this.#options.pinnedInstallationFingerprint = fingerprint
	}

	// ---- Connection lifecycle ------------------------------------------------

	#open(): void {
		if (!this.#running) return
		this.#teardown('reconnecting')
		this.#setConnectionState('connecting')
		this.#log('debug', `Connecting to ${this.#options.url}`)

		let socket: WebSocket
		try {
			socket = new WebSocket(this.#options.url, { dispatcher: this.#dispatcher })
		} catch (e) {
			this.#log('error', `Invalid websocket URL ${this.#options.url}: ${e instanceof Error ? e.message : String(e)}`)
			this.#stopWithReason(`Invalid URL: ${this.#options.url}`)
			return
		}
		socket.binaryType = 'arraybuffer'
		const listeners = new AbortController()
		const signal = listeners.signal
		let opened = false
		this.#untrustedCertificate = null
		this.#socket = socket
		this.#socketListeners = listeners

		// The websocket API has no connect timeout of its own; a black-holed connect would otherwise hang for minutes
		this.#connectTimer = setTimeout(() => {
			this.#connectTimer = null
			if (this.#socket !== socket || socket.readyState === WebSocket.OPEN) return
			this.#dropAndReconnect()
			this.#reportFailure(`No response from Buttons within ${CONNECT_TIMEOUT_MS / 1000}s`)
		}, CONNECT_TIMEOUT_MS)

		socket.addEventListener(
			'open',
			() => {
				opened = true
				this.#lastFailure = null
				this.#clearTimer('connect')
				this.#setConnectionState('authenticating')
				this.#helloTimer = setTimeout(() => {
					this.#helloTimer = null
					if (this.#socket !== socket || this.#announced) return
					this.#log('warn', 'No hello received from Buttons, announcing anyway')
					this.#announce()
				}, HELLO_TIMEOUT_MS)
			},
			{ signal },
		)

		socket.addEventListener(
			'message',
			(event) => {
				if (typeof event.data !== 'string') {
					this.#log('debug', 'Ignoring unexpected binary message')
					return
				}
				this.#handleMessage(event.data)
			},
			{ signal },
		)

		socket.addEventListener(
			'error',
			() => {
				// The close event that follows carries the useful detail
				this.#log('debug', 'Socket error')
			},
			{ signal },
		)

		socket.addEventListener(
			'close',
			(event) => {
				const { code, reason } = event
				const helloReceived = this.#announced
				listeners.abort()
				this.#socket = null
				this.#socketListeners = null
				this.#resetSession()
				this.#setConnectionState('disconnected')

				const untrusted = this.#untrustedCertificate
				if (untrusted) {
					// Retrying cannot help until the user has looked at the certificate and approved it
					this.#log(
						'error',
						`Untrusted TLS certificate (${untrusted.reason}): ${formatFingerprint(untrusted.fingerprint)}`,
					)
					this.emit('untrustedCertificate', untrusted)
					this.#stopWithReason(`Untrusted TLS certificate (${untrusted.reason})`)
					return
				}

				this.#scheduleReconnect()

				if (reason) {
					// Buttons explains its refusals, e.g. when third-party surfaces are disabled
					this.#reportFailure(reason, code)
				} else if (!opened) {
					// The websocket API gives no detail for a failed connect, so work out what went wrong
					const url = this.#options.url
					diagnoseConnectionFailure(url)
						.then((diagnosis) => this.#reportFailure(diagnosis, code))
						.catch(() => this.#reportFailure('Unable to connect to Buttons', code))
				} else if (!helloReceived) {
					// Buttons upgrades any path, then closes connections that are not on the surface endpoint
					this.#reportFailure(
						`Buttons closed the connection without a hello; check the path (expected ${DEFAULT_WS_PATH})`,
						code,
					)
				} else {
					this.#reportFailure(code === 1006 ? 'Connection to Buttons lost' : `Connection closed (${code})`, code)
				}
			},
			{ signal },
		)
	}

	#resetSession(): void {
		this.#clearTimer('connect')
		this.#clearTimer('hello')
		this.#clearTimer('ping')
		this.#announced = false
		this.#authenticated = false
		this.#pendingChallenge = null
		if (this.#status !== null) {
			this.#status = null
			this.emit('status', null)
		}
		this.emit('settings', null)
		this.emit('clearFrames')
	}

	#teardown(reason: string, hard = false): void {
		this.#clearTimer('reconnect')
		const socket = this.#socket
		this.#socket = null
		this.#resetSession()
		this.#socketListeners?.abort()
		this.#socketListeners = null
		if (!socket) return
		// A dead peer never completes the closing handshake, but with the listeners detached and the reference
		// dropped the old socket can no longer affect us, so there is nothing to wait for
		try {
			if (hard || socket.readyState !== WebSocket.OPEN) {
				socket.close()
			} else {
				socket.close(1000, reason)
			}
		} catch {
			// ignore
		}
	}

	#dropAndReconnect(): void {
		this.#teardown('connection lost', true)
		this.#setConnectionState('disconnected')
		this.#scheduleReconnect()
	}

	#scheduleReconnect(): void {
		this.#clearTimer('reconnect')
		if (!this.#running) return
		const delay = RECONNECT_DELAY_MS + Math.random() * RECONNECT_JITTER_MS
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null
			this.#open()
		}, delay)
	}

	/** Stop for good; only a call to start() resumes */
	#stopWithReason(reason: string): void {
		this.#running = false
		this.#teardown(reason)
		this.#setConnectionState('disconnected')
		this.emit('terminal', reason)
	}

	/** Our side rejected Buttons' identity: tell it why, then stop */
	#rejectIdentity(reason: string): void {
		this.#log('error', `Rejecting Buttons installation: ${reason}`)
		this.#send({ type: 'authRejected', data: { reason } })
		this.#stopWithReason(reason)
	}

	// ---- Messages ------------------------------------------------------------

	#send(message: OutgoingMessage): boolean {
		const socket = this.#socket
		if (!socket || socket.readyState !== WebSocket.OPEN) return false
		socket.send(JSON.stringify({ id: randomUUID(), ...message }))
		return true
	}

	#announce(): void {
		if (this.#announced) return
		this.#announced = true
		this.#clearTimer('hello')
		const options = this.#options
		const data: AnnounceData = {
			uuid: options.identity.uuid,
			label: options.label || null,
			model: options.model || null,
			vendor: options.vendor || null,
			gridCols: options.gridCols,
			gridRows: options.gridRows,
			resolutionWidth: options.tileWidth,
			resolutionHeight: options.tileHeight,
			requestSetGridPermission: options.requestSetGridPermission,
			certificate: options.identity.certificate,
		}
		this.#send({ type: 'announce', data })
	}

	#handleMessage(raw: string): void {
		const message = parseServerMessage(raw)
		switch (message.kind) {
			case 'unknown':
				this.#log('debug', `Ignoring message from Buttons: ${message.description}`)
				if (message.description === 'malformed authChallenge') this.#rejectIdentity('invalid authChallenge')
				return
			case 'response':
				// Any response proves the link is alive, not just pong
				this.#lastPongAt = Date.now()
				if (message.response.type === 'error') {
					this.#log('warn', `Buttons reported an error: ${message.response.message}`)
				}
				return
			case 'event':
				this.#lastPongAt = Date.now()
				this.#handleEvent(message.event)
				return
		}
	}

	#handleEvent(event: ServerEvent): void {
		switch (event.type) {
			case 'hello':
				if (!event.supportedApiVersions.includes(PROTOCOL_VERSION)) {
					this.#stopWithReason(
						`Buttons does not support protocol version ${PROTOCOL_VERSION} (supports ${event.supportedApiVersions.join(', ') || 'none'})`,
					)
					return
				}
				this.#announce()
				return
			case 'authChallenge':
				this.#handleAuthChallenge(event)
				return
			case 'authChallengeResponse':
				this.#handleAuthChallengeResponse(event.signature)
				return
			case 'authRejected':
				this.#log('error', `Buttons rejected this surface: ${event.reason}`)
				this.#stopWithReason(`Rejected by Buttons: ${event.reason}`)
				return
			case 'status':
				this.#handleStatus(event.status)
				return
			case 'surfaceSettings':
				this.emit('settings', event.settings)
				if (!event.settings.found) {
					this.#log('info', 'Surface was deleted in Buttons; waiting to be adopted again')
					this.emit('clearFrames')
				}
				return
			case 'frame':
				if (event.format !== 'jpeg') {
					this.#log('debug', `Ignoring frame in unsupported format ${event.format}`)
					return
				}
				this.emit('frame', event.index, event.data)
				return
		}
	}

	#handleAuthChallenge(event: Extract<ServerEvent, { type: 'authChallenge' }>): void {
		let installationFingerprint: string
		try {
			installationFingerprint = certificateFingerprint(event.installationCertificate)
		} catch {
			this.#rejectIdentity('invalid authChallenge')
			return
		}

		const pinned = this.#options.pinnedInstallationFingerprint
		if (pinned && pinned !== installationFingerprint) {
			this.#rejectIdentity('installation certificate changed')
			return
		}

		const serverNonce = decodeBase64(event.challenge)
		if (!serverNonce || serverNonce.length !== NONCE_LENGTH) {
			this.#rejectIdentity('invalid authChallenge')
			return
		}

		let signature: Buffer
		try {
			signature = signChallenge(serverNonce, event.timestamp, this.#options.identity.privateKey)
		} catch (e) {
			this.#stopWithReason(`Unable to sign challenge: ${e instanceof Error ? e.message : String(e)}`)
			return
		}

		const nonce = generateNonce()
		const timestamp = Date.now()
		this.#pendingChallenge = {
			nonce,
			timestamp,
			installationCertificate: event.installationCertificate,
			installationFingerprint,
		}
		this.#send({
			type: 'authChallengeResponse',
			data: { signature: signature.toString('base64'), challenge: nonce.toString('base64'), timestamp },
		})
	}

	#handleAuthChallengeResponse(signatureBase64: string): void {
		const pending = this.#pendingChallenge
		this.#pendingChallenge = null
		if (!pending) {
			this.#rejectIdentity('unexpected authChallengeResponse')
			return
		}

		const signature = decodeBase64(signatureBase64)
		let valid: boolean
		try {
			valid =
				!!signature && verifyChallenge(pending.nonce, pending.timestamp, signature, pending.installationCertificate)
		} catch {
			valid = false
		}
		if (!valid) {
			this.#rejectIdentity('installation challenge failed')
			return
		}

		if (!this.#options.pinnedInstallationFingerprint) {
			this.#options.pinnedInstallationFingerprint = pending.installationFingerprint
			this.#log('info', `Trusting Buttons installation ${pending.installationFingerprint}`)
			this.emit('pinned', pending.installationFingerprint)
		}

		this.#authenticated = true
		this.#send({ type: 'authAccepted' })
		this.#setConnectionState('connected')
		this.#startPings()
	}

	#handleStatus(status: SurfaceStatus): void {
		this.#status = status
		this.emit('status', status)
		this.#log('debug', `Surface status: ${status}`)

		switch (status) {
			case 'overtaken':
				this.#stopWithReason('Another connection took over this surface identity')
				return
			case 'rejected':
				this.#stopWithReason('Buttons rejected this surface identity (certificate mismatch)')
				return
			case 'unadopted':
				this.emit('clearFrames')
				break
		}

		// A status means the handshake has completed, so pinging is now allowed
		this.#startPings()
	}

	#startPings(): void {
		if (this.#pingTimer) return
		this.#lastPongAt = Date.now()
		const tick = () => {
			if (Date.now() - this.#lastPongAt > PONG_TIMEOUT_MS) {
				this.#log('warn', `No response from Buttons in ${PONG_TIMEOUT_MS}ms, reconnecting`)
				this.#dropAndReconnect()
				return
			}
			this.#send({ type: 'ping' })
		}
		tick()
		this.#pingTimer = setInterval(tick, PING_INTERVAL_MS)
	}

	// ---- Helpers ---------------------------------------------------------------

	#clearTimer(name: 'connect' | 'hello' | 'ping' | 'reconnect'): void {
		switch (name) {
			case 'connect':
				if (this.#connectTimer) clearTimeout(this.#connectTimer)
				this.#connectTimer = null
				break
			case 'hello':
				if (this.#helloTimer) clearTimeout(this.#helloTimer)
				this.#helloTimer = null
				break
			case 'ping':
				if (this.#pingTimer) clearInterval(this.#pingTimer)
				this.#pingTimer = null
				break
			case 'reconnect':
				if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer)
				this.#reconnectTimer = null
				break
		}
	}

	#reportFailure(reason: string, code?: number): void {
		if (!this.#running) return
		const level = code === 1000 || code === 1012 ? 'info' : 'warn'
		this.#log(reason === this.#lastFailure ? 'debug' : level, reason)
		this.#lastFailure = reason
		this.emit('closed', code ?? 1006, reason)
	}

	#setConnectionState(state: ConnectionState): void {
		if (this.#connectionState === state) return
		this.#connectionState = state
		this.emit('connectionState', state)
	}

	#log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
		this.emit('log', level, message)
	}
}
