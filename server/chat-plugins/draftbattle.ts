/**
 * Draft Battle hand-off (randomizer.vizerver.com).
 *
 * The draft app owns lobbies, teams and results; this plugin only turns a signed
 * "ticket" into a logged-in player and starts the battle once both players of a
 * match are here:
 *
 *  1. The app gives each player a ticket: base64url(JSON {v, match, side, name, exp})
 *     + "." + base64url(HMAC-SHA256(secret, payload)).
 *  2. Our client sends `/draftlogin <ticket>` as soon as it connects. We verify it
 *     and log the user in under that name (no login server, no password).
 *  3. When both sides of a match are connected, we fetch the teams from the app
 *     (signed server-to-server GET), validate them for the format and create the
 *     battle room.
 *  4. When the battle ends we tell the app the winner (signed POST). Events are retried
 *     with backoff until the app answers (it may be restarting); until the result is
 *     delivered the finished room stays this match's room, so a reload rejoins it
 *     instead of starting the game again.
 *
 * Config (config/config.js): exports.draftbattle = { secret, appUrl }.
 */
import * as crypto from 'crypto';
import { Teams } from '../../sim/teams';

interface Ticket { v: 1, match: string, side: 'p1' | 'p2', name: string, exp: number }
interface MatchInfo { format: string, p1: { name: string, team: string }, p2: { name: string, team: string } }
interface PendingMatch { users: Partial<Record<'p1' | 'p2', ID>>, starting?: boolean, roomid?: RoomID, ended?: boolean }

/** Seconds between attempts to deliver an event: about an hour and a half in all. */
const RETRY_DELAYS = [2, 5, 15, 30, 60, 120, 300, 600, 900, 1800, 1800];

class AppError extends Error {
	constructor(message: string, readonly status: number) { super(message); }
}

const pending = new Map<string, PendingMatch>();
const roomToMatch = new Map<RoomID, string>();

function settings(): { secret: string, appUrl: string } {
	const cfg = (Config as any).draftbattle;
	if (!cfg?.secret || !cfg?.appUrl) throw new Error('Config.draftbattle.secret/appUrl are not set');
	return cfg;
}

function hmac(data: string): string {
	return crypto.createHmac('sha256', settings().secret).update(data).digest('base64url');
}

function verifyTicket(raw: string): Ticket | null {
	const [payload, sig] = raw.trim().split('.');
	if (!payload || !sig) return null;
	const expected = Buffer.from(hmac(payload));
	const given = Buffer.from(sig);
	if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
	try {
		const t = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Ticket;
		if (t.v !== 1 || (t.side !== 'p1' && t.side !== 'p2') || typeof t.name !== 'string' || !t.match) return null;
		if (typeof t.exp !== 'number' || t.exp < Date.now()) return null;
		return t;
	} catch {
		return null;
	}
}

/** Signed request to the draft app: headers carry a timestamp and HMAC over method, path, time and body. */
async function appRequest<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
	const ts = String(Date.now());
	const payload = body ? JSON.stringify(body) : '';
	const res = await fetch(settings().appUrl + path, {
		method,
		headers: {
			'content-type': 'application/json',
			'x-draft-ts': ts,
			'x-draft-sig': hmac(`${method}\n${path}\n${ts}\n${payload}`),
		},
		body: body ? payload : undefined,
	});
	if (!res.ok) throw new AppError(`Draft app ${method} ${path} failed: ${res.status} ${await res.text()}`, res.status);
	return (method === 'GET' ? res.json() : Promise.resolve(null)) as Promise<T>;
}

/**
 * Sends an event to the app, retrying while it is unreachable or failing (5xx, 429).
 * Resolves true once the app took it, false when it refused it (4xx) or we gave up.
 */
async function notify(event: { type: string, match: string, [key: string]: unknown }): Promise<boolean> {
	for (let attempt = 0; ; attempt++) {
		try {
			await appRequest('POST', '/api/showdown/events', event);
			return true;
		} catch (e: any) {
			const final = e instanceof AppError && e.status < 500 && e.status !== 429;
			if (final || attempt >= RETRY_DELAYS.length) {
				Monitor.warn(`[draftbattle] ${event.type} for ${event.match} not delivered${final ? '' : ' (gave up)'}: ${e.message}`);
				return false;
			}
			if (attempt === 0) Monitor.warn(`[draftbattle] ${event.type} for ${event.match}: ${e.message}; retrying`);
			await new Promise(resolve => { setTimeout(resolve, RETRY_DELAYS[attempt] * 1000).unref?.(); });
		}
	}
}

