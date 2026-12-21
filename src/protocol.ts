/**
 * Wire types for the Bitfocus Buttons third-party surface protocol, version 1.
 *
 * Written from the published JSON schema (`/third-party-surface/schema/v1.json`) and the protocol documentation.
 * Every server payload is validated at runtime before use, so these types describe the shapes we accept rather than
 * trusting the server blindly.
 */

export const PROTOCOL_VERSION = 1

export const DEFAULT_WS_PATH = '/third-party-surface/ws'

export const MAX_GRID_DIMENSION = 64
export const MIN_TILE_SIZE = 8
export const MAX_TILE_SIZE = 1024

export const MDNS_SERVICE_TYPE = 'btns-ws-surf'

export type SurfaceStatus = 'unadopted' | 'adopted' | 'ready' | 'broken' | 'unbroken' | 'overtaken' | 'rejected'

const SURFACE_STATUSES: ReadonlySet<string> = new Set<SurfaceStatus>([
	'unadopted',
	'adopted',
	'ready',
	'broken',
	'unbroken',
	'overtaken',
	'rejected',
])

export interface AnnounceData {
	uuid: string
	label: string | null
	model: string | null
	vendor: string | null
	gridCols: number
	gridRows: number
	resolutionWidth: number
	resolutionHeight: number
	requestSetGridPermission: boolean
	certificate: string
}

/** Messages we send to Buttons, without the `id` which is added at send time */
export type OutgoingMessage =
	| { type: 'announce'; data: AnnounceData }
	| { type: 'authChallengeResponse'; data: { signature: string; challenge: string; timestamp: number } }
	| { type: 'authAccepted' }
	| { type: 'authRejected'; data: { reason: string } }
	| { type: 'ping' }
	| { type: 'leave' }
	| { type: 'buttonPress/v1'; data: { index: number; state: boolean } }
	| { type: 'setGrid/v1'; data: { cols: number; rows: number } }
	| { type: 'setResolution/v1'; data: { width: number; height: number } }

export type SurfaceSettings =
	| { found: false }
	| {
			found: true
			enabled: boolean
			uuid: string
			label: string
			model: string | null
			vendor: string | null
			gridCols: number | null
			gridRows: number | null
			tileWidth: number | null
			tileHeight: number | null
	  }

export type ServerEvent =
	| { type: 'hello'; supportedApiVersions: number[] }
	| { type: 'authChallenge'; challenge: string; timestamp: number; installationCertificate: string }
	| { type: 'authChallengeResponse'; signature: string }
	| { type: 'authRejected'; reason: string }
	| { type: 'status'; status: SurfaceStatus }
	| { type: 'surfaceSettings'; settings: SurfaceSettings }
	| { type: 'frame'; index: number; format: string; data: string }

export type ServerResponse =
	{ type: 'error'; responseId: string; message: string } | { type: 'ack'; responseId: string; kind: string }

export type ParsedServerMessage =
	| { kind: 'event'; event: ServerEvent }
	| { kind: 'response'; response: ServerResponse }
	| { kind: 'unknown'; description: string }

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0
}

function nullableString(value: unknown): string | null {
	return typeof value === 'string' ? value : null
}

function nullableNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseEvent(type: string, data: unknown): ServerEvent | string {
	const payload = isObject(data) ? data : {}

	switch (type) {
		case 'hello': {
			const versions = payload.supportedApiVersions
			if (!Array.isArray(versions)) return 'hello without supportedApiVersions'
			return { type: 'hello', supportedApiVersions: versions.filter((v): v is number => typeof v === 'number') }
		}
		case 'authChallenge': {
			const { challenge, timestamp, installationCertificate } = payload
			if (
				!isNonEmptyString(challenge) ||
				!isNonNegativeInteger(timestamp) ||
				!isNonEmptyString(installationCertificate)
			)
				return 'malformed authChallenge'
			return { type: 'authChallenge', challenge, timestamp, installationCertificate }
		}
		case 'authChallengeResponse': {
			if (!isNonEmptyString(payload.signature)) return 'malformed authChallengeResponse'
			return { type: 'authChallengeResponse', signature: payload.signature }
		}
		case 'authRejected': {
			return { type: 'authRejected', reason: isNonEmptyString(payload.reason) ? payload.reason : 'no reason given' }
		}
		case 'status': {
			const status = payload.status
			if (typeof status !== 'string' || !SURFACE_STATUSES.has(status)) return `unknown status ${String(status)}`
			return { type: 'status', status: status as SurfaceStatus }
		}
		case 'surfaceSettings/v1': {
			if (payload.found !== true) return { type: 'surfaceSettings', settings: { found: false } }
			return {
				type: 'surfaceSettings',
				settings: {
					found: true,
					enabled: payload.enabled === true,
					uuid: typeof payload.uuid === 'string' ? payload.uuid : '',
					label: typeof payload.label === 'string' ? payload.label : '',
					model: nullableString(payload.model),
					vendor: nullableString(payload.vendor),
					gridCols: nullableNumber(payload.gridCols),
					gridRows: nullableNumber(payload.gridRows),
					tileWidth: nullableNumber(payload.tileWidth),
					tileHeight: nullableNumber(payload.tileHeight),
				},
			}
		}
		case 'frame/v1': {
			const { index, format } = payload
			if (!isNonNegativeInteger(index) || typeof format !== 'string' || !isNonEmptyString(payload.data))
				return 'malformed frame/v1'
			return { type: 'frame', index, format, data: payload.data }
		}
		default:
			return `unknown event type ${type}`
	}
}

/** Parse and validate a raw message from Buttons */
export function parseServerMessage(raw: string): ParsedServerMessage {
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch {
		return { kind: 'unknown', description: 'invalid JSON' }
	}
	if (!isObject(parsed) || typeof parsed.type !== 'string') {
		return { kind: 'unknown', description: 'message without a type' }
	}

	if (parsed.type === 'event') {
		const inner = parsed.data
		if (!isObject(inner) || typeof inner.type !== 'string') {
			return { kind: 'unknown', description: 'event without an inner type' }
		}
		const event = parseEvent(inner.type, inner.data)
		if (typeof event === 'string') return { kind: 'unknown', description: event }
		return { kind: 'event', event }
	}

	const responseId = typeof parsed.responseId === 'string' ? parsed.responseId : ''
	if (parsed.type === 'error') {
		const data = isObject(parsed.data) ? parsed.data : {}
		const message = isNonEmptyString(data.message) ? data.message : 'unknown error'
		return { kind: 'response', response: { type: 'error', responseId, message } }
	}
	return { kind: 'response', response: { type: 'ack', responseId, kind: parsed.type } }
}
