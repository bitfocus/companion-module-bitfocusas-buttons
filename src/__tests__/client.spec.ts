import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { ButtonsSurfaceClient, type SurfaceClientOptions } from '../client.js'
import {
	certificateFingerprint,
	generateDeviceIdentity,
	generateNonce,
	signChallenge,
	verifyChallenge,
	type DeviceIdentity,
} from '../identity.js'

/**
 * A tiny stand-in for the Buttons side of the protocol, following the published documentation.
 * Each received message is recorded, and the test drives the server responses.
 */
class MockButtons {
	readonly server: WebSocketServer
	readonly received: Array<Record<string, any>> = []
	socket: WebSocket | null = null
	#waiters: Array<{ type: string; resolve: (msg: Record<string, any>) => void }> = []

	constructor(readonly installation: DeviceIdentity) {
		this.server = new WebSocketServer({ port: 0, path: '/third-party-surface/ws' })
		this.server.on('connection', (socket) => {
			this.socket = socket
			socket.on('message', (raw) => {
				const msg = JSON.parse((raw as Buffer).toString('utf8')) as Record<string, any>
				this.received.push(msg)
				if (msg.type === 'ping') {
					socket.send(JSON.stringify({ id: 'srv', responseId: msg.id, type: 'pong', data: { result: true } }))
				}
				const waiter = this.#waiters.find((w) => w.type === msg.type)
				if (waiter) {
					this.#waiters.splice(this.#waiters.indexOf(waiter), 1)
					waiter.resolve(msg)
				}
			})
			this.sendEvent('hello', { supportedApiVersions: [1] })
		})
	}

