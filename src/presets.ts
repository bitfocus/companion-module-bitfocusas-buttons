import {
	ButtonGraphicsDecorationType,
	type CompanionPresetDefinitions,
	type CompanionPresetGroup,
	type CompanionPresetSection,
} from '@companion-module/base'
import type { ModuleSchema } from './main.js'
import type ModuleInstance from './main.js'

const TILE_PRESET_ID = 'tile'

/** Both coordinates come from local variables on the button, so a placed button can be repointed by editing them */
const ROW = { isExpression: true, value: '$(local:row)' } as const
const COLUMN = { isExpression: true, value: '$(local:column)' } as const

export function UpdatePresets(self: ModuleInstance): void {
	const { cols, rows } = self.presetGrid

	const presets: CompanionPresetDefinitions<ModuleSchema> = {
		[TILE_PRESET_ID]: {
			type: 'layered',
			name: 'Buttons surface button',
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
					variableType: 'simple',
					variableName: 'row',
					headline: 'Row on the Buttons surface (0 = top)',
					startupValue: 0,
				},
				{
					variableType: 'simple',
					variableName: 'column',
					headline: 'Column on the Buttons surface (0 = left)',
					startupValue: 0,
				},
				{
					variableType: 'feedback',
					variableName: 'tile',
					headline: 'Image rendered by Buttons',
					feedbackId: 'tile_image',
					options: { row: ROW, column: COLUMN },
				},
			],
			feedbacks: [],
			steps: [
				{
					down: [{ actionId: 'press', options: { row: ROW, column: COLUMN, mode: 'press' } }],
					up: [{ actionId: 'press', options: { row: ROW, column: COLUMN, mode: 'release' } }],
				},
			],
		},
	}

	const rowGroups: CompanionPresetGroup<ModuleSchema>[] = []
	for (let row = 0; row < rows; row++) {
		rowGroups.push({
			id: `row_${row}`,
			type: 'template',
			name: `Row ${row}`,
			presetId: TILE_PRESET_ID,
			templateVariableName: 'column',
			templateValues: Array.from({ length: cols }, (_, column) => ({
				name: `Row ${row}, column ${column}`,
				value: column,
			})),
			commonVariableValues: { row },
		})
	}

	const structure: CompanionPresetSection<ModuleSchema>[] = [
		{
			id: 'tiles',
			name: 'Surface buttons',
			description:
				'Buttons that show the image Buttons renders for a position and press it when pushed. ' +
				'The position comes from the row and column local variables, so a placed button can be moved by editing them.',
			definitions: rowGroups,
		},
	]

	self.setPresetDefinitions(structure, presets)
}
