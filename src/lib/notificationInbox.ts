import { deleteDoc, doc, updateDoc, type Firestore } from 'firebase/firestore';
import { db } from './firebase';
import type { AppNotification } from '../types';

export async function markNotification(notification: AppNotification, read: boolean, store: Firestore = db) {
  if (notification.recipientUid) {
    await updateDoc(doc(store, 'users', notification.recipientUid, 'notifications', notification.id), { read });
  } else {
    throw new Error('Shared messages cannot be changed. Refresh your private inbox.');
  }
}

export async function clearNotification(notification: AppNotification, store: Firestore = db) {
  if (notification.recipientUid) {
    await deleteDoc(doc(store, 'users', notification.recipientUid, 'notifications', notification.id));
  } else {
    throw new Error('Shared messages cannot be dismissed for other recipients.');
  }
}
