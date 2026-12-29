import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  testConnection,
} from '../lib/firebase';
import type { UserProfile } from '../types/govcareer';

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  authReady: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  updateProfile: (patch: Partial<UserProfile>) => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdminRecord, setIsAdminRecord] = useState(false);
  const [isSuperAdminRecord, setIsSuperAdminRecord] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    testConnection();
  }, []);

  const syncUserProfile = async (firebaseUser: User) => {
    const userRef = doc(db, 'users', firebaseUser.uid);
    const bootstrapped =
      Boolean(firebaseUser.emailVerified) &&
      firebaseUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

    try {
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        setProfile(snap.data() as UserProfile);
      } else if (firebaseUser.email) {
        const newProfile = {
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          displayName: firebaseUser.displayName || firebaseUser.email.split('@')[0] || 'Candidate',
          photoURL: firebaseUser.photoURL || '',
          role: bootstrapped ? 'super_admin' : 'candidate',
          nationality: 'Indian',
          state: 'All India',
          category: '',
          highestQualification: '',
          stream: 'Any Stream',
          skills: [],
          preferredLocations: [],
          preferredCategories: [],
          notifyEmail: false,
          notifyInApp: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        await setDoc(userRef, newProfile);
        const created = await getDoc(userRef);
        setProfile(created.data() as UserProfile);
      }

      if (bootstrapped) {
        setIsAdminRecord(true);
        setIsSuperAdminRecord(true);
      } else {
        try {
          const adminSnap = await getDoc(doc(db, 'admins', firebaseUser.uid));
          if (adminSnap.exists()) {
            const role = adminSnap.data().role;
            setIsAdminRecord(true);
            setIsSuperAdminRecord(role === 'super_admin');
          } else {
            setIsAdminRecord(false);
            setIsSuperAdminRecord(false);
          }
        } catch {
          setIsAdminRecord(false);
          setIsSuperAdminRecord(false);
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `users/${firebaseUser.uid}`);
    }
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthError(null);
      if (firebaseUser) {
        try {
          await syncUserProfile(firebaseUser);
        } catch (err) {
          console.error('Profile sync error:', err);
        }
      } else {
        setProfile(null);
        setIsAdminRecord(false);
        setIsSuperAdminRecord(false);
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
      setAuthError(message);
      throw err;
    }
  };

  const signOut = async () => {
    await firebaseSignOut(auth);
  };

  const updateProfile = async (patch: Partial<UserProfile>) => {
    if (!user) return;
    const allowed: Record<string, unknown> = { updatedAt: serverTimestamp() };
    const allowedKeys: (keyof UserProfile)[] = [
      'displayName',
      'photoURL',
      'dob',
      'nationality',
      'state',
      'category',
      'highestQualification',
      'stream',
      'marksPercent',
      'experienceYears',
      'skills',
      'preferredLocations',
      'preferredCategories',
      'notifyEmail',
      'notifyInApp',
    ];
    for (const k of allowedKeys) {
      if (k in patch && patch[k] !== undefined) {
        allowed[k] = patch[k];
      }
    }
    try {
      await updateDoc(doc(db, 'users', user.uid), allowed);
      const refreshed = await getDoc(doc(db, 'users', user.uid));
      if (refreshed.exists()) {
        setProfile(refreshed.data() as UserProfile);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
    }
  };

  const refreshProfile = async () => {
    if (user) await syncUserProfile(user);
  };

  const isBootstrapped =
    Boolean(user?.emailVerified) &&
    user?.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        authReady,
        isAdmin: isBootstrapped || isAdminRecord,
        isSuperAdmin: isBootstrapped || isSuperAdminRecord,
        authError,
        signInWithGoogle,
        signOut,
        updateProfile,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
