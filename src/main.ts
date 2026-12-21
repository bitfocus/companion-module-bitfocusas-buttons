import { randomUUID } from 'node:crypto'
import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { GetConfigFields, defaultLabel, type ModuleConfig, type ModuleSecrets } from './config.js'
import { UpdateVariableDefinitions, type VariablesSchema } from './variables.js'
import { UpgradeScripts } from './upgrades.js'
import { UpdateActions, type ActionsSchema } from './actions.js'
import { UpdateFeedbacks, type FeedbacksSchema, type SurfaceState } from './feedbacks.js'
import { UpdatePresets } from './presets.js'
import { ButtonsSurfaceClient, type ConnectionState } from './client.js'
import { normalizeButtonsUrl, urlForBonjourHost } from './url.js'
import { generateDeviceIdentity, isIdentityValid } from './identity.js'
import { TRUST_ANY_CERTIFICATE, isFingerprint, normalizeFingerprint, type UntrustedCertificate } from './tls.js'
import {
	MAX_GRID_DIMENSION,
	MAX_TILE_SIZE,
	MIN_TILE_SIZE,
	type SurfaceSettings,
	type SurfaceStatus,
} from './protocol.js'

export type ModuleSchema = {
	config: ModuleConfig
	secrets: ModuleSecrets
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: VariablesSchema
}

export { UpgradeScripts }

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
	const num = Number(value)
	if (!Number.isFinite(num)) return fallback
	return Math.min(max, Math.max(min, Math.round(num)))
}

/** Fill in defaults and clamp values, so the rest of the module can trust the config */
function sanitizeConfig(config: Partial<ModuleConfig>): ModuleConfig {
	return {
		bonjourHost: typeof config.bonjourHost === 'string' && config.bonjourHost ? config.bonjourHost : null,
		url: typeof config.url === 'string' ? config.url : '',
		label: typeof config.label === 'string' && config.label.trim() ? config.label.trim() : defaultLabel(),
		gridCols: clampInt(config.gridCols, 1, MAX_GRID_DIMENSION, 8),
		gridRows: clampInt(config.gridRows, 1, MAX_GRID_DIMENSION, 4),
		tileWidth: clampInt(config.tileWidth, MIN_TILE_SIZE, MAX_TILE_SIZE, 144),
		tileHeight: clampInt(config.tileHeight, MIN_TILE_SIZE, MAX_TILE_SIZE, 144),
		deviceUuid: typeof config.deviceUuid === 'string' ? config.deviceUuid.trim() : '',
		deviceCertificate: typeof config.deviceCertificate === 'string' ? config.deviceCertificate : '',
		pinnedInstallationFingerprint:
			typeof config.pinnedInstallationFingerprint === 'string'
				? config.pinnedInstallationFingerprint.trim().toLowerCase()
				: '',
		trustedTlsFingerprint:
			config.trustedTlsFingerprint === TRUST_ANY_CERTIFICATE
				? TRUST_ANY_CERTIFICATE
				: typeof config.trustedTlsFingerprint === 'string' && isFingerprint(config.trustedTlsFingerprint)
					? normalizeFingerprint(config.trustedTlsFingerprint)
					: '',
	}
}

export default class ModuleInstance extends InstanceBase<ModuleSchema> {
	config!: ModuleConfig // Setup in init()
	#secrets: ModuleSecrets = { devicePrivateKey: '' }

	#client: ButtonsSurfaceClient | null = null
	/** Bumped on every (re)start, so a slow bonjour lookup cannot start a stale client */
	#startGeneration = 0

	#connectionState: ConnectionState = 'disconnected'
	#surfaceStatus: SurfaceStatus | null = null
	#surfaceSettings: SurfaceSettings | null = null
	#terminalReason: string | null = null
	#lastCloseReason: string | null = null
	/** The last TLS certificate Buttons presented that was not trusted, offered for approval in the config */
	#untrustedCertificate: UntrustedCertificate | null = null

	/** Latest JPEG (base64) per button index */
	readonly #frames = new Map<number, string>()
	/** Which button index each image feedback is currently showing */
	readonly #tileFeedbacks = new Map<string, number>()
	readonly #dirtyTiles = new Set<number>()
	#flushScheduled = false

	constructor(internal: unknown) {
		super(internal)
	}

