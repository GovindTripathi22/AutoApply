import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type Auth,
  type User,
} from 'firebase/auth';
import { GOOGLE_WORKSPACE_SCOPES } from '@autoapply/shared';
import firebaseConfig from '../../firebase-applet-config.json';

const PLACEHOLDER_RE = /^(MY_|YOUR_|CHANGE|REPLACE|<|EXAMPLE_|PLACEHOLDER)/i;

function resolveClean(val: string | undefined): string {
  const trimmed = (val ?? '').trim();
  if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return '';
  return trimmed;
}

const resolvedConfig = {
  apiKey: resolveClean(import.meta.env.VITE_FIREBASE_API_KEY) || resolveClean(firebaseConfig.apiKey),
  authDomain:
    resolveClean(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) || resolveClean(firebaseConfig.authDomain),
  projectId:
    resolveClean(import.meta.env.VITE_FIREBASE_PROJECT_ID) || resolveClean(firebaseConfig.projectId),
  appId: resolveClean(import.meta.env.VITE_FIREBASE_APP_ID) || resolveClean(firebaseConfig.appId),
  // Never fall back to the original author's OAuth client ID; users must configure their own VITE_GOOGLE_CLIENT_ID.
  oAuthClientId: resolveClean(import.meta.env.VITE_GOOGLE_CLIENT_ID),
};

export function isGoogleWorkspaceConfigured(): boolean {
  return Boolean(
    resolvedConfig.oAuthClientId &&
      resolvedConfig.apiKey &&
      resolvedConfig.authDomain &&
      resolvedConfig.projectId
  );
}

let cachedAuth: Auth | null = null;
function getWorkspaceAuth(): Auth | null {
  if (!isGoogleWorkspaceConfigured()) return null;
  if (cachedAuth) return cachedAuth;
  try {
    const app: FirebaseApp = getApps().length > 0 ? getApp() : initializeApp(resolvedConfig);
    cachedAuth = getAuth(app);
    return cachedAuth;
  } catch (err) {
    console.warn('Google Workspace Firebase auth could not be initialized:', err);
    return null;
  }
}

const provider = new GoogleAuthProvider();
for (const scope of GOOGLE_WORKSPACE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({
  prompt: 'consent',
  access_type: 'online',
});

// Strict security requirement: store OAuth access token in memory ONLY (never localStorage/sessionStorage).
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export function initWorkspaceAuth(
  onAuthSuccess?: (user: User, accessToken: string) => void,
  onAuthSignedOut?: () => void
): () => void {
  const auth = getWorkspaceAuth();
  if (!auth) {
    onAuthSignedOut?.();
    return () => {};
  }
  return onAuthStateChanged(auth, (user) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthSignedOut?.();
      }
    } else {
      cachedAccessToken = null;
      onAuthSignedOut?.();
    }
  });
}

export async function signInWithGoogleWorkspace(): Promise<{
  user: User;
  accessToken: string;
} | null> {
  const auth = getWorkspaceAuth();
  if (!auth) {
    throw new Error(
      'Google Workspace OAuth is not configured. Set VITE_GOOGLE_CLIENT_ID (and your Firebase web config) in .env, or configure IMAP/SMTP in Settings.'
    );
  }
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google sign-in completed, but no Workspace access token was returned.');
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export async function signOutWorkspace(): Promise<void> {
  const auth = getWorkspaceAuth();
  if (auth) {
    await auth.signOut();
  }
  cachedAccessToken = null;
}

export function getWorkspaceAccessToken(): string | null {
  return cachedAccessToken;
}

export function clearWorkspaceAccessToken(): void {
  cachedAccessToken = null;
}

export function getCurrentWorkspaceUser(): User | null {
  return getWorkspaceAuth()?.currentUser ?? null;
}
