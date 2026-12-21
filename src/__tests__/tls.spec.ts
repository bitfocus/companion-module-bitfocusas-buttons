import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { ButtonsSurfaceClient } from '../client.js'
import { certificateFingerprint, generateDeviceIdentity, type DeviceIdentity } from '../identity.js'
import { TRUST_ANY_CERTIFICATE, type UntrustedCertificate } from '../tls.js'

let dir: string
let device: DeviceIdentity
/** Like Buttons' default: self-signed, issued for localhost */
let selfSigned: { cert: string; key: string }
/** Signed by a CA the client trusts, issued for 127.0.0.1 */
let caSigned: { cert: string; key: string; ca: string }

function openssl(...args: string[]): void {
	execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' })
}

beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), 'buttons-tls-'))
	device = await generateDeviceIdentity('Device')

	openssl(
		'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'self.key', '-out', 'self.pem', '-days', '1',
		'-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
	) // prettier-ignore
	selfSigned = { cert: readFileSync(join(dir, 'self.pem'), 'utf8'), key: readFileSync(join(dir, 'self.key'), 'utf8') }

	openssl(
		'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1',
		'-subj', '/CN=Test CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign',
	) // prettier-ignore
	openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=127.0.0.1')
	writeFileSync(join(dir, 'leaf.ext'), 'subjectAltName=IP:127.0.0.1\n')
	openssl(
		'x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
		'-out', 'leaf.pem', '-days', '1', '-extfile', 'leaf.ext',
	) // prettier-ignore
	caSigned = {
		cert: readFileSync(join(dir, 'leaf.pem'), 'utf8'),
		key: readFileSync(join(dir, 'leaf.key'), 'utf8'),
		ca: readFileSync(join(dir, 'ca.pem'), 'utf8'),
	}
})

afterAll(() => {
	if (dir) rmSync(dir, { recursive: true, force: true })
})

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** An HTTPS websocket server that records whether a surface announced itself */
async function startServer(tls: { cert: string; key: string }): Promise<{ url: string; announced: Promise<unknown> }> {
	const server: Server = createServer(tls)
	const wss = new WebSocketServer({ server, path: '/third-party-surface/ws' })
	const announced = new Promise((resolve) => {
		wss.on('connection', (socket) => {
			socket.on('message', (raw) => {
				const msg = JSON.parse((raw as Buffer).toString('utf8')) as { type: string }
				if (msg.type === 'announce') resolve(msg)
			})
			socket.send(JSON.stringify({ type: 'event', data: { type: 'hello', data: { supportedApiVersions: [1] } } }))
		})
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	cleanups.push(async () => {
		for (const client of wss.clients) client.terminate()
		wss.close()
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	})
	const { port } = server.address() as AddressInfo
	return { url: `wss://127.0.0.1:${port}/third-party-surface/ws`, announced }
}

function createClient(url: string, trustedTlsFingerprint: string | null, extraCa?: string[]) {
	const client = new ButtonsSurfaceClient({
		url,
		identity: { uuid: '9f6b6f2e-8a24-4f1b-b1a2-1c9f0e9df3aa', ...device },
		pinnedInstallationFingerprint: null,
		trustedTlsFingerprint,
		extraCa,
		label: 'Test surface',
		model: 'Companion',
		vendor: 'Bitfocus',
		gridCols: 4,
		gridRows: 2,
		tileWidth: 72,
		tileHeight: 72,
		requestSetGridPermission: true,
	})
	cleanups.push(() => client.stop())
	return client
}

describe('TLS certificate trust', () => {
	it('refuses a self-signed certificate that has not been approved, reporting its fingerprint', async () => {
		const server = await startServer(selfSigned)
		const client = createClient(server.url, null)
		const untrusted = once(client, 'untrustedCertificate')
		const terminal = once(client, 'terminal')
		client.start()

		const [certificate] = (await untrusted) as [UntrustedCertificate]
		expect(certificate.fingerprint).toBe(certificateFingerprint(selfSigned.cert))
		expect((await terminal)[0]).toMatch(/Untrusted TLS certificate/)
	})

	it('connects to a self-signed certificate once its fingerprint is approved', async () => {
		const server = await startServer(selfSigned)
		const client = createClient(server.url, certificateFingerprint(selfSigned.cert))
		client.start()
		await server.announced
	})

	it('accepts any certificate when explicitly told to', async () => {
		const server = await startServer(selfSigned)
		const client = createClient(server.url, TRUST_ANY_CERTIFICATE)
		client.start()
		await server.announced
	})

	it('refuses a self-signed certificate that differs from the approved one', async () => {
		const server = await startServer(selfSigned)
		const client = createClient(server.url, 'ab'.repeat(32))
		const untrusted = once(client, 'untrustedCertificate')
		client.start()
		const [certificate] = (await untrusted) as [UntrustedCertificate]
		expect(certificate.reason).toBe('changed')
	})

	it('trusts a CA-signed certificate for the right host without any approval', async () => {
		const server = await startServer(caSigned)
		const client = createClient(server.url, null, [caSigned.ca])
		let refused = false
		client.on('untrustedCertificate', () => {
			refused = true
		})
		client.start()
		await server.announced
		expect(refused).toBe(false)
	})
})