	async init(config: ModuleConfig, _isFirstInit: boolean, secrets: ModuleSecrets | undefined): Promise<void> {
		this.config = sanitizeConfig(config)
		this.#secrets = { devicePrivateKey: secrets?.devicePrivateKey ?? '' }

		this.updateActions()
		this.updateFeedbacks()
		this.updatePresets()
		this.updateVariableDefinitions()

		await this.#ensureIdentity()
		this.restartClient()
	}

	async destroy(): Promise<void> {
		this.#stopClient()
		this.#startGeneration++
	}

	async configUpdated(config: ModuleConfig, secrets: ModuleSecrets | undefined): Promise<void> {
		const previous = this.config
		this.config = sanitizeConfig(config)
		this.#secrets = { devicePrivateKey: secrets?.devicePrivateKey ?? this.#secrets.devicePrivateKey }

		const identityChanged = await this.#ensureIdentity()

		const needsReconnect =
			identityChanged ||
			previous.bonjourHost !== this.config.bonjourHost ||
			previous.url !== this.config.url ||
			previous.label !== this.config.label ||
			previous.deviceUuid !== this.config.deviceUuid ||
			previous.pinnedInstallationFingerprint !== this.config.pinnedInstallationFingerprint ||
			previous.trustedTlsFingerprint !== this.config.trustedTlsFingerprint

		const gridChanged = previous.gridCols !== this.config.gridCols || previous.gridRows !== this.config.gridRows
		const tileSizeChanged =
			previous.tileWidth !== this.config.tileWidth || previous.tileHeight !== this.config.tileHeight

		if (gridChanged) this.updatePresets()

		if (needsReconnect || !this.#client) {
			this.restartClient()
			return
		}

		if (tileSizeChanged) this.#client.setResolution(this.config.tileWidth, this.config.tileHeight)
		if (gridChanged) this.#client.setGrid(this.config.gridCols, this.config.gridRows)
		this.#updateVariables()
	}

	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields(this.config?.trustedTlsFingerprint ?? '', this.#untrustedCertificate)
	}

	updateActions(): void {
		UpdateActions(this)
	}

	updateFeedbacks(): void {
		UpdateFeedbacks(this)
	}

	updatePresets(): void {
		UpdatePresets(this)
	}

	updateVariableDefinitions(): void {
		UpdateVariableDefinitions(this)
		this.#updateVariables()
	}

	// ---- Public helpers for actions / feedbacks / presets ----------------------

	/** The grid Buttons uses for this surface. Buttons is authoritative once adopted, otherwise our config */
	get activeGrid(): { cols: number; rows: number } {
		const settings = this.#surfaceSettings
		if (settings?.found && settings.gridCols && settings.gridRows) {
			return { cols: settings.gridCols, rows: settings.gridRows }
		}
		return { cols: this.config.gridCols, rows: this.config.gridRows }
	}

	/** The grid to generate presets for */
	get presetGrid(): { cols: number; rows: number } {
		return { cols: this.config.gridCols, rows: this.config.gridRows }
	}

	get surfaceState(): SurfaceState {
		if (this.#connectionState !== 'connected') return 'disconnected'
		switch (this.#surfaceStatus) {
			case 'ready':
			case 'unbroken':
				return 'ready'
			case 'broken':
				return 'broken'
			case 'unadopted':
				return 'unadopted'
			default:
				return 'disconnected'
		}
	}

	#tileIndex(row: number, column: number): number | null {
		const { cols, rows } = this.activeGrid
		const r = Math.floor(Number(row))
		const c = Math.floor(Number(column))
		if (!Number.isFinite(r) || !Number.isFinite(c) || r < 0 || c < 0 || r >= rows || c >= cols) return null
		return r * cols + c
	}

	/** Send a press/release. Returns whether it was sent */
	pressTile(row: number, column: number, pressed: boolean): boolean {
		const index = this.#tileIndex(row, column)
		if (index === null) {
			this.log(
				'debug',
				`Ignoring press for row ${row}, column ${column}: outside the ${this.activeGrid.cols}x${this.activeGrid.rows} grid`,
			)
			return false
		}
		return this.#client?.buttonPress(index, pressed) ?? false
	}

	/** Get the latest JPEG for a tile, and remember which tile this feedback shows so it can be refreshed */
	getTileImage(feedbackId: string, row: number, column: number): string | undefined {
		const index = this.#tileIndex(row, column)
		if (index === null) {
			this.#tileFeedbacks.delete(feedbackId)
			return undefined
		}
		this.#tileFeedbacks.set(feedbackId, index)
		return this.#frames.get(index)
	}

