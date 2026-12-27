import { afterEach, expect, it, vi } from 'vitest';
import { clearAccessToken, getAccessToken } from '$lib/stores/session';
import { nativeLogin, renewMobileSession, signInMobile } from './mobile-session';

const post = vi.hoisted(() => vi.fn());
vi.mock('@capacitor/core', () => ({ CapacitorHttp: { post } }));
vi.mock('./server-config', () => ({ getServerBaseUrl: () => 'https://chat.example.org' }));

afterEach(() => {
	clearAccessToken(false);
	post.mockReset();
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
