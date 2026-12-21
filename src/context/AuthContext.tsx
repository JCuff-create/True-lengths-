import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  User,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  deleteUser,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  updateDoc,
  collection,
  onSnapshot,
  query,
  where,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { submitPasswordReset, type PasswordResetResult } from '../lib/passwordReset';
import { StaffInvite, UserProfile, UserRole, UserStatus } from '../types';
import { DEFAULT_SALON_ID, clearLegacyLocalDemoData } from '../lib/salonStore';
import { personalProfilePatch } from '../lib/personalProfile';
import { toPublicStylist } from '../lib/publicStylist';

interface AuthContextType {
  firebaseUser: User | null;
  userProfile: UserProfile | null;
  loading: boolean;
  authError: string | null;
  clearError: () => void;
  signIn: (email: string, pass: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<PasswordResetResult>;
  signUpCustomer: (data: {
    email: string;
    pass: string;
    name: string;
    phone?: string;
    hairType?: string;
    enrollmentCode?: string;
    publicSalonId?: string;
  }) => Promise<void>;
  signUpStaff: (data: {
    email: string;
    pass: string;
    name: string;
    phone?: string;
    inviteCode?: string;
  }) => Promise<void>;
  completeVerifiedSignup: () => Promise<void>;
  awaitingEmailVerification: boolean;
  signOutUser: () => Promise<void>;
  approveStaffAccount: (staffUid: string) => Promise<void>;
  disableUserAccount: (targetUid: string) => Promise<void>;
  disableStylistAccount: (targetUid: string) => Promise<void>;
  reactivateStylistAccount: (targetUid: string) => Promise<void>;
  permanentlyRemoveStylist: (targetUid: string, confirmationEmail: string) => Promise<void>;
  createStaffInvite: (data: { name: string; email: string; phone?: string }) => Promise<StaffInvite>;
  createSalonBookingLink: () => Promise<{ linkId: string; path: string }>;
  createCustomerInvite: (email: string) => Promise<{ linkId: string; path: string }>;
  revokeEnrollmentLink: (linkId: string) => Promise<void>;
  revokeStaffInvite: (inviteId: string) => Promise<void>;
  reissueStaffInvite: (inviteId: string) => Promise<{ inviteId: string; previousInviteId: string }>;
  updateOwnProfile: (incoming: Partial<UserProfile>) => Promise<UserProfile>;
  pendingStaffList: UserProfile[];
  allProfiles: UserProfile[];
  staffInvites: StaffInvite[];
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function mapUserDoc(uid: string, email: string, data: Record<string, unknown>): UserProfile {
  return {
    id: uid,
    uid,
    name: (data.name as string) || email.split('@')[0],
    email: (data.email as string) || email,
    role: (data.role as UserRole) || 'customer',
    status: (data.status as UserStatus) || 'active',
    salonId: typeof data.salonId === 'string' && data.salonId ? data.salonId : undefined,
    avatar:
      (data.avatar as string) ||
      'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=300&q=80',
    phone: (data.phone as string) || '',
    hairType: (data.hairType as string) || '',
    loyaltyPoints: (data.loyaltyPoints as number) ?? (data.role === 'customer' ? 0 : undefined),
    loyaltyLifetimePoints: data.loyaltyLifetimePoints as number | undefined,
    loyaltyTier: (data.loyaltyTier as UserProfile['loyaltyTier']) || undefined,
    memberSince: (data.memberSince as string) || '',
    notes: (data.notes as string) || '',
    inviteCode: (data.inviteCode as string) || undefined,
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [pendingStaffList, setPendingStaffList] = useState<UserProfile[]>([]);
  const [allProfiles, setAllProfiles] = useState<UserProfile[]>([]);
  const [staffInvites, setStaffInvites] = useState<StaffInvite[]>([]);
  const [awaitingEmailVerification, setAwaitingEmailVerification] = useState(false);
  const provisioningRef = useRef(false);

  const pendingSignupKey = 'tl-pending-signup';
  const readPendingSignup = () => {
    try {
      const raw = sessionStorage.getItem(pendingSignupKey);
      return raw ? JSON.parse(raw) as Record<string, string> : null;
    } catch {
      return null;
    }
  };
  const writePendingSignup = (value: Record<string, string> | null) => {
    if (!value) sessionStorage.removeItem(pendingSignupKey);
    else sessionStorage.setItem(pendingSignupKey, JSON.stringify(value));
  };

  const clearError = () => setAuthError(null);

  const applyMissingProfile = async () => {
    // Production owners are provisioned out-of-band (Console/Admin). The client
    // never creates or promotes owner profiles from an email allowlist.
    setAuthError(
      'No salon profile is linked to this account. Create a customer account or register as staff.'
    );
    await firebaseSignOut(auth);
    setFirebaseUser(null);
    setUserProfile(null);
  };

  useEffect(() => {
    clearLegacyLocalDemoData();
    let stopProfile: (() => void) | undefined;
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      stopProfile?.();
      stopProfile = undefined;
      setLoading(true);
      if (!user) {
        setFirebaseUser(null);
        setUserProfile(null);
        setLoading(false);
        return;
      }
      setFirebaseUser(user);
      if (provisioningRef.current) {
        setLoading(false);
        return;
      }
      void user.getIdToken(true).catch(async (err: { code?: string }) => {
        if (err?.code === 'auth/user-disabled' || err?.code === 'auth/user-token-expired' || err?.code === 'auth/id-token-revoked') {
          setAuthError('This account is disabled.');
          await firebaseSignOut(auth);
        }
      });
      stopProfile = onSnapshot(
        doc(db, 'users', user.uid),
        async (docSnap) => {
          if (docSnap.exists()) {
            const profile = mapUserDoc(user.uid, user.email || '', docSnap.data() as Record<string, unknown>);
            setUserProfile(profile);
            setAwaitingEmailVerification(false);
            writePendingSignup(null);
            if (profile.status === 'disabled') {
              setAuthError('This account is disabled.');
            }
            setLoading(false);
            return;
          }
          if (readPendingSignup() || user.emailVerified !== true) {
            setUserProfile(null);
            setAwaitingEmailVerification(true);
            setAuthError('Verify this email address before the salon profile can be created.');
            setLoading(false);
            return;
          }
          await applyMissingProfile();
          setLoading(false);
        },
        async (err) => {
          console.error('Auth state error:', err);
          setAuthError(err.message || 'Unable to load profile.');
          setLoading(false);
        }
      );
    });
    return () => {
      stopProfile?.();
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (
      !userProfile ||
      userProfile.status !== 'active' ||
      (userProfile.role !== 'owner' && userProfile.role !== 'stylist')
    ) {
      setPendingStaffList([]);
      setAllProfiles([]);
      return;
    }

    // Owners: full directory. Active stylists: customers + stylists only (rules deny owner profiles).
    if (!userProfile.salonId) { setAllProfiles([]); setPendingStaffList([]); return; }
    const membership = where('salonId', '==', userProfile.salonId);
    const usersQuery =
      userProfile.role === 'owner'
        ? query(collection(db, 'users'), membership)
        : query(collection(db, 'users'), membership, where('role', 'in', ['customer', 'stylist']));

    const unsub = onSnapshot(
      usersQuery,
      (snapshot) => {
        const profiles: UserProfile[] = [];
        const pending: UserProfile[] = [];
        snapshot.forEach((docSnap) => {
          const prof = mapUserDoc(
            docSnap.id,
            (docSnap.data().email as string) || '',
            docSnap.data() as Record<string, unknown>
          );
          profiles.push(prof);
          if (prof.role === 'stylist' && prof.status === 'pending') pending.push(prof);
        });
        setAllProfiles(profiles);
        setPendingStaffList(pending);
      },
      (err) => {
        console.warn('Users directory listener:', err.message);
        setAllProfiles([]);
        setPendingStaffList([]);
      }
    );
    return () => unsub();
  }, [userProfile?.role, userProfile?.uid, userProfile?.status, userProfile?.salonId]);

  useEffect(() => {
    if (!userProfile || userProfile.role !== 'owner' || userProfile.status !== 'active' || !userProfile.salonId) {
      setStaffInvites([]);
      return;
    }

    return onSnapshot(
      query(collection(db, 'staffInvites'), where('salonId', '==', userProfile.salonId)),
      (snapshot) => {
        setStaffInvites(
          snapshot.docs.map((inviteDoc) => ({
            id: inviteDoc.id,
            ...(inviteDoc.data() as Omit<StaffInvite, 'id'>),
          }))
        );
      },
      (err) => {
        console.warn('Staff invitations listener:', err.message);
        setStaffInvites([]);
      }
    );
  }, [userProfile?.role, userProfile?.status, userProfile?.salonId]);

  const signIn = async (email: string, pass: string) => {
    setLoading(true);
    setAuthError(null);
    try {
      await signInWithEmailAndPassword(auth, email, pass);
    } catch (err: any) {
      let cleanMsg = 'Invalid email or password. Please verify your credentials.';
      if (err.code === 'auth/invalid-credential' || err.code === 'auth/user-not-found' || err.code === 'auth/wrong-password') {
        cleanMsg = 'Invalid email or password. Please verify your credentials.';
      }
      if (err.code === 'auth/operation-not-allowed') {
        cleanMsg = 'Email/password sign-in is not enabled for this Firebase project.';
      }
      if (err.code === 'auth/user-disabled') {
        cleanMsg = 'This account is disabled.';
      }
      setAuthError(cleanMsg);
      setLoading(false);
      throw new Error(cleanMsg);
    }
  };

  const requestPasswordReset = (email: string) =>
    submitPasswordReset(email, (normalizedEmail) => sendPasswordResetEmail(auth, normalizedEmail));

  const signUpCustomer = async (data: {
    email: string;
    pass: string;
    name: string;
    phone?: string;
    hairType?: string;
    enrollmentCode?: string;
    publicSalonId?: string;
  }) => {
    setLoading(true);
    setAuthError(null);
    provisioningRef.current = true;
    let createdUser: User | null = null;
    try {
      const enrollmentCode = String(data.enrollmentCode || '').trim().toUpperCase();
      const publicSalonId = String(data.publicSalonId || '').trim();
      if (!enrollmentCode && !publicSalonId) throw new Error('A public salon URL, booking link, or invitation is required.');
      if (enrollmentCode && publicSalonId) throw new Error('Use either a public salon URL or a privileged enrollment credential.');
      const userCred = await createUserWithEmailAndPassword(auth, data.email, data.pass);
      createdUser = userCred.user;
      await sendEmailVerification(userCred.user);
      writePendingSignup({
        kind: 'customer',
        enrollmentCode,
        publicSalonId,
        name: data.name,
        phone: data.phone || '',
        hairType: data.hairType || '4C - High Density Coily',
      });
      setFirebaseUser(userCred.user);
      setAwaitingEmailVerification(true);
      throw new Error('Check your email and verify this address before joining the salon.');
    } catch (err: any) {
      if (createdUser && !readPendingSignup()) await deleteUser(createdUser).catch(() => undefined);
      let cleanMsg = err.message;
      if (err.code === 'auth/email-already-in-use') cleanMsg = 'An account with this email already exists.';
      if (err.code === 'auth/weak-password') cleanMsg = 'Password should be at least 6 characters.';
      if (err.code === 'auth/operation-not-allowed') {
        cleanMsg = 'Email/password sign-up is not enabled for this Firebase project.';
      }
      setAuthError(cleanMsg);
      setLoading(false);
      throw new Error(cleanMsg);
    } finally {
      provisioningRef.current = false;
      setLoading(false);
    }
  };

  const signUpStaff = async (data: {
    email: string;
    pass: string;
    name: string;
    phone?: string;
    inviteCode?: string;
  }) => {
    setLoading(true);
    setAuthError(null);
    provisioningRef.current = true;
    let createdUser: User | null = null;
    try {
      const normalizedEmail = data.email.trim().toLowerCase();
      const normalizedCode = data.inviteCode?.trim().toUpperCase();
      if (!normalizedCode) throw new Error('A valid owner invitation code is required.');
      if (!data.name.trim()) throw new Error('Enter your full name.');

      const userCred = await createUserWithEmailAndPassword(auth, normalizedEmail, data.pass);
      createdUser = userCred.user;
      await sendEmailVerification(userCred.user);
      writePendingSignup({
        kind: 'staff',
        inviteCode: normalizedCode,
        name: data.name.trim(),
        phone: data.phone || '',
        email: normalizedEmail,
      });
      setFirebaseUser(userCred.user);
      setAwaitingEmailVerification(true);
      throw new Error('Check your email and verify this address before consuming the staff invitation.');
    } catch (err: any) {
      if (createdUser && !readPendingSignup()) {
        try {
          await deleteUser(createdUser);
        } catch (cleanupError) {
          console.warn('Unable to remove incomplete staff account:', cleanupError);
        }
      }
      let cleanMsg = err.message;
      if (err.code === 'auth/email-already-in-use') cleanMsg = 'An account with this email already exists.';
      if (err.code === 'auth/operation-not-allowed') {
        cleanMsg = 'Email/password sign-up is not enabled for this Firebase project.';
      }
      setAuthError(cleanMsg);
      setLoading(false);
      throw new Error(cleanMsg);
    } finally {
      provisioningRef.current = false;
      setLoading(false);
    }
  };

  const signOutUser = async () => {
    setLoading(true);
    try {
      await firebaseSignOut(auth);
    } finally {
      clearLegacyLocalDemoData();
      setFirebaseUser(null);
      setUserProfile(null);
      setLoading(false);
    }
  };

  const updateOwnProfile = async (incoming: Partial<UserProfile>): Promise<UserProfile> => {
    if (!userProfile || !firebaseUser) throw new Error('Not authenticated.');
    if (userProfile.status !== 'active') {
      throw new Error('This account cannot update a salon profile.');
    }
    const patch = personalProfilePatch(incoming);
    await updateDoc(doc(db, 'users', firebaseUser.uid), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
    setUserProfile((current) => current ? { ...current, ...patch } : current);
    return { ...userProfile, ...patch };
  };

  const approveStaffAccount = async (staffUid: string) => {
    if (!userProfile || userProfile.role !== 'owner' || userProfile.status !== 'active') {
      throw new Error('Unauthorized: Only the salon owner can approve staff accounts.');
    }
    const staff = allProfiles.find((profile) => profile.uid === staffUid || profile.id === staffUid);
    if (!staff || staff.role !== 'stylist') throw new Error('Stylist profile not found.');

    const batch = writeBatch(db);
    batch.update(doc(db, 'users', staffUid), {
      status: 'active',
      role: 'stylist',
      updatedAt: serverTimestamp(),
    });
    const salonId = staff.salonId || userProfile.salonId || '';
    if (!salonId) throw new Error('Salon membership is required before approving a stylist.');
    const directory = {
      id: staffUid,
      name: staff.name,
      roleTitle: 'Stylist',
      bio: 'True Lengths salon stylist',
      avatar: staff.avatar || '',
      rating: 5,
      totalReviews: 0,
      specialties: [],
      commissionRate: 0.5,
      salonId,
      active: true,
      updatedAt: serverTimestamp(),
    };
    batch.set(doc(db, 'stylists', staffUid), directory, { merge: true });
    batch.set(doc(db, 'publicStylists', staffUid), {
      ...toPublicStylist({ ...directory, id: staffUid, salonId }),
      updatedAt: serverTimestamp(),
    }, { merge: true });
    await batch.commit();
  };

  const createStaffInvite = async (data: { name: string; email: string; phone?: string }) => {
    if (!userProfile || userProfile.role !== 'owner' || userProfile.status !== 'active' || !userProfile.salonId) {
      throw new Error('Unauthorized: Only the salon owner can invite stylists.');
    }
    const normalizedEmail = data.email.trim().toLowerCase();
    const name = data.name.trim();
    if (!name || !normalizedEmail) throw new Error('Stylist name and email are required.');

    const response = await fetch('/api/admin/staff-invites', {
      method: 'POST',
      headers: await ownerAuthHeaders(),
      body: JSON.stringify({ name, email: normalizedEmail, phone: data.phone?.trim() || '' }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to create a staff invitation.');
    return {
      id: String(result.inviteId),
      inviteId: String(result.inviteId),
      name,
      email: normalizedEmail,
      phone: data.phone?.trim() || '',
      role: 'stylist',
      salonId: userProfile.salonId,
      status: 'pending',
    };
  };

  const ownerAuthHeaders = async () => {
    if (!userProfile || userProfile.role !== 'owner' || userProfile.status !== 'active' || !firebaseUser) {
      throw new Error('Unauthorized: Only the salon owner can manage salon enrollment.');
    }
    return {
      Authorization: `Bearer ${await firebaseUser.getIdToken()}`,
      'Content-Type': 'application/json',
    };
  };

  const createSalonBookingLink = async () => {
    const response = await fetch('/api/enrollment/booking-links', {
      method: 'POST',
      headers: await ownerAuthHeaders(),
      body: JSON.stringify({}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to create a booking link.');
    return { linkId: String(result.linkId), path: String(result.path) };
  };

  const createCustomerInvite = async (email: string) => {
    const response = await fetch('/api/enrollment/customer-invites', {
      method: 'POST',
      headers: await ownerAuthHeaders(),
      body: JSON.stringify({ email }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to create a customer invitation.');
    return { linkId: String(result.linkId), path: String(result.path) };
  };

  const completeVerifiedSignup = async () => {
    if (!auth.currentUser) throw new Error('Sign in again after verifying this email address.');
    await auth.currentUser.reload();
    if (auth.currentUser.emailVerified !== true) {
      throw new Error('Verify this email address before the salon profile can be created.');
    }
    const pending = readPendingSignup();
    if (!pending) throw new Error('No pending salon signup was found for this account.');
    provisioningRef.current = true;
    try {
      if (pending.kind === 'customer') {
        const token = await auth.currentUser.getIdToken(true);
        const response = await fetch('/api/enrollment/customer', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ...(pending.publicSalonId ? { publicSalonId: pending.publicSalonId } : { enrollmentCode: pending.enrollmentCode }),
            name: pending.name,
            phone: pending.phone || '',
            hairType: pending.hairType || '4C - High Density Coily',
          }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'Salon enrollment failed.');
      } else if (pending.kind === 'staff') {
        const uid = auth.currentUser.uid;
        const inviteRef = doc(db, 'staffInvites', pending.inviteCode);
        const inviteSnap = await getDoc(inviteRef);
        if (!inviteSnap.exists()) throw new Error('This invitation code is invalid or unavailable.');
        const invite = inviteSnap.data() as Omit<StaffInvite, 'id'> & { expiresAt?: { toMillis?: () => number } };
        if (invite.status !== 'pending' || invite.role !== 'stylist') {
          throw new Error('This invitation has already been used or revoked.');
        }
        if (invite.email.trim().toLowerCase() !== pending.email) {
          throw new Error('Use the same email address that received this invitation.');
        }
        const expiresAt = typeof invite.expiresAt?.toMillis === 'function' ? invite.expiresAt.toMillis() : NaN;
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
          throw new Error('This invitation has expired.');
        }
        if (typeof invite.salonId !== 'string' || !invite.salonId.trim()) {
          throw new Error('This invitation is missing salon membership.');
        }
        const profileData: UserProfile = {
          id: uid,
          uid,
          name: invite.name || pending.name,
          email: pending.email,
          phone: invite.phone || pending.phone || '',
          role: 'stylist',
          status: 'pending',
          salonId: invite.salonId,
          avatar:
            'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=300&q=80',
          memberSince: new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
          inviteCode: pending.inviteCode,
        };
        const batch = writeBatch(db);
        batch.set(doc(db, 'users', uid), {
          ...profileData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.update(inviteRef, {
          status: 'used',
          usedByUid: uid,
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        setUserProfile(profileData);
      } else {
        throw new Error('No pending salon signup was found for this account.');
      }
      writePendingSignup(null);
      setAwaitingEmailVerification(false);
      setAuthError(null);
      setFirebaseUser(auth.currentUser);
    } finally {
      provisioningRef.current = false;
    }
  };

  const revokeEnrollmentLink = async (linkId: string) => {
    const response = await fetch(`/api/enrollment/links/${encodeURIComponent(linkId)}/revoke`, {
      method: 'POST',
      headers: await ownerAuthHeaders(),
      body: JSON.stringify({}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to revoke this enrollment link.');
  };

  const revokeStaffInvite = async (inviteId: string) => {
    const response = await fetch(`/api/admin/staff-invites/${encodeURIComponent(inviteId)}/revoke`, {
      method: 'POST',
      headers: await ownerAuthHeaders(),
      body: JSON.stringify({}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to revoke this staff invitation.');
  };

  const reissueStaffInvite = async (inviteId: string) => {
    const response = await fetch(`/api/admin/staff-invites/${encodeURIComponent(inviteId)}/reissue`, {
      method: 'POST',
      headers: await ownerAuthHeaders(),
      body: JSON.stringify({}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to reissue this staff invitation.');
    return { inviteId: String(result.inviteId), previousInviteId: String(result.previousInviteId) };
  };

  const changeAccountAccess = async (targetUid: string, action: 'disable' | 'reactivate') => {
    if (!userProfile || userProfile.role !== 'owner' || userProfile.status !== 'active' || !firebaseUser) {
      throw new Error('Unauthorized: Only the salon owner can modify user status.');
    }
    if (targetUid === userProfile.uid || targetUid === userProfile.id) {
      throw new Error('Owners cannot change their own account access.');
    }
    const response = await fetch(`/api/admin/users/${encodeURIComponent(targetUid)}/${action}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await firebaseUser.getIdToken(true)}`,
        'Content-Type': 'application/json',
      },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to update account access.');
  };

  const disableUserAccount = async (targetUid: string) => {
    await changeAccountAccess(targetUid, 'disable');
  };

  const requireOwner = () => {
    if (!userProfile || userProfile.role !== 'owner' || userProfile.status !== 'active') {
      throw new Error('Unauthorized: Only the salon owner can manage stylist access.');
    }
  };

  const getStylistProfile = (targetUid: string) => {
    const stylist = allProfiles.find(
      (profile) => (profile.uid === targetUid || profile.id === targetUid) && profile.role === 'stylist'
    );
    if (!stylist) throw new Error('Stylist profile not found.');
    return stylist;
  };

  const disableStylistAccount = async (targetUid: string) => {
    requireOwner();
    getStylistProfile(targetUid);
    await changeAccountAccess(targetUid, 'disable');
  };

  const reactivateStylistAccount = async (targetUid: string) => {
    requireOwner();
    getStylistProfile(targetUid);
    await changeAccountAccess(targetUid, 'reactivate');
  };

  const permanentlyRemoveStylist = async (targetUid: string, confirmationEmail: string) => {
    requireOwner();
    const stylist = getStylistProfile(targetUid);
    if (confirmationEmail.trim().toLowerCase() !== stylist.email.trim().toLowerCase()) {
      throw new Error('The confirmation email does not match this stylist.');
    }
    if (!firebaseUser) throw new Error('Your owner session has expired. Please sign in again.');

    const token = await firebaseUser.getIdToken();
    const response = await fetch('/api/admin/stylists/permanent-remove', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ targetUid, confirmationEmail }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || 'Unable to permanently remove the stylist.');
    }
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        userProfile,
        loading,
        authError,
        clearError,
        signIn,
        requestPasswordReset,
        signUpCustomer,
        signUpStaff,
        completeVerifiedSignup,
        awaitingEmailVerification,
        signOutUser,
        approveStaffAccount,
        disableUserAccount,
        disableStylistAccount,
        reactivateStylistAccount,
        permanentlyRemoveStylist,
        createStaffInvite,
        createSalonBookingLink,
        createCustomerInvite,
        revokeEnrollmentLink,
        revokeStaffInvite,
        reissueStaffInvite,
        updateOwnProfile,
        pendingStaffList,
        allProfiles,
        staffInvites,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};

export { DEFAULT_SALON_ID };