	forgetTileFeedback(feedbackId: string): void {
		this.#tileFeedbacks.delete(feedbackId)
	}

	restartClient(): void {
		this.#stopClient()
		this.#terminalReason = null
		this.#lastCloseReason = null
		const generation = ++this.#startGeneration

		if (this.config.bonjourHost) {
			this.updateStatus(InstanceStatus.Connecting)
			urlForBonjourHost(this.config.bonjourHost)
				.then((url) => {
					if (generation !== this.#startGeneration) return
					if (url) this.#startClient(url)
					else this.updateStatus(InstanceStatus.BadConfig, 'Invalid discovered Buttons address')
				})
				.catch((e) => this.log('error', `Failed to resolve discovered Buttons: ${String(e)}`))
			return
		}

		const url = normalizeButtonsUrl(this.config.url)
		if (!url) {
			this.updateStatus(InstanceStatus.BadConfig, this.config.url ? 'Invalid Buttons URL' : 'No Buttons URL configured')
			this.#updateVariables()
			return
		}
		this.#startClient(url)
	}

	#startClient(url: string): void {
		if (
			!this.config.deviceUuid ||
			!isIdentityValid({ certificate: this.config.deviceCertificate, privateKey: this.#secrets.devicePrivateKey })
		) {
			this.updateStatus(InstanceStatus.UnknownError, 'Surface identity is missing')
			return
		}

		const client = new ButtonsSurfaceClient({
			url,
			identity: {
				uuid: this.config.deviceUuid,
				certificate: this.config.deviceCertificate,
				privateKey: this.#secrets.devicePrivateKey,
			},
			pinnedInstallationFingerprint: this.config.pinnedInstallationFingerprint || null,
			trustedTlsFingerprint: this.config.trustedTlsFingerprint || null,
			label: this.config.label,
			model: 'Companion',
			vendor: 'Bitfocus',
			gridCols: this.config.gridCols,
			gridRows: this.config.gridRows,
			tileWidth: this.config.tileWidth,
			tileHeight: this.config.tileHeight,
			// Companion is a software surface, so the grid should always be resizable. Buttons only grants this at
			// adoption time, so it is always requested rather than being an option that is easy to miss
			requestSetGridPermission: true,
		})
		this.#client = client

		client.on('log', (level, message) => this.log(level, message))
		client.on('connectionState', (state) => {
			this.#connectionState = state
			if (state === 'connected') {
				this.#lastCloseReason = null
				this.#untrustedCertificate = null
			}
			this.#refreshStatus()
		})
		client.on('closed', (_code, reason) => {
			this.#lastCloseReason = reason || null
			this.#refreshStatus()
		})
		client.on('status', (status) => {
			this.#surfaceStatus = status
			this.#refreshStatus()
		})
		client.on('settings', (settings) => {
			const previousGrid = this.activeGrid
			this.#surfaceSettings = settings
			const grid = this.activeGrid
			if (grid.cols !== previousGrid.cols || grid.rows !== previousGrid.rows) {
				this.checkFeedbacks('tile_image')
			}
			if (
				settings?.found &&
				(settings.gridCols !== this.config.gridCols || settings.gridRows !== this.config.gridRows)
			) {
				this.log(
					'warn',
					`Buttons has this surface as ${settings.gridCols}x${settings.gridRows}, but it is configured as ${this.config.gridCols}x${this.config.gridRows}. ` +
						'If Buttons does not follow grid changes, delete the surface in Buttons and adopt it again.',
				)
			}
			this.#updateVariables()
		})
		client.on('frame', (index, jpeg) => {
			this.#frames.set(index, jpeg)
			this.#markDirty(index)
		})
		client.on('clearFrames', () => {
			if (this.#frames.size === 0) return
			this.#frames.clear()
			this.checkFeedbacks('tile_image')
		})
		client.on('pinned', (fingerprint) => {
			this.config.pinnedInstallationFingerprint = fingerprint
			this.saveConfig(this.config, this.#secrets)
			this.#updateVariables()
		})
		client.on('untrustedCertificate', (certificate) => {
			this.#untrustedCertificate = certificate
		})
		client.on('terminal', (reason) => {
			this.#terminalReason = reason
			this.#refreshStatus()
		})

		this.#refreshStatus()
		client.start()
	}

	// ---- Internals ---------------------------------------------------------------

	#stopClient(): void {
		const client = this.#client
		this.#client = null
		if (client) {
			client.removeAllListeners()
			client.stop()
		}
		this.#connectionState = 'disconnected'
		this.#surfaceStatus = null
		this.#surfaceSettings = null
		if (this.#frames.size > 0) {
			this.#frames.clear()
			this.checkFeedbacks('tile_image')
		}
	}

	/**
	 * Make sure there is a usable identity (UUID, certificate and private key), generating and saving one if not.
	 * Returns whether a new identity was created.
	 */
	async #ensureIdentity(): Promise<boolean> {
		const hasValidKeys = isIdentityValid({
			certificate: this.config.deviceCertificate,
			privateKey: this.#secrets.devicePrivateKey,
		})
		if (this.config.deviceUuid && hasValidKeys) return false

		if (this.config.deviceUuid) {
			this.log('warn', 'Stored surface certificate is missing or invalid; creating a new surface identity')
		} else {
			this.log('info', 'Creating a new surface identity')
		}

		// A new certificate must go with a new UUID: Buttons binds the certificate to the UUID at adoption
		const identity = await generateDeviceIdentity(this.config.label)
		this.config.deviceUuid = randomUUID()
		this.config.deviceCertificate = identity.certificate
		this.#secrets.devicePrivateKey = identity.privateKey
		this.saveConfig(this.config, this.#secrets)
		return true
	}

	#markDirty(index: number): void {
		this.#dirtyTiles.add(index)
		if (this.#flushScheduled) return
		this.#flushScheduled = true
		// Coalesce bursts of frames into a single feedback recheck
		setImmediate(() => {
			this.#flushScheduled = false
			const ids: string[] = []
			for (const [feedbackId, index] of this.#tileFeedbacks) {
				if (this.#dirtyTiles.has(index)) ids.push(feedbackId)
			}
			this.#dirtyTiles.clear()
			if (ids.length > 0) this.checkFeedbacksById(...ids)
		})
	}

	#refreshStatus(): void {
		if (this.#terminalReason) {
			const hint = this.#untrustedCertificate ? '. Trust it in the connection settings' : ''
			this.updateStatus(InstanceStatus.ConnectionFailure, this.#terminalReason + hint)
		} else {
			switch (this.#connectionState) {
				case 'disconnected':
				case 'connecting':
					// While retrying, keep showing why the last attempt failed rather than flickering between states
					if (this.#lastCloseReason) {
						this.updateStatus(InstanceStatus.ConnectionFailure, this.#lastCloseReason)
					} else {
						this.updateStatus(
							this.#connectionState === 'connecting' ? InstanceStatus.Connecting : InstanceStatus.Disconnected,
						)
					}
					break
				case 'authenticating':
					this.updateStatus(InstanceStatus.Connecting, 'Authenticating')
					break
				case 'connected':
					switch (this.#surfaceStatus) {
						case 'ready':
						case 'unbroken':
							this.updateStatus(InstanceStatus.Ok)
							break
						case 'broken':
							this.updateStatus(InstanceStatus.UnknownWarning, 'Buttons renderer unavailable')
							break
						case 'unadopted':
							this.updateStatus(InstanceStatus.UnknownWarning, 'Waiting to be adopted in Buttons')
							break
						default:
							this.updateStatus(InstanceStatus.Connecting, 'Starting surface session')
							break
					}
					break
			}
		}

		this.#updateVariables()
		this.checkFeedbacks('surface_state')
	}

	#updateVariables(): void {
		const settings = this.#surfaceSettings?.found ? this.#surfaceSettings : null
		const grid = this.activeGrid
		this.setVariableValues({
			connection_state: this.#connectionState,
			surface_status: this.#surfaceStatus ?? '',
			surface_label: settings?.label ?? '',
			surface_enabled: settings?.enabled ?? false,
			grid_columns: grid.cols,
			grid_rows: grid.rows,
			tile_width: settings?.tileWidth ?? this.config.tileWidth,
			tile_height: settings?.tileHeight ?? this.config.tileHeight,
			surface_uuid: this.config.deviceUuid,
			installation_fingerprint: this.config.pinnedInstallationFingerprint,
		})
	}
}
