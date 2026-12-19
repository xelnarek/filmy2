import test from 'node:test';
import assert from 'node:assert/strict';
import {
  googleSignIn,
  hasGoogleDriveScope,
  initAuth,
  invalidateAccessToken,
  isGoogleDriveConfigured,
  logout
} from './googleDriveAuth';

test('Google Drive uses the GIS token popup and shares its in-memory session', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const requestedScopes: string[] = [];
  const revokedTokens: string[] = [];
  const authSuccess: Array<{ email?: string; token: string }> = [];
  let authFailures = 0;
  let tokenPopupOpened = false;

  const fakeGoogle = {
    accounts: {
      oauth2: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (response: {
            access_token?: string;
            expires_in?: number;
            scope?: string;
            error?: string;
          }) => void;
          error_callback?: (error: { type?: string; message?: string }) => void;
        }) => {
          requestedScopes.push(config.scope);
          return {
            requestAccessToken: () => {
              tokenPopupOpened = true;
              config.callback({
                access_token: 'gis-test-access-token',
                expires_in: 3600,
                scope: config.scope
              });
            }
          };
        },
        revoke: (token: string, callback: () => void) => {
          revokedTokens.push(token);
          callback();
        }
      }
    }
  };

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { google: fakeGoogle, location: { origin: 'https://piotrgozdziecki.github.io' } }
  });

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(tokenPopupOpened, true, 'GIS popup must be requested before profile lookup');
    assert.equal(
      (init?.headers as Record<string, string>)?.Authorization,
      'Bearer gis-test-access-token'
    );

    return new Response(JSON.stringify({
      sub: 'google-user-123',
      email: 'operator@example.com',
      name: 'Kapi User',
      picture: 'https://example.com/avatar.jpg'
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }) as typeof fetch;

  try {
    invalidateAccessToken();
    assert.equal(isGoogleDriveConfigured(), true);
    assert.equal(
      hasGoogleDriveScope('openid email profile https://www.googleapis.com/auth/drive'),
      true
    );
    assert.equal(
      hasGoogleDriveScope('openid email profile https://www.googleapis.com/auth/drive.file'),
      false
    );

    const unsubscribe = initAuth(
      (user, token) => authSuccess.push({ email: user.email, token }),
      () => { authFailures += 1; }
    );

    const result = await googleSignIn();

    assert.equal(result.user.uid, 'google-user-123');
    assert.equal(result.user.email, 'operator@example.com');
    assert.equal(result.user.displayName, 'Kapi User');
    assert.equal(result.user.photoURL, 'https://example.com/avatar.jpg');
    assert.equal(result.accessToken, 'gis-test-access-token');
    assert.equal(requestedScopes.length, 1);
    assert.ok(requestedScopes[0].includes('https://www.googleapis.com/auth/drive'));
    assert.equal(authSuccess.at(-1)?.email, 'operator@example.com');
    assert.equal(authSuccess.at(-1)?.token, 'gis-test-access-token');

    await logout();
    assert.deepEqual(revokedTokens, ['gis-test-access-token']);
    assert.ok(authFailures >= 1);
    unsubscribe();
  } finally {
    invalidateAccessToken();
    globalThis.fetch = originalFetch;
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});