	get url(): string {
		return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}/third-party-surface/ws`
	}

	async next(type: string): Promise<Record<string, any>> {
		const existing = this.received.find((msg) => msg.type === type && !msg.__consumed)
		if (existing) {
			existing.__consumed = true
			return Promise.resolve(existing)
		}
		return new Promise((resolve) =>
			this.#waiters.push({
				type,
				resolve: (msg) => {
					msg.__consumed = true
					resolve(msg)
				},
			}),
		)
	}

	sendEvent(type: string, data: unknown): void {
		this.socket?.send(JSON.stringify({ type: 'event', data: { type, data } }))
	}

	/** Run the server half of the mutual challenge. Returns the announce message */
	async handshake(options: { tamperSignature?: boolean } = {}): Promise<Record<string, any>> {
		const announce = await this.next('announce')

		const serverNonce = generateNonce()
		const serverTimestamp = Date.now()
		this.sendEvent('authChallenge', {
			challenge: serverNonce.toString('base64'),
			timestamp: serverTimestamp,
			installationCertificate: this.installation.certificate,
		})

		const response = await this.next('authChallengeResponse')
		const deviceOk = verifyChallenge(
			serverNonce,
			serverTimestamp,
			Buffer.from(response.data.signature, 'base64'),
			announce.data.certificate,
		)
		expect(deviceOk).toBe(true)

		const clientNonce = Buffer.from(response.data.challenge, 'base64')
		const signature = signChallenge(clientNonce, response.data.timestamp, this.installation.privateKey)
		if (options.tamperSignature) signature[10] ^= 0xff
		this.sendEvent('authChallengeResponse', { signature: signature.toString('base64') })
		return announce
	}

	async close(): Promise<void> {
		for (const client of this.server.clients) client.terminate()
		await new Promise<void>((resolve) => this.server.close(() => resolve()))
	}
}

let device: DeviceIdentity
let installation: DeviceIdentity
let otherInstallation: DeviceIdentity

beforeAll(async () => {
	;[device, installation, otherInstallation] = await Promise.all([
		generateDeviceIdentity('Device'),
		generateDeviceIdentity('Installation'),
		generateDeviceIdentity('Other installation'),
	])
})

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function setup(installationIdentity: DeviceIdentity, overrides: Partial<SurfaceClientOptions> = {}) {
	const mock = new MockButtons(installationIdentity)
	await once(mock.server, 'listening')
	const client = new ButtonsSurfaceClient({
		url: mock.url,
		identity: { uuid: '9f6b6f2e-8a24-4f1b-b1a2-1c9f0e9df3aa', ...device },
		pinnedInstallationFingerprint: null,
		trustedTlsFingerprint: null,
		label: 'Test surface',
		model: 'Companion',
		vendor: 'Bitfocus',
		gridCols: 4,
		gridRows: 2,
		tileWidth: 72,
		tileHeight: 72,
		requestSetGridPermission: false,
		...overrides,
	})
	cleanups.push(async () => {
		client.stop()
		await mock.close()
	})
	return { mock, client }
}

describe('ButtonsSurfaceClient', () => {
	it('announces, completes the mutual challenge, pins the installation and runs a session', async () => {
		const { mock, client } = await setup(installation)
		const pinned = once(client, 'pinned')
		client.start()

		const announce = await mock.handshake()
		expect(announce.data).toMatchObject({
			uuid: '9f6b6f2e-8a24-4f1b-b1a2-1c9f0e9df3aa',
			label: 'Test surface',
			gridCols: 4,
			gridRows: 2,
			resolutionWidth: 72,
			resolutionHeight: 72,
			requestSetGridPermission: false,
		})
		expect(typeof announce.id).toBe('string')

		await mock.next('authAccepted')
		expect(await pinned).toEqual([certificateFingerprint(installation.certificate)])
		expect(client.connectionState).toBe('connected')

		// Pings only start after the handshake
		const firstPing = mock.received.findIndex((msg) => msg.type === 'ping')
		const accepted = mock.received.findIndex((msg) => msg.type === 'authAccepted')
		expect(firstPing === -1 || firstPing > accepted).toBe(true)
		await mock.next('ping')

		// Presses are not sent before adoption
		mock.sendEvent('status', { status: 'unadopted' })
		await once(client, 'status')
		expect(client.buttonPress(0, true)).toBe(false)

		// Adoption
		const frame = once(client, 'frame')
		mock.sendEvent('status', { status: 'adopted' })
		mock.sendEvent('surfaceSettings/v1', {
			found: true,
			enabled: true,
			uuid: '9f6b6f2e-8a24-4f1b-b1a2-1c9f0e9df3aa',
			label: 'Studio surface',
			model: 'Companion',
			vendor: 'Bitfocus',
			gridCols: 4,
			gridRows: 2,
			tileWidth: 72,
			tileHeight: 72,
		})
		mock.sendEvent('status', { status: 'ready' })
		mock.sendEvent('frame/v1', { index: 5, format: 'jpeg', data: '/9j/4AAQ' })
		expect(await frame).toEqual([5, '/9j/4AAQ'])

		expect(client.buttonPress(5, true)).toBe(true)
		expect((await mock.next('buttonPress/v1')).data).toEqual({ index: 5, state: true })

		client.setResolution(96, 96)
		expect((await mock.next('setResolution/v1')).data).toEqual({ width: 96, height: 96 })

		// Without permission a grid change is not sent
		client.setGrid(8, 4)
		client.buttonPress(5, false)
		await mock.next('buttonPress/v1')
		expect(mock.received.some((msg) => msg.type === 'setGrid/v1')).toBe(false)
	})

	it('accepts an installation matching the pin', async () => {
		const { mock, client } = await setup(installation, {
			pinnedInstallationFingerprint: certificateFingerprint(installation.certificate),
		})
		client.start()
		await mock.handshake()
		await mock.next('authAccepted')
	})

	it('rejects an installation that does not match the pin, and stops', async () => {
		const { mock, client } = await setup(otherInstallation, {
			pinnedInstallationFingerprint: certificateFingerprint(installation.certificate),
		})
		const terminal = once(client, 'terminal')
		client.start()
		await mock.next('announce')
		mock.sendEvent('authChallenge', {
			challenge: generateNonce().toString('base64'),
			timestamp: Date.now(),
			installationCertificate: otherInstallation.certificate,
		})
		expect((await mock.next('authRejected')).data).toEqual({ reason: 'installation certificate changed' })
		expect(await terminal).toEqual(['installation certificate changed'])
		expect(mock.received.some((msg) => msg.type === 'authChallengeResponse')).toBe(false)
	})

	it('rejects a bad installation signature', async () => {
		const { mock, client } = await setup(installation)
		const terminal = once(client, 'terminal')
		client.start()
		await mock.handshake({ tamperSignature: true })
		expect((await mock.next('authRejected')).data).toEqual({ reason: 'installation challenge failed' })
		expect(await terminal).toEqual(['installation challenge failed'])
	})

	it('stops when overtaken', async () => {
		const { mock, client } = await setup(installation)
		const terminal = once(client, 'terminal')
		client.start()
		await mock.handshake()
		await mock.next('authAccepted')
		mock.sendEvent('status', { status: 'overtaken' })
		expect((await terminal)[0]).toMatch(/took over/)
	})

	it('sends setGrid when it was requested at adoption', async () => {
		const { mock, client } = await setup(installation, { requestSetGridPermission: true })
		client.start()
		await mock.handshake()
		await mock.next('authAccepted')
		mock.sendEvent('status', { status: 'ready' })
		await once(client, 'status')
		client.setGrid(8, 4)
		expect((await mock.next('setGrid/v1')).data).toEqual({ cols: 8, rows: 4 })
	})
})
