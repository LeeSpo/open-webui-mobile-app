import { getAccessToken, setNativeSession } from '$lib/stores/session';
import { getServerBaseUrl } from './server-config';

// The WebView is cross-origin. Use the server's native client endpoints for
// credentials, and leave streaming responses on the normal fetch transport.
async function post(path: string, data: object, token = '') {
	const base = getServerBaseUrl();
	const { CapacitorHttp } = await import('@capacitor/core');
	if (!base) throw new Error('No server selected');
	const response = await CapacitorHttp.post({
		url: base + '/api/v1/auths/' + path,
		headers: {
			'Content-Type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {})
		},
		disableRedirects: true,
		data
	});
	if (base !== getServerBaseUrl()) throw new Error('Server changed');
	return response;
}

export async function nativeLogin(path: string, body: string) {
	const { status, data } = await post(path, JSON.parse(body));
	return new Response(JSON.stringify(data), { status });
}

const key = 'owui.mobileSession';
type Session = {
	base: string;
	access: string;
	expiresAt: number | null;
	refresh?: string;
	requestId?: string;
};
let session: Session | undefined;
let pending: Promise<boolean> | undefined;
let generation = 0;

async function storage() {
	return (await import('@aparajita/capacitor-secure-storage')).SecureStorage;
}

export async function forgetMobileSession() {
	generation++;
	session = undefined;
	pending = undefined;
	await (await storage()).removeItem(key);
}

async function remember(next: Session) {
	session = next;
	setNativeSession(next.access, next.expiresAt);
	const store = await storage();
	if (session === next) await store.setItem(key, JSON.stringify(next));
}

function renewed(
	base: string,
	data: { token: string; expires_at: number; refresh_token: string }
): Session {
	// Persist a request ID with each refresh token so retries after a lost
	// response or process death use the server's idempotent rotation protocol.
	return {
		base,
		access: data.token,
		expiresAt: data.expires_at,
		refresh: data.refresh_token,
		requestId: crypto.randomUUID()
	};
}

export async function signInMobile(token: string, expiresAt: number | null) {
	const base = getServerBaseUrl();
	const version = ++generation;
	session = undefined;
	pending = undefined;
	const response = await post('sessions', { name: 'Open WebUI Android' }, token).catch(() => null);
	if (version !== generation || base !== getServerBaseUrl()) return;
	const next =
		response?.status === 200 && response.data?.refresh_token && response.data.token
			? renewed(base, response.data)
			: { base, access: token, expiresAt };
	await remember(next);
}

export async function restoreMobileSession() {
	const base = getServerBaseUrl();
	const version = generation;
	if (!base) return false;
	const stored = await (await storage()).getItem(key);
	if (!stored || generation !== version || base !== getServerBaseUrl()) return false;
	const saved: Session = JSON.parse(stored);
	if (saved.base !== base || !saved.access) return false;
	session = saved;
	if (saved.expiresAt && saved.expiresAt <= Date.now() / 1000 + 60) {
		if (!saved.refresh) {
			await forgetMobileSession();
			return false;
		}
		return renewMobileSession(true);
	}
	setNativeSession(saved.access, saved.expiresAt);
	return true;
}

export function renewMobileSession(restoring = false): Promise<boolean> {
	const current = session;
	if (
		!current?.refresh ||
		(!restoring && current.access !== getAccessToken()) ||
		current.base !== getServerBaseUrl()
	)
		return Promise.resolve(false);
	if (pending) return pending;
	const request = post('sessions/refresh', {
		refresh_token: current.refresh,
		request_id: current.requestId
	})
		.then(async ({ status, data }) => {
			if (session !== current || (!restoring && current.access !== getAccessToken())) return false;
			if (status === 401 || status === 403) {
				await forgetMobileSession();
				return false;
			}
			if (status !== 200 || !data?.token || !data.refresh_token)
				throw new Error('Session service unavailable');
			await remember(renewed(current.base, data));
			return true;
		})
		.finally(() => {
			if (pending === request) pending = undefined;
		});
	pending = request;
	return request;
}
