import type ModuleInstance from './main.js'

export type VariablesSchema = {
	connection_state: string
	surface_status: string
	surface_label: string
	surface_enabled: boolean
	grid_columns: number
	grid_rows: number
	tile_width: number
	tile_height: number
	surface_uuid: string
	installation_fingerprint: string
}

export function UpdateVariableDefinitions(self: ModuleInstance): void {
	self.setVariableDefinitions({
		connection_state: { name: 'Connection state (disconnected, connecting, authenticating, connected)' },
		surface_status: {
			name: 'Surface status reported by Buttons (unadopted, adopted, ready, broken, ...)',
		},
		surface_label: { name: 'Surface label in Buttons' },
		surface_enabled: { name: 'Whether the surface is enabled in Buttons' },
		grid_columns: { name: 'Grid columns' },
		grid_rows: { name: 'Grid rows' },
		tile_width: { name: 'Button image width' },
		tile_height: { name: 'Button image height' },
		surface_uuid: { name: 'Surface identity (UUID)' },
		installation_fingerprint: { name: 'Fingerprint of the trusted Buttons installation' },
	})
}
