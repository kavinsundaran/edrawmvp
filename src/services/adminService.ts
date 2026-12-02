/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';

export const PRIMARY_ADMIN_EMAIL = 'edrawmit@gmail.com';

/**
 * Verifies whether the signed-in Firebase user is an authorized Capybara administrator.
 * Requires a verified email address to prevent unverified email spoofing.
 */
export async function checkUserIsAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) {
    return false;
  }

  const normalizedEmail = (user.email || '').trim().toLowerCase();
  if (normalizedEmail === PRIMARY_ADMIN_EMAIL) {
    return true;
  }

  const path = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    if (!snap.exists()) {
      return false;
    }
    const data = snap.data();
    return data?.role === 'admin';
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}
