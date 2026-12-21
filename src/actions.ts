import type { SomeCompanionActionInputField } from '@companion-module/base'
import type ModuleInstance from './main.js'
import { MAX_GRID_DIMENSION } from './protocol.js'

export type PressMode = 'press' | 'release' | 'tap'

export type ActionsSchema = {
	press: {
		options: {
			row: number
			column: number
			mode: PressMode
		}
	}
	reconnect: {
		options: Record<string, never>
	}
}

export const TILE_OPTIONS = [
	{
		type: 'number',
		id: 'row',
		label: 'Row',
		description: '0 is the top row',
		default: 0,
		min: 0,
		max: MAX_GRID_DIMENSION - 1,
	},
	{
		type: 'number',
		id: 'column',
		label: 'Column',
		description: '0 is the left column',
		default: 0,
		min: 0,
		max: MAX_GRID_DIMENSION - 1,
	},
] as const satisfies SomeCompanionActionInputField<'row' | 'column'>[]

export function UpdateActions(self: ModuleInstance): void {
	self.setActionDefinitions({
		press: {
			name: 'Press button on Buttons surface',
			description:
				'Send a press or release for a button on the Buttons surface. Use "Press" on button down and "Release" on button up.',
			options: [
				...TILE_OPTIONS,
				{
					type: 'dropdown',
					id: 'mode',
					label: 'Action',
					default: 'press',
					choices: [
						{ id: 'press', label: 'Press' },
						{ id: 'release', label: 'Release' },
						{ id: 'tap', label: 'Press and release' },
					],
				},
			],
			callback: async (event) => {
				const { row, column, mode } = event.options
				switch (mode) {
					case 'press':
						self.pressTile(row, column, true)
						break
					case 'release':
						self.pressTile(row, column, false)
						break
					case 'tap':
						if (self.pressTile(row, column, true)) self.pressTile(row, column, false)
						break
				}
			},
		},
		reconnect: {
			name: 'Reconnect to Buttons',
			description: 'Restart the connection, including after it was stopped because another connection took over',
			options: [],
			callback: async () => {
				self.restartClient()
			},
		},
	})
}
