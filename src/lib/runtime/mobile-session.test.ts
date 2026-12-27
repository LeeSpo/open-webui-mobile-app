import { afterEach, expect, it, vi } from 'vitest';
import { clearAccessToken, getAccessToken } from '$lib/stores/session';
import {
	nativeLogin,
	renewMobileSession,
	signInMobile,
	restoreMobileSession,
	forgetMobileSession
} from './mobile-session';

const post = vi.hoisted(() => vi.fn());
vi.mock('@capacitor/core', () => ({ CapacitorHttp: { post } }));
const base = vi.hoisted(() => vi.fn(() => 'https://chat.example.org'));
vi.mock('./server-config', () => ({ getServerBaseUrl: base }));
const vault = new Map<string, string>();
vi.mock('@aparajita/capacitor-secure-storage', () => ({
	SecureStorage: {
		getItem: async (key: string) => vault.get(key),
		setItem: async (key: string, value: string) => vault.set(key, value),
		removeItem: async (key: string) => vault.delete(key)
	}
}));

afterEach(() => {
	clearAccessToken(false);
	post.mockReset();
	vault.clear();
	base.mockReturnValue('https://chat.example.org');
});

it('uses native JSON sign-in without following redirects or sending browser headers', async () => {
	post.mockResolvedValue({ status: 401, data: { detail: 'Invalid credentials' } });
	const response = await nativeLogin('signin', JSON.stringify({ email: 'user@example.org' }));
	expect(response.status).toBe(401);
	expect(post).toHaveBeenCalledWith({
		url: 'https://chat.example.org/api/v1/auths/signin',
		headers: { 'Content-Type': 'application/json' },
		disableRedirects: true,
		data: { email: 'user@example.org' }
	});
});

it('rotates native credentials once for concurrent requests and stops after sign-out', async () => {
	post
		.mockResolvedValueOnce({ status: 200, data: { token: 'first', refresh_token: 'renew' } })
		.mockResolvedValueOnce({ status: 200, data: { token: 'second', refresh_token: 'next' } });
	await signInMobile('initial', null);
	expect(getAccessToken()).toBe('first');
	expect(await Promise.all([renewMobileSession(), renewMobileSession()])).toEqual([true, true]);
	expect(getAccessToken()).toBe('second');
	clearAccessToken(false);
	expect(await renewMobileSession()).toBe(false);
	expect(post).toHaveBeenCalledTimes(2);
});

it('restores the signed-in user on a cold start only for the original server', async () => {
	post.mockResolvedValueOnce({
		status: 200,
		data: { token: 'access', expires_at: Date.now() / 1000 + 900, refresh_token: 'refresh' }
	});
	await signInMobile('initial', null);
	clearAccessToken(false);
	base.mockReturnValue('https://other.example.org');
	expect(await restoreMobileSession()).toBe(false);
	expect(getAccessToken()).toBe('');
	base.mockReturnValue('https://chat.example.org');
	expect(await restoreMobileSession()).toBe(true);
	expect(getAccessToken()).toBe('access');
	await forgetMobileSession();
	clearAccessToken(false);
	expect(await restoreMobileSession()).toBe(false);
});

it('keeps credentials offline, retries the same rotation and drops a revoked session', async () => {
	post
		.mockResolvedValueOnce({
			status: 200,
			data: { token: 'expired', expires_at: 1, refresh_token: 'refresh' }
		})
		.mockRejectedValueOnce(new Error('offline'))
		.mockResolvedValueOnce({
			status: 200,
			data: { token: 'new', expires_at: 2, refresh_token: 'next' }
		})
		.mockResolvedValueOnce({ status: 401 });
	await signInMobile('initial', null);
	clearAccessToken(false);
	await expect(restoreMobileSession()).rejects.toThrow('offline');
	expect(await restoreMobileSession()).toBe(true);
	expect(post.mock.calls[1][0].data.request_id).toEqual(post.mock.calls[2][0].data.request_id);
	expect(getAccessToken()).toBe('new');
	clearAccessToken(false);
	expect(await restoreMobileSession()).toBe(false);
	expect(vault.size).toBe(0);
});
