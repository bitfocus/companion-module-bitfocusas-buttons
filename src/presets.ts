import {
	ButtonGraphicsDecorationType,
	type CompanionPresetDefinitions,
	type CompanionPresetGroup,
	type CompanionPresetSection,
} from '@companion-module/base'
import type { ModuleSchema } from './main.js'
import type ModuleInstance from './main.js'

/** Companion struggles with very large preset lists, and nobody wants to drag thousands of buttons */
const MAX_TILE_PRESETS = 1024

export function UpdatePresets(self: ModuleInstance): void {
	const { cols, rows } = self.presetGrid

	const presets: CompanionPresetDefinitions<ModuleSchema> = {}
	const rowGroups: CompanionPresetGroup<ModuleSchema>[] = []

	let count = 0
	for (let row = 0; row < rows && count < MAX_TILE_PRESETS; row++) {
		const ids: string[] = []
		for (let column = 0; column < cols && count < MAX_TILE_PRESETS; column++, count++) {
			const id = `tile_${row}_${column}`
			ids.push(id)
			presets[id] = {
				type: 'layered',
				name: `Row ${row}, column ${column}`,
				keywords: ['buttons', 'tile', 'surface'],
				canvas: {
					decoration: ButtonGraphicsDecorationType.None,
				},
				elements: [
					{
						type: 'image',
						id: 'tile',
						name: 'Buttons image',
						x: 0,
						y: 0,
						width: 100,
						height: 100,
						fillMode: 'fit',
						base64Image: { isExpression: true, value: '$(local:tile)' },
					},
				],
				localVariables: [
					{
						variableType: 'feedback',
						variableName: 'tile',
						headline: 'Image rendered by Buttons',
						feedbackId: 'tile_image',
						options: { row, column },
					},
				],
				feedbacks: [],
				steps: [
					{
						down: [{ actionId: 'press', options: { row, column, mode: 'press' } }],
						up: [{ actionId: 'press', options: { row, column, mode: 'release' } }],
					},
				],
			}
		}
		rowGroups.push({
			id: `row_${row}`,
			type: 'simple',
			name: `Row ${row}`,
			presets: ids,
		})
	}

	const structure: CompanionPresetSection<ModuleSchema>[] = [
		{
			id: 'tiles',
			name: 'Surface buttons',
			description: 'Buttons that show the image Buttons renders for each position, and press it when pushed',
			definitions: rowGroups,
		},
	]

	self.setPresetDefinitions(structure, presets)
}
