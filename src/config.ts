import { hostname } from 'node:os'
import type { DropdownChoice, SomeCompanionConfigField } from '@companion-module/base'
import type { DiscoveredEndpoint } from './discovery.js'
import { formatFingerprint, type UntrustedCertificate } from './tls.js'
import { MAX_GRID_DIMENSION, MAX_TILE_SIZE, MIN_TILE_SIZE } from './protocol.js'

export type ModuleConfig = {
	url: string
	label: string
	gridCols: number
	gridRows: number
	tileWidth: number
	tileHeight: number
	/** Stable device identity, generated on first run */
	deviceUuid: string
	deviceCertificate: string
	/** SHA-256 fingerprint of the Buttons installation certificate, pinned on first successful handshake */
	pinnedInstallationFingerprint: string
	/** SHA-256 fingerprint of a TLS certificate the user approved, for Buttons with a self-signed certificate */
	trustedTlsFingerprint: string
}

export type ModuleSecrets = {
	devicePrivateKey: string
}

export function defaultLabel(): string {
	return `Companion (${hostname()})`
}

export function GetConfigFields(
	discovered: DiscoveredEndpoint[],
	currentUrl: string,
	trustedTlsFingerprint: string,
	untrustedCertificate: UntrustedCertificate | null,
): SomeCompanionConfigField[] {
	const choices: DropdownChoice[] = discovered.map((endpoint) => ({ id: endpoint.url, label: endpoint.label }))
	if (currentUrl && !choices.some((choice) => choice.id === currentUrl)) {
		choices.unshift({ id: currentUrl, label: currentUrl })
	}

	const tlsChoices: DropdownChoice[] = [{ id: '', label: 'None' }]
	if (trustedTlsFingerprint) {
		tlsChoices.push({ id: trustedTlsFingerprint, label: formatFingerprint(trustedTlsFingerprint) })
	}
	if (untrustedCertificate && untrustedCertificate.fingerprint !== trustedTlsFingerprint) {
		tlsChoices.push({
			id: untrustedCertificate.fingerprint,
			label: `Trust ${formatFingerprint(untrustedCertificate.fingerprint)}`,
		})
	}

	return [
		{
			type: 'static-text',
			id: 'info',
			width: 12,
			label: 'About',
			value: 'Enable "Third-party surfaces" in the Buttons settings, then adopt this surface in Buttons.',
		},
		{
			type: 'dropdown',
			id: 'url',
			width: 12,
			label: 'Buttons URL',
			description: 'Pick a discovered install, or enter an address such as https://buttons.example.com',
			choices,
			default: '',
			allowCustom: true,
		},
		{
			type: 'dropdown',
			id: 'trustedTlsFingerprint',
			width: 12,
			label: 'Trusted TLS certificate',
			description: 'Only needed for a self-signed certificate',
			choices: tlsChoices,
			default: '',
			allowCustom: true,
		},
		{
			type: 'textinput',
			id: 'label',
			width: 12,
			label: 'Surface name',
			default: defaultLabel(),
		},
		{
			type: 'number',
			id: 'gridCols',
			width: 6,
			label: 'Columns',
			min: 1,
			max: MAX_GRID_DIMENSION,
			default: 8,
		},
		{
			type: 'number',
			id: 'gridRows',
			width: 6,
			label: 'Rows',
			min: 1,
			max: MAX_GRID_DIMENSION,
			default: 4,
		},
		{
			type: 'number',
			id: 'tileWidth',
			width: 6,
			label: 'Button image width (px)',
			min: MIN_TILE_SIZE,
			max: MAX_TILE_SIZE,
			default: 144,
		},
		{
			type: 'number',
			id: 'tileHeight',
			width: 6,
			label: 'Button image height (px)',
			min: MIN_TILE_SIZE,
			max: MAX_TILE_SIZE,
			default: 144,
		},
		{
			type: 'textinput',
			id: 'deviceUuid',
			width: 12,
			label: 'Surface identity',
			description: 'Clear to create a new identity (needs adopting again)',
			default: '',
		},
		{
			type: 'textinput',
			id: 'pinnedInstallationFingerprint',
			width: 12,
			label: 'Trusted Buttons installation',
			description: 'Clear to trust a different Buttons',
			default: '',
		},
		{
			type: 'textinput',
			id: 'deviceCertificate',
			width: 12,
			label: 'Surface certificate',
			default: '',
			isVisibleExpression: 'false',
		},
		{
			type: 'secret-text',
			id: 'devicePrivateKey',
			width: 12,
			label: 'Surface private key',
			default: '',
			isVisibleExpression: 'false',
		},
	]
}
