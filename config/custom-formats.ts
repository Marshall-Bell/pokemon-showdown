// Draft Battle formats for randomizer.vizerver.com.
// Merged into the format list by sim/dex-formats.ts (mergeFormatLists).
// See the repo root CLAUDE.md for the overall design.
import type { FormatData, FormatList } from '../sim/dex-formats';

/**
 * Per-Pokémon changes from the draft (challenges like Gambling or Fusion), attached to a
 * set as `draftMods` by the draft app and carried through Teams.unpack (sim/teams.ts patch).
 * Levels are applied by the hand-off plugin after validation (the validator resets them).
 */
interface DraftMods {
	/** The species these stats/types belong to; they don't apply to other formes (e.g. after Mega Evolution). */
	species?: string;
	/** Final base stats (absolute values). */
	baseStats?: { hp: number, atk: number, def: number, spa: number, spd: number, spe: number };
	types?: string[];
	level?: number;
	/** Move ids allowed outside the learnset. */
	extraMoves?: string[];
	/** Move types this Pokémon may not use. */
	bannedMoveTypes?: string[];
	/** Only these moves (plus extraMoves), e.g. level-up moves only. */
	moveAllowList?: string[];
	/** Moves with listed base power at or above this are banned. */
	banBasePowerFrom?: number;
	maxMoves?: number;
	noItem?: boolean;
	/** Must hold exactly this item (id). */
	forcedItem?: string;
	/** Must use exactly this nature (id). */
	forcedNature?: string;
	/** Can't switch out by choice. */
	trapped?: boolean;
	/** Stat stages on its first switch-in each battle. */
	boosts?: Partial<Record<'atk' | 'def' | 'spa' | 'spd', number>>;
	/** Fusion lobbies: what the fusion is made of and its possible abilities (absent when the host hides fusions). */
	fusion?: { parents: [string, string], abilities?: string[] };
}

const draftMods = (set: any): DraftMods | undefined => set?.draftMods;

const draftBattle = {
	name: "[Gen 9] Draft Battle",
	desc: `Drafted Pok&eacute;mon (National Dex) with drafted abilities. Level 50, no EVs, all IVs 31.`,
	mod: 'gen9',
	// Battles are created by the draft app through the hand-off plugin, not from the ladder.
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
	// Host-managed ability bans are enforced by the draft app. Keep this list empty by design.
	banlist: [],
	// Every historical item. NatDex Mod only allows items that were legal in Gen 7, which leaves
	// out the type Gems (all but Normal Gem) and the Gen 2-3 items. They all still work in battle.
	unbanlist: [
		'Bug Gem', 'Dark Gem', 'Dragon Gem', 'Electric Gem', 'Fairy Gem', 'Fighting Gem', 'Fire Gem',
		'Flying Gem', 'Ghost Gem', 'Grass Gem', 'Ground Gem', 'Ice Gem', 'Poison Gem', 'Psychic Gem',
		'Rock Gem', 'Steel Gem', 'Water Gem',
		'Berry', 'Berserk Gene', 'Bitter Berry', 'Burnt Berry', 'Gold Berry', 'Ice Berry', 'Mint Berry',
		'Miracle Berry', 'Mystery Berry', 'Pink Bow', 'Polkadot Bow', 'PRZ Cure Berry', 'PSN Cure Berry',
		'Belue Berry', 'Cornn Berry', 'Durin Berry', 'Magost Berry', 'Nanab Berry', 'Nomel Berry',
		'Pamtre Berry', 'Rabuta Berry', 'Razz Berry', 'Spelon Berry', 'Watmel Berry', 'Wepear Berry',
		'Mail', 'Old Amber',
		// Legends Z-A Mega abilities: Showdown marks them Future but implements them fully. Mega Draft
		// offers them with their Mega's stats, and they join every lobby's ability pool.
		'Aura Guard', 'Dragonize', 'Eelevate', 'Fire Mane', 'Mega Sol', 'Piercing Drill', 'Special Order', 'Spicy Spray',
	],

	// ---- draft changes: validation
	checkCanLearn(move, species, lsetData, set) {
		// Moves granted by the draft (e.g. an illegal-move roll) skip the learnset check.
		if (draftMods(set)?.extraMoves?.includes(move.id)) return null;
		return this.checkCanLearn(move, species, lsetData, set);
	},
	onValidateSet(set) {
		const mods = draftMods(set);
		if (!mods) return;
		const problems: string[] = [];
		const name = set.species;
		const allow = mods.moveAllowList ? new Set(mods.moveAllowList) : null;
		for (const id of set.moves) {
			const move = this.dex.moves.get(id);
			// Granted moves (illegal moves) ignore every move restriction below.
			if (mods.extraMoves?.includes(move.id)) continue;
			if (mods.bannedMoveTypes?.includes(move.type)) {
				problems.push(`${name} can't use ${move.type}-type moves like ${move.name} (draft effect).`);
			}
			if (allow && !allow.has(move.id)) problems.push(`${name} can only use level-up moves; ${move.name} isn't one (draft effect).`);
			if (mods.banBasePowerFrom && move.basePower >= mods.banBasePowerFrom) {
				problems.push(`${name} can't use moves with ${mods.banBasePowerFrom}+ base power like ${move.name} (draft effect).`);
			}
		}
		if (mods.maxMoves && set.moves.length > mods.maxMoves) problems.push(`${name} can only have ${mods.maxMoves} moves (draft effect).`);
		if (mods.noItem && set.item) problems.push(`${name} can't hold an item (draft effect).`);
		if (mods.forcedNature && this.toID(set.nature) !== mods.forcedNature) {
			problems.push(`${name} must use a ${this.dex.natures.get(mods.forcedNature).name} nature (draft effect).`);
		}
		if (mods.forcedItem && this.toID(set.item) !== mods.forcedItem) {
			problems.push(`${name} must hold ${this.dex.items.get(mods.forcedItem).name} (draft effect).`);
		}
		return problems;
	},

	// ---- draft changes: battle
	onModifySpecies(species, target, source, effect) {
		const mods = draftMods(target?.set);
		if (!mods || (!mods.baseStats && !mods.types?.length)) return;
		if (effect && ['imposter', 'transform'].includes(effect.id)) return;
		if (mods.species && species.name !== mods.species) return;
		const changed = this.dex.deepClone(species);
		if (mods.baseStats) {
			changed.baseStats = { ...changed.baseStats, ...mods.baseStats };
			changed.bst = Object.values(changed.baseStats as Record<string, number>).reduce((a, b) => a + b, 0);
		}
		if (mods.types?.length) changed.types = [...mods.types];
		return changed;
	},
	// Runs after everything else (Shed Shell frees at -10), so nothing can undo it.
	onTrapPokemonPriority: -100,
	onTrapPokemon(pokemon) {
		// "Can't switch out": absolute (no Ghost-type or Shed Shell escape). Pivot moves still work.
		if (draftMods(pokemon.set)?.trapped) pokemon.trapped = true;
	},
	onSwitchIn(pokemon) {
		const mods = draftMods(pokemon.set);
		if (!mods) return;
		// Tell clients about the changes: types through the standard typechange message
		// (shown by every client), base stats through our client's -draftstats message.
		if (mods.types?.length && pokemon.species.name === (mods.species ?? pokemon.species.name)) {
			this.add('-start', pokemon, 'typechange', pokemon.getTypes(true).join('/'), '[silent]');
		}
		if (mods.baseStats && pokemon.species.name === (mods.species ?? pokemon.species.name)) {
			const s = pokemon.species.baseStats;
			this.add('-draftstats', pokemon, `${s.hp}/${s.atk}/${s.def}/${s.spa}/${s.spd}/${s.spe}`);
		}
		// Wheel stat stages: once per battle, on the first switch-in.
		if (mods.boosts && !pokemon.m.draftBoosted) {
			pokemon.m.draftBoosted = true;
			this.boost(mods.boosts, pokemon, pokemon);
		}
		// Our client logs "X is a fusion of A + B" the first time and shows it in tooltips.
		if (mods.fusion) {
			this.add('-draftfusion', pokemon, mods.fusion.parents[0], mods.fusion.parents[1], (mods.fusion.abilities ?? []).join(', '));
		}
	},
} satisfies FormatData;

