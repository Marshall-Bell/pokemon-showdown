// Draft Battle formats for randomizer.vizerver.com.
// Merged into the format list by sim/dex-formats.ts (mergeFormatLists).
// See ../../docs or the repo root CLAUDE.md for the overall design.

export const Formats: import('../sim/dex-formats').FormatList = [
	{
		section: "Draft Battle",
		column: 1,
	},
	{
		name: "[Gen 9] Draft Battle",
		desc: `Drafted Pok&eacute;mon (National Dex) with drafted abilities. Level 50, no EVs, all IVs 31.`,
		mod: 'gen9',
		// Challenge-only for now: our app will create rooms directly in Phase 2.
		searchShow: false,
		ruleset: [
			// NatDex Mod: every Pokémon (all 1025, not just those in Scarlet/Violet), plus past moves/items.
			'Obtainable', 'NatDex Mod', '!Obtainable Abilities', 'Team Preview', 'Species Clause',
			'!! EV Limit = 0', 'HP Percentage Mod', 'Cancel Mod', 'Endless Battle Clause',
			// One of each item per team (enforced in the builder too).
			'Item Clause = 1',
			// Teams are validated as level 100 and battle at 50 (as in VGC). Many legendaries and
			// Paradox Pokémon only exist from events at level 52-100, so a hard Max Level 50 would
			// make them illegal.
			'Adjust Level = 50',
		],
		// Host-managed ability bans are enforced by the draft app (and, from Phase 2,
		// re-checked against the draft record). Keep this list empty by design.
		banlist: [],
	},
];
