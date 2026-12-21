import type ModuleInstance from './main.js'
import { TILE_OPTIONS } from './actions.js'

export type SurfaceState = 'ready' | 'unadopted' | 'broken' | 'disconnected'

export type FeedbacksSchema = {
	tile_image: {
		type: 'value'
		options: {
			row: number
			column: number
		}
	}
	tile_png64: {
		type: 'advanced'
		options: {
			row: number
			column: number
		}
	}
	surface_state: {
		type: 'boolean'
		options: {
			state: SurfaceState
		}
	}
}

export function UpdateFeedbacks(self: ModuleInstance): void {
	self.setFeedbackDefinitions({
		tile_image: {
			type: 'value',
			name: 'Buttons surface image',
			description:
				'The image Buttons renders for this button, as a data URL. Use it as a local variable driving an image element.',
			options: [...TILE_OPTIONS],
			callback: (feedback) => {
				const jpeg = self.getTileImage(feedback.id, feedback.options.row, feedback.options.column)
				return jpeg ? `data:image/jpeg;base64,${jpeg}` : ''
			},
			unsubscribe: (feedback) => {
				self.forgetTileFeedback(feedback.id)
			},
		},
		tile_png64: {
			type: 'advanced',
			name: 'Buttons surface image (legacy buttons)',
			description: 'Draws the image Buttons renders for this button as the button image',
			options: [...TILE_OPTIONS],
			affectedProperties: ['png64'],
			callback: (feedback) => {
				const jpeg = self.getTileImage(feedback.id, feedback.options.row, feedback.options.column)
				return jpeg ? { png64: jpeg, pngalignment: 'center:center' } : {}
			},
			unsubscribe: (feedback) => {
				self.forgetTileFeedback(feedback.id)
			},
		},
		surface_state: {
			type: 'boolean',
			name: 'Buttons surface state',
			description: 'Whether the connection to Buttons is in the chosen state',
			defaultStyle: {
				bgcolor: 0xcc0000,
				color: 0xffffff,
			},
			options: [
				{
					type: 'dropdown',
					id: 'state',
					label: 'State',
					default: 'disconnected',
					choices: [
						{ id: 'ready', label: 'Ready (adopted and rendering)' },
						{ id: 'unadopted', label: 'Waiting to be adopted' },
						{ id: 'broken', label: 'Buttons renderer unavailable' },
						{ id: 'disconnected', label: 'Disconnected' },
					],
				},
			],
			callback: (feedback) => self.surfaceState === feedback.options.state,
		},
	})
}
