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

const defaultFirebaseConfig = {
  apiKey: 'AIzaSyBrEB0pZNDof26yJti-t5IJL-xIkcQWhL8',
  authDomain: 'classwork-ec166.firebaseapp.com',
  projectId: 'classwork-ec166',
  storageBucket: 'classwork-ec166.firebasestorage.app',
  messagingSenderId: '55396984742',
  appId: '1:55396984742:web:75cb11be86ba47b2c9df76',
  measurementId: 'G-5XN5E7955F',
};

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() || defaultFirebaseConfig.apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || defaultFirebaseConfig.authDomain,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim() || defaultFirebaseConfig.projectId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || defaultFirebaseConfig.storageBucket,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || defaultFirebaseConfig.messagingSenderId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || defaultFirebaseConfig.appId,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID?.trim() || defaultFirebaseConfig.measurementId,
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
      'Google Sign-In is currently in setup mode. Please use your Roll Number or Owner Email to sign in.'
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
    throw new Error('Online email service is currently in setup mode. Please use your Class 5E roll number.');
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
    throw new Error('Online registration service is currently in setup mode. Please join using your invite code.');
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
    return 'Google Sign-In is not authorized for this web address yet. Please sign in below using your Class 5E roll number (or owner email) and password.';
  }
  if (msg.includes('auth/popup-blocked') || msg.includes('popup-closed-by-user')) {
    return 'The sign-in window was closed or blocked. Please allow popups or sign in with your roll number and password.';
  }
  if (msg.includes('auth/invalid-credential') || msg.includes('wrong-password') || msg.includes('user-not-found')) {
    return 'Incorrect roll number / email or password. Please re-check and try again.';
  }
  if (msg.includes('FUNCTION_INVOCATION_FAILED') || msg.includes('timed out') || msg.includes('504')) {
    return 'The notebook server took a moment to connect. Please tap Sign In again.';
  }
  return msg;
}
