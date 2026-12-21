import { once } from 'node:events'
import { createServer as createNetServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { createServer as createTlsServer } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { generateDeviceIdentity } from '../identity.js'
import { normalizeButtonsUrl, parseHostPort, urlForBonjourHost } from '../url.js'

describe('normalizeButtonsUrl', () => {
	it('keeps full websocket URLs', () => {
		expect(normalizeButtonsUrl('wss://buttons.example.com/third-party-surface/ws')).toBe(
			'wss://buttons.example.com/third-party-surface/ws',
		)
		expect(normalizeButtonsUrl('ws://10.0.0.5:8080/custom/path')).toBe('ws://10.0.0.5:8080/custom/path')
	})

	it('converts web UI URLs and adds the default path', () => {
		expect(normalizeButtonsUrl('https://buttons.example.com')).toBe('wss://buttons.example.com/third-party-surface/ws')
		expect(normalizeButtonsUrl('http://10.0.0.5:8080/')).toBe('ws://10.0.0.5:8080/third-party-surface/ws')
	})

	it('accepts a bare host', () => {
		expect(normalizeButtonsUrl(' 10.0.0.5:8080 ')).toBe('ws://10.0.0.5:8080/third-party-surface/ws')
	})

	it('rejects junk', () => {
		expect(normalizeButtonsUrl('')).toBeNull()
		expect(normalizeButtonsUrl('ftp://example.com')).toBeNull()
		expect(normalizeButtonsUrl('http://')).toBeNull()
	})
})

describe('parseHostPort', () => {
	it('parses bonjour field values', () => {
		expect(parseHostPort('10.0.0.5:3003')).toEqual({ host: '10.0.0.5', port: 3003 })
		expect(parseHostPort('[fe80::1]:443')).toEqual({ host: 'fe80::1', port: 443 })
		expect(parseHostPort('10.0.0.5')).toBeNull()
		expect(parseHostPort('10.0.0.5:99999')).toBeNull()
	})
})

describe('urlForBonjourHost', () => {
	const servers: Array<{ server: Server; sockets: Set<Socket> }> = []
	afterEach(async () => {
		for (const { server, sockets } of servers.splice(0)) {
			// close() waits for open connections, so drop them first
			for (const socket of sockets) socket.destroy()
			await new Promise((resolve) => server.close(resolve))
		}
	})

	async function listen(server: Server): Promise<number> {
		const sockets = new Set<Socket>()
		servers.push({ server, sockets })
		server.on('connection', (socket) => {
			sockets.add(socket)
			socket.on('error', () => {})
			socket.on('close', () => sockets.delete(socket))
		})
		server.listen(0, '127.0.0.1')
		await once(server, 'listening')
		return (server.address() as AddressInfo).port
	}

	it('uses wss:// when the port speaks TLS', async () => {
		const identity = await generateDeviceIdentity('localhost')
		const port = await listen(createTlsServer({ cert: identity.certificate, key: identity.privateKey }))
		expect(await urlForBonjourHost(`127.0.0.1:${port}`)).toBe(`wss://127.0.0.1:${port}/third-party-surface/ws`)
	})

	it('uses ws:// when the port does not speak TLS', async () => {
		const port = await listen(createNetServer((socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')))
		expect(await urlForBonjourHost(`127.0.0.1:${port}`)).toBe(`ws://127.0.0.1:${port}/third-party-surface/ws`)
	})
})
