import { getAccessToken, setNativeSession } from '$lib/stores/session';
import { getServerBaseUrl } from './server-config';

// The WebView is cross-origin. Use the server's native client endpoints for
// credentials, and leave streaming responses on the normal fetch transport.
async function post(path: string, data: object, token = '') {
	const { CapacitorHttp } = await import('@capacitor/core');
	const base = getServerBaseUrl();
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

let session: { base: string; access: string; refresh: string } | undefined;
let pending: Promise<boolean> | undefined;

export async function signInMobile(token: string, expiresAt: number | null) {
	session = undefined;
	setNativeSession(token, expiresAt);
	const base = getServerBaseUrl();
	// Some servers only issue a short-lived access token.
	const response = await post('sessions', { name: 'Open WebUI Android' }, token).catch(() => null);
	if (token !== getAccessToken() || base !== getServerBaseUrl()) return;
	if (response?.status === 200 && response.data?.refresh_token && response.data.token) {
		const data = response.data;
		session = { base, access: data.token, refresh: data.refresh_token };
		setNativeSession(data.token, data.expires_at);
	}
}

export function renewMobileSession(): Promise<boolean> {
	const current = session;
	if (!current || current.access !== getAccessToken() || current.base !== getServerBaseUrl())
		return Promise.resolve(false);
	if (pending) return pending;
	pending = post('sessions/refresh', {
		refresh_token: current.refresh,
		request_id: crypto.randomUUID()
	})
		.then(({ status, data }) => {
			if (session !== current || current.access !== getAccessToken()) return false;
			if (status >= 500 || status === 429) throw new Error('Session service unavailable');
			if (status !== 200 || !data?.token || !data.refresh_token) return false;
			session = { base: current.base, access: data.token, refresh: data.refresh_token };
			setNativeSession(data.token, data.expires_at);
			return true;
		})
		.finally(() => {
			pending = undefined;
		});
	return pending;
}
