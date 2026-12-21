import { hostname } from 'node:os'
import type { DropdownChoice, SomeCompanionConfigField } from '@companion-module/base'
import type { DiscoveredEndpoint } from './discovery.js'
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
}

export type ModuleSecrets = {
	devicePrivateKey: string
}

export function defaultLabel(): string {
	return `Companion (${hostname()})`
}

export function GetConfigFields(discovered: DiscoveredEndpoint[], currentUrl: string): SomeCompanionConfigField[] {
	const choices: DropdownChoice[] = discovered.map((endpoint) => ({ id: endpoint.url, label: endpoint.label }))
	if (currentUrl && !choices.some((choice) => choice.id === currentUrl)) {
		choices.unshift({ id: currentUrl, label: currentUrl })
	}

	return [
		{
			type: 'static-text',
			id: 'info',
			width: 12,
			label: 'About',
			value:
				'Makes this Companion appear in Bitfocus Buttons as a third-party surface. ' +
				'Enable "Third-party surfaces" in the Buttons settings, then adopt this surface in Buttons once it has connected.',
		},
		{
			type: 'dropdown',
			id: 'url',
			width: 12,
			label: 'Buttons URL',
			description:
				'Pick a Buttons install discovered on the network, or type its address, e.g. wss://buttons.example.com/third-party-surface/ws. ' +
				'A web UI address like https://buttons.example.com also works.' +
				(discovered.length === 0 ? ' (No installs discovered over mDNS yet)' : ''),
			choices,
			default: '',
			allowCustom: true,
		},
		{
			type: 'textinput',
			id: 'label',
			width: 12,
			label: 'Surface name',
			description: 'Shown in Buttons when adopting this surface',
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
			description:
				'Generated automatically. Clear this to create a brand new identity; Buttons will then see this as a new surface that needs adopting.',
			default: '',
		},
		{
			type: 'textinput',
			id: 'pinnedInstallationFingerprint',
			width: 12,
			label: 'Trusted Buttons installation',
			description:
				'Fingerprint of the Buttons installation this surface trusts, saved on first connection. Clear this to trust a different (or reinstalled) Buttons.',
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
