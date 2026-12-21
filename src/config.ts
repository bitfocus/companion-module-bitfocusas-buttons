import { hostname } from 'node:os'
import type { DropdownChoice, SomeCompanionConfigField } from '@companion-module/base'
import { TRUST_ANY_CERTIFICATE, formatFingerprint, type UntrustedCertificate } from './tls.js'
import { MAX_GRID_DIMENSION, MAX_TILE_SIZE, MIN_TILE_SIZE } from './protocol.js'

export type ModuleConfig = {
	/** `address:port` of an install picked from Companion's bonjour discovery, or null for a manual URL */
	bonjourHost: string | null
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
	trustedTlsFingerprint: string,
	untrustedCertificate: UntrustedCertificate | null,
): SomeCompanionConfigField[] {
	const tlsChoices: DropdownChoice[] = [
		{ id: '', label: 'None' },
		{ id: TRUST_ANY_CERTIFICATE, label: 'Accept any (insecure)' },
	]
	if (trustedTlsFingerprint && trustedTlsFingerprint !== TRUST_ANY_CERTIFICATE) {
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
			value:
				'Requires a paid Bitfocus Buttons license; the free version does not support third-party surfaces. Enable "Third-party surfaces" in the Buttons settings, then adopt this surface in Buttons.',
		},
		{
			type: 'bonjour-device',
			id: 'bonjourHost',
			width: 12,
			label: 'Buttons',
		},
		{
			type: 'textinput',
			id: 'url',
			width: 12,
			label: 'Buttons URL',
			description: 'e.g. https://buttons.example.com',
			default: '',
			isVisibleExpression: '!$(options:bonjourHost)',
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
