import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim() || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || '',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID?.trim() || '',
};

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;

export function isFirebaseClientConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId
  );
}

export function getFirebaseAuth(): Auth | null {
  if (!isFirebaseClientConfigured()) return null;
  if (!appInstance) {
    appInstance = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  }
  if (!authInstance) {
    authInstance = getAuth(appInstance);
    setPersistence(authInstance, browserLocalPersistence).catch(() => {});
  }
  return authInstance;
}

export async function signInWithFirebaseGoogle(): Promise<{
  idToken: string;
  email: string;
  displayName: string;
}> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error(
      'Firebase Auth is not configured in environment variables yet. Add VITE_FIREBASE_* keys in Settings -> Secrets.'
    );
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  const idToken = await cred.user.getIdToken(true);
  return {
    idToken,
    email: cred.user.email || '',
    displayName: cred.user.displayName || '',
  };
}

export async function signInWithFirebaseEmail(
  email: string,
  password: string
): Promise<{ idToken: string; email: string; displayName: string }> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase Auth is not configured in environment variables yet.');
  }
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  const idToken = await cred.user.getIdToken(true);
  return {
    idToken,
    email: cred.user.email || email.trim(),
    displayName: cred.user.displayName || '',
  };
}

export async function registerWithFirebaseEmail(
  email: string,
  password: string
): Promise<{ idToken: string; email: string }> {
  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase Auth is not configured in environment variables yet.');
  }
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const idToken = await cred.user.getIdToken(true);
  return {
    idToken,
    email: cred.user.email || email.trim(),
  };
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) return;
  try {
    await signOut(auth);
  } catch {
    // Ignore sign-out errors if no active Firebase session
  }
}

export function formatAuthError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('auth/unauthorized-domain') || msg.includes('unauthorized-domain')) {
    return 'Google Sign-In is restricted for this domain. Please add this web URL to your Firebase Console under Authentication -> Settings -> Authorized Domains, or sign in below with your Class 5E roll number and password.';
  }
  if (msg.includes('auth/popup-blocked') || msg.includes('popup-closed-by-user')) {
    return 'The sign-in popup was closed or blocked by your browser. Please allow popups or use your roll number and password to sign in.';
  }
  if (msg.includes('auth/invalid-credential') || msg.includes('wrong-password') || msg.includes('user-not-found')) {
    return 'Invalid email or password. Please check your credentials or use your Class 5E roll number.';
  }
  return msg;
}
