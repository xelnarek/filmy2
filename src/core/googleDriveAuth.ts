import firebaseConfig from '../../firebase-applet-config.json';

const GOOGLE_IDENTITY_URL = 'https://accounts.google.com/gsi/client';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const SCOPES = ['openid', 'email', 'profile', DRIVE_SCOPE] as const;

// A public Google OAuth Web Client ID is injected at build time or taken from the project config.
export const GOOGLE_OAUTH_CLIENT_ID =
  import.meta.env?.VITE_GOOGLE_CLIENT_ID?.trim() ||
  firebaseConfig.oAuthClientId ||
  '';

export interface GoogleDriveUser {
  uid: string;
  email?: string;
  displayName?: string;
  photoURL?: string;
}

export interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

export interface GoogleIdentity {
  sub?: string;
  email?: string;
  name?: string;
  picture?: string;
}

interface GoogleTokenClient {
  requestAccessToken(options?: { prompt?: string; hint?: string }): void;
}

interface GoogleIdentityLibrary {
  accounts: {
    oauth2: {
      initTokenClient(config: {
        client_id: string;
        scope: string;
        include_granted_scopes?: boolean;
        callback: (response: GoogleTokenResponse) => void;
        error_callback?: (error: { type?: string; message?: string }) => void;
      }): GoogleTokenClient;
      revoke?(token: string, callback: () => void): void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleIdentityLibrary;
  }
}

type AuthObserver = {
  onAuthSuccess?: (user: GoogleDriveUser, token: string) => void;
  onAuthFailure?: () => void;
};

const authObservers = new Set<AuthObserver>();
let currentUser: GoogleDriveUser | null = null;
let cachedAccessToken: string | null = null;
let accessTokenExpiresAt = 0;
let isSigningIn = false;
let googleScriptPromise: Promise<void> | null = null;

export function isGoogleDriveConfigured(): boolean {
  return Boolean(GOOGLE_OAUTH_CLIENT_ID);
}

export function hasGoogleDriveScope(scope?: string): boolean {
  return Boolean(scope?.split(/\s+/).includes(DRIVE_SCOPE));
}

function notifyObserver(observer: AuthObserver): void {
  if (isSigningIn) return;

  if (currentUser && cachedAccessToken && Date.now() < accessTokenExpiresAt) {
    observer.onAuthSuccess?.(currentUser, cachedAccessToken);
  } else {
    observer.onAuthFailure?.();
  }
}

function notifyAuthObservers(): void {
  for (const observer of authObservers) notifyObserver(observer);
}

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Logowanie Google jest dostępne tylko w przeglądarce.'));
  }
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (googleScriptPromise) return googleScriptPromise;

  googleScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[data-kapi-google-identity="true"]'
    );
    const script = existing || document.createElement('script');

    const cleanup = () => {
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
    };
    const onLoad = () => {
      cleanup();
      if (window.google?.accounts?.oauth2) {
        resolve();
      } else {
        googleScriptPromise = null;
        reject(new Error('Google nie udostępniło biblioteki logowania. Sprawdź blokowanie skryptów i połączenie z internetem.'));
      }
    };
    const onError = () => {
      cleanup();
      if (!existing) script.remove();
      googleScriptPromise = null;
      reject(new Error('Nie udało się załadować logowania Google. Sprawdź połączenie z internetem lub blokadę skryptów.'));
    };

    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });

    if (!existing) {
      script.src = GOOGLE_IDENTITY_URL;
      script.async = true;
      script.defer = true;
      script.dataset.kapiGoogleIdentity = 'true';
      document.head.appendChild(script);
    }
  }).catch((error) => {
    googleScriptPromise = null;
    throw error;
  });

  return googleScriptPromise;
}

