import { describe, expect, it } from 'vitest'
import { endpointsForService, normalizeButtonsUrl } from '../discovery.js'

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

describe('endpointsForService', () => {
	it('builds URLs from TXT records, hostname and advertised IPv4 addresses', () => {
		const endpoints = endpointsForService({
			name: 'Studio Buttons',
			host: 'studio.local.',
			port: 8443,
			txt: { path: '/third-party-surface/ws', proto: 'wss', ipv4: '10.0.0.5, 192.168.1.20,bogus' },
			addresses: ['10.0.0.5', 'fe80::1'],
		})
		expect(endpoints.map((e) => e.url)).toEqual([
			'wss://studio.local:8443/third-party-surface/ws',
			'wss://10.0.0.5:8443/third-party-surface/ws',
			'wss://192.168.1.20:8443/third-party-surface/ws',
		])
	})

	it('omits default ports and falls back to the default path', () => {
		const endpoints = endpointsForService({ name: 'B', host: 'b.local', port: 80, txt: {}, addresses: [] })
		expect(endpoints.map((e) => e.url)).toEqual(['ws://b.local/third-party-surface/ws'])
	})
})