async function tryStart(matchId: string) {
	const entry = pending.get(matchId);
	if (!entry || entry.starting || entry.roomid) return;
	const u1 = entry.users.p1 ? Users.get(entry.users.p1) : null;
	const u2 = entry.users.p2 ? Users.get(entry.users.p2) : null;
	if (!u1?.connected || !u2?.connected) return;
	entry.starting = true;
	try {
		const info = await appRequest<MatchInfo>('GET', `/api/showdown/matches/${encodeURIComponent(matchId)}`);
		// Same validation a ladder or challenge team goes through.
		const teams: string[] = [];
		for (const side of ['p1', 'p2'] as const) {
			const result = await TeamValidatorAsync.get(info.format).validateTeam(info[side].team);
			if (result.charAt(0) !== '1') {
				throw new Error(`${info[side].name}'s team was rejected: ${result.slice(1).replace(/\n/g, ' ')}`);
			}
			// The validator returns a packed team, which drops each Pokémon's draft changes
			// and resets levels to 50. Put both back from the app's JSON team (same order).
			const original = Teams.unpack(info[side].team) || [];
			const validated = Teams.unpack(result.slice(1)) || [];
			validated.forEach((set, i) => {
				const mods = (original[i] as any)?.draftMods;
				if (!mods) return;
				(set as any).draftMods = mods;
				if (mods.level) set.level = mods.level;
			});
			teams.push(JSON.stringify(validated));
		}
		const room = Rooms.createBattle({
			format: info.format,
			players: [{ user: u1, team: teams[0] }, { user: u2, team: teams[1] }],
			rated: false,
			challengeType: 'challenge',
		});
		if (!room) throw new Error('Showdown refused to start the battle.');
		entry.roomid = room.roomid;
		roomToMatch.set(room.roomid, matchId);
		void notify({ type: 'started', match: matchId, roomid: room.roomid });
	} catch (e: any) {
		for (const u of [u1, u2]) u.popup(`The battle could not start: ${e.message}`);
		void notify({ type: 'error', match: matchId, message: String(e.message) });
		Monitor.warn(`[draftbattle] start failed for ${matchId}: ${e.message}`);
	} finally {
		entry.starting = false;
	}
}

export const commands: Chat.ChatCommands = {
	draftlogin(target, room, user, connection) {
		const ticket = verifyTicket(target);
		if (!ticket) return this.errorReply('Your battle link has expired. Reload the draft page to get a new one.');
		// Renaming can merge this user into an existing one and destroy it. Doing that while
		// Showdown is still working through this user's chat queue crashes processChatQueue
		// (users.ts reads this.chatQueue after Chat.parse), so finish the login afterwards.
		setImmediate(() => completeLogin(ticket, connection));
	},
};

function completeLogin(ticket: Ticket, connection: Connection) {
	const user = connection.user;
	if (!user) return; // disconnected meanwhile
	const userid = toID(ticket.name);
	if (user.id !== userid) {
		// Treat app-vouched players as registered so a refresh merges back into the
		// same user (and their battle slot) instead of being "name taken".
		const ok = user.handleRename(ticket.name, userid, false, '2');
		if (!ok) return connection.popup(`Could not sign you in as ${ticket.name}.`);
	}
	const entry = pending.get(ticket.match) ?? { users: {} };
	entry.users[ticket.side] = userid;
	pending.set(ticket.match, entry);
	if (entry.roomid) {
		// After a merge the original `user` object is destroyed; look the player up again.
		const battleRoom = Rooms.get(entry.roomid);
		if (battleRoom) return Users.get(userid)?.joinRoom(battleRoom.roomid, connection);
		if (entry.ended) return connection.popup('This game is over. The draft page updates as soon as the result is recorded.');
		// The room vanished before the game ended: start it again.
		roomToMatch.delete(entry.roomid);
		delete entry.roomid;
	}
	void tryStart(ticket.match);
}

export const handlers: Chat.Handlers = {
	onBattleEnd(battle, winner) {
		const matchId = roomToMatch.get(battle.roomid);
		if (!matchId) return;
		const side = battle.p1?.id === winner ? 'p1' : battle.p2?.id === winner ? 'p2' : null;
		// The full log (exact HP for both sides) lets the app work out KOs, damage and the like.
		let log: string | undefined;
		try { log = battle.room.getLog(-1); } catch {}
		roomToMatch.delete(battle.roomid);
		const entry = pending.get(matchId);
		if (entry) entry.ended = true;
		// Keep the entry (with this room) until the app has the result: a player who reloads
		// meanwhile rejoins the finished room instead of starting the game over.
		void notify({ type: 'ended', match: matchId, roomid: battle.roomid, winner: side, log }).then(() => {
			if (pending.get(matchId) === entry) pending.delete(matchId);
		});
	},
};