function requestGoogleDriveAccessToken(): Promise<{
  accessToken: string;
  expiresAt: number;
}> {
  return new Promise((resolve, reject) => {
    const oauth = window.google?.accounts?.oauth2;
    if (!oauth) {
      // The script is preloaded when the Drive UI mounts. Do not await it here:
      // the token popup must open synchronously inside the user's click gesture.
      void loadGoogleIdentityScript().catch(() => undefined);
      reject(new Error('Logowanie Google jeszcze się uruchamia. Kliknij ponownie za chwilę.'));
      return;
    }

    if (!GOOGLE_OAUTH_CLIENT_ID) {
      reject(new Error('Brakuje identyfikatora OAuth Google. Ustaw zmienną VITE_GOOGLE_CLIENT_ID w konfiguracji wdrożenia.'));
      return;
    }

    try {
      const client = oauth.initTokenClient({
        client_id: GOOGLE_OAUTH_CLIENT_ID,
        scope: SCOPES.join(' '),
        include_granted_scopes: true,
        callback: (response) => {
          if (response.error || !response.access_token) {
            const detail = response.error_description || response.error || '';
            if (/origin_mismatch|unauthorized_client/i.test(detail)) {
              reject(new Error(
                `Google odrzuciło domenę aplikacji (${window.location.origin}). Dodaj ten adres jako Authorized JavaScript origin w Google Cloud → APIs & Services → Credentials → OAuth 2.0 Client ID.`
              ));
              return;
            }
            if (/access_denied/i.test(detail)) {
              reject(new Error('Nie przyznano dostępu do Dysku Google. Zaakceptuj wymagane uprawnienia i spróbuj ponownie.'));
              return;
            }
            reject(new Error(detail || 'Google nie przyznało dostępu do Dysku.'));
            return;
          }

          if (!hasGoogleDriveScope(response.scope)) {
            reject(new Error('Google nie przyznało wymaganego zakresu dostępu do Dysku. Odłącz aplikację na koncie Google i połącz ją ponownie.'));
            return;
          }

          const lifetime = Math.max(60, Number(response.expires_in) || 3600);
          resolve({
            accessToken: response.access_token,
            expiresAt: Date.now() + lifetime * 1000 - 60_000
          });
        },
        error_callback: (error) => {
          if (error.type === 'popup_failed_to_open') {
            reject(new Error('Przeglądarka zablokowała okno logowania Google. Zezwól na wyskakujące okna dla tej strony i spróbuj ponownie.'));
          } else if (error.type === 'popup_closed') {
            reject(new Error('Okno logowania Google zostało zamknięte przed zakończeniem autoryzacji.'));
          } else {
            reject(new Error(error.message || 'Nie udało się uruchomić okna logowania Google.'));
          }
        }
      });

      // This call is intentionally synchronous to preserve mobile browser popup gestures.
      client.requestAccessToken({ prompt: 'select_account' });
    } catch (error) {
      reject(
        error instanceof Error
          ? error
          : new Error('Nie udało się uruchomić autoryzacji Google.')
      );
    }
  });
}

async function fetchGoogleIdentity(accessToken: string): Promise<GoogleDriveUser> {
  const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('Google odrzuciło token logowania. Połącz konto ponownie.');
    }
    throw new Error('Nie udało się pobrać informacji o zalogowanym koncie Google.');
  }

  const identity = (await response.json()) as GoogleIdentity;
  if (!identity.sub) {
    throw new Error('Google nie zwróciło identyfikatora konta. Spróbuj połączyć konto ponownie.');
  }

  return {
    uid: identity.sub,
    email: identity.email,
    displayName: identity.name,
    photoURL: identity.picture
  };
}

export const initAuth = (
  onAuthSuccess?: (user: GoogleDriveUser, token: string) => void,
  onAuthFailure?: () => void
) => {
  const observer: AuthObserver = { onAuthSuccess, onAuthFailure };
  authObservers.add(observer);
  notifyObserver(observer);

  // Preload before the user taps Connect. The popup itself is never opened
  // after an await, which is essential on mobile browsers.
  void loadGoogleIdentityScript().catch(() => undefined);

  return () => {
    authObservers.delete(observer);
  };
};