/**
 * Draft League formats (League Plan.md): competitive rules (normal abilities, EVs or Champions
 * Stat Points), built on upstream's Draft League formats. The league's pool decides which
 * species exist, so upstream's +CAP / +Unreleased never matter in practice.
 *
 * Tera captains: when a league uses them, the app sends every set with
 * `draftMods.teraCaptain` true or false, and only captains may Terastallize. A league without
 * Tera appends `@@@Terastal Clause`. Champions has no Tera at all.
 */
const draftLeague = (name: string, mod: string, ruleset: string[], gameType?: 'doubles') => ({
	name,
	mod,
	...(gameType ? { gameType } : {}),
	searchShow: false,
	challengeShow: false,
	ruleset,
	onBegin() {
		for (const pokemon of this.getAllPokemon()) {
			if ((pokemon.set as any).draftMods?.teraCaptain === false) pokemon.canTerastallize = null;
		}
	},
} satisfies FormatData);

export const Formats: FormatList = [
	{ section: 'Draft Battle', column: 1 },
	draftBattle,
	{
		...draftBattle,
		name: '[Gen 9] Draft Battle Doubles',
		gameType: 'doubles',
		// The app selects the four battlers. Team Preview only needs to choose leads.
		ruleset: [...draftBattle.ruleset, 'Min Team Size = 4', 'Max Team Size = 4'],
	},
	{ section: 'Draft League', column: 1 },
	// Scarlet/Violet: EVs, level 100 (4v4 doubles: level 50, bring 6 pick 4).
	draftLeague('[Gen 9] Draft League', 'gen9', ['[Gen 9] Draft']),
	draftLeague('[Gen 9] Draft League Doubles', 'gen9', ['[Gen 9] 6v6 Doubles Draft'], 'doubles'),
	draftLeague('[Gen 9] Draft League 4v4 Doubles', 'gen9', ['[Gen 9] 4v4 Doubles Draft'], 'doubles'),
	// National Dex: every Pokémon, past moves and items, Mega Stones.
	draftLeague('[Gen 9] Draft League NatDex', 'gen9', ['[Gen 9] NatDex Draft']),
	draftLeague('[Gen 9] Draft League NatDex Doubles', 'gen9', ['[Gen 9] NatDex 6v6 Doubles Draft'], 'doubles'),
	draftLeague('[Gen 9] Draft League NatDex 4v4 Doubles', 'gen9', ['[Gen 9] 4v4 Doubles Draft', '+Unobtainable', '+Past', '!! Min Source Gen = 3'], 'doubles'),
	// Pokémon Champions: Stat Points (66 total, 32 per stat), IVs 31, level 50, Megas, no Tera.
	draftLeague('[Gen 9 Champions] Draft League', 'champions', ['[Gen 9 Champions] Draft']),
	draftLeague('[Gen 9 Champions] Draft League Doubles', 'champions', ['Standard Draft', '!Sleep Clause Mod', '!Evasion Clause'], 'doubles'),
	draftLeague('[Gen 9 Champions] Draft League 4v4 Doubles', 'champions', ['[Gen 9 Champions] 4v4 Doubles Draft'], 'doubles'),
];