export function setDriveCachedSession(user: GoogleDriveUser, token: string, lifetimeSec = 3600): void {
  currentUser = user;
  cachedAccessToken = token;
  accessTokenExpiresAt = Date.now() + Math.max(60, lifetimeSec) * 1000 - 60_000;
  notifyAuthObservers();
}

export const googleSignIn = async (): Promise<{
  user: GoogleDriveUser;
  accessToken: string;
}> => {
  if (isSigningIn) {
    throw new Error('Logowanie Google jest już w toku.');
  }

  currentUser = null;
  cachedAccessToken = null;
  accessTokenExpiresAt = 0;
  notifyAuthObservers();
  isSigningIn = true;

  try {
    // 1. In real browser with Firebase Auth initialized, use Firebase GoogleAuthProvider with Drive scopes
    const isNodeTest = typeof process !== 'undefined' && Boolean(process.env?.NODE_TEST_CONTEXT || process.env?.TSX_TSCONFIG_PATH);
    if (typeof window !== 'undefined' && !isNodeTest) {
      try {
        const { auth, googleProvider } = await import('../lib/firebase');
        const { signInWithPopup, GoogleAuthProvider } = await import('firebase/auth');
        if (auth) {
          const result = await signInWithPopup(auth, googleProvider);
          const credential = GoogleAuthProvider.credentialFromResult(result);
          if (credential?.accessToken) {
            const driveUser: GoogleDriveUser = {
              uid: result.user.uid,
              email: result.user.email || undefined,
              displayName: result.user.displayName || undefined,
              photoURL: result.user.photoURL || undefined
            };
            currentUser = driveUser;
            cachedAccessToken = credential.accessToken;
            accessTokenExpiresAt = Date.now() + 3500 * 1000;
            return { user: driveUser, accessToken: credential.accessToken };
          }
        }
      } catch (fbErr: any) {
        if (fbErr?.code === 'auth/popup-closed-by-user') {
          throw new Error('Okno logowania Google zostało zamknięte przed zakończeniem autoryzacji.');
        }
        // If popup was blocked or domain mismatch, fall back to GIS
      }
    }

    // 2. Fallback to Google Identity Services (GIS) token client
    const token = await requestGoogleDriveAccessToken();
    const user = await fetchGoogleIdentity(token.accessToken);

    currentUser = user;
    cachedAccessToken = token.accessToken;
    accessTokenExpiresAt = token.expiresAt;
    return { user, accessToken: token.accessToken };
  } catch (error) {
    currentUser = null;
    cachedAccessToken = null;
    accessTokenExpiresAt = 0;
    throw error;
  } finally {
    isSigningIn = false;
    notifyAuthObservers();
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  if (!cachedAccessToken || Date.now() >= accessTokenExpiresAt) {
    invalidateAccessToken();
    return null;
  }
  return cachedAccessToken;
};

export const invalidateAccessToken = (): void => {
  currentUser = null;
  cachedAccessToken = null;
  accessTokenExpiresAt = 0;
  notifyAuthObservers();
};

export const revokeCachedDriveToken = (): void => {
  const token = cachedAccessToken;
  invalidateAccessToken();

  const oauth = typeof window !== 'undefined'
    ? window.google?.accounts?.oauth2
    : undefined;
  if (token && oauth?.revoke) {
    oauth.revoke(token, () => undefined);
  }
};

export const logout = async (): Promise<void> => {
  revokeCachedDriveToken();

  const isNodeTest = typeof process !== 'undefined' && Boolean(process.env?.NODE_TEST_CONTEXT || process.env?.TSX_TSCONFIG_PATH);
  if (typeof window !== 'undefined' && !isNodeTest) {
    try {
      const { auth } = await import('../lib/firebase');
      const { signOut } = await import('firebase/auth');
      if (auth?.currentUser) {
        await signOut(auth);
      }
    } catch {
      // Ignore if Firebase Auth is not active
    }
  }
};

// Warm the GIS library as soon as this browser module is imported.
if (typeof window !== 'undefined') {
  void loadGoogleIdentityScript().catch(() => undefined);
}
