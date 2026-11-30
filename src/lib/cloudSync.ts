import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import type { ChatMessage, ConversationItem, MemoryItem, ProjectItem, SafeUser } from '../types';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

function getVerifiedUid(): string | null {
  const current = auth.currentUser;
  if (!current || !current.emailVerified) return null;
  return current.uid;
}

function toIsoString(val: unknown): string {
  if (val && typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export async function syncUserProfileToCloud(user: SafeUser): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        email: (auth.currentUser?.email || user.email).slice(0, 160),
        fullName: user.full_name.slice(0, 100) || 'Zapp User',
        preferredLanguage: user.preferred_language || 'en',
        themePreference: user.theme_preference || 'dark',
        memoryEnabled: Boolean(user.memory_enabled),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        fullName: user.full_name.slice(0, 100) || 'Zapp User',
        preferredLanguage: user.preferred_language || 'en',
        themePreference: user.theme_preference || 'dark',
        memoryEnabled: Boolean(user.memory_enabled),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncProjectToCloud(project: ProjectItem): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const path = `projects/${project.id}`;
  try {
    const ref = doc(db, 'projects', project.id);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: project.id,
        userId: uid,
        name: project.name.slice(0, 80),
        description: (project.description || '').slice(0, 400),
        instructions: (project.instructions || '').slice(0, 4000),
        category: (project.category || 'General').slice(0, 50),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: project.name.slice(0, 80),
        description: (project.description || '').slice(0, 400),
        instructions: (project.instructions || '').slice(0, 4000),
        category: (project.category || 'General').slice(0, 50),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteProjectFromCloud(projectId: string): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const path = `projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'projects', projectId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function syncConversationToCloud(conv: ConversationItem): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const path = `conversations/${conv.id}`;
  try {
    const ref = doc(db, 'conversations', conv.id);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: conv.id,
        userId: uid,
        projectId: conv.project_id || null,
        title: (conv.title || 'New conversation').slice(0, 120),
        preset: conv.preset || 'zapp-fast',
        toolId: conv.tool_id ? conv.tool_id.slice(0, 80) : null,
        isPinned: Boolean(conv.is_pinned),
        isArchived: Boolean(conv.is_archived),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title: (conv.title || 'New conversation').slice(0, 120),
        preset: conv.preset || 'zapp-fast',
        projectId: conv.project_id || null,
        isPinned: Boolean(conv.is_pinned),
        isArchived: Boolean(conv.is_archived),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteConversationFromCloud(conversationId: string): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const path = `conversations/${conversationId}`;
  try {
    await deleteDoc(doc(db, 'conversations', conversationId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function syncMessageToCloud(conversationId: string, msg: ChatMessage): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid || !msg.content.trim()) return;
  const safeId = msg.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `conversations/${conversationId}/messages/${safeId}`;
  try {
    const ref = doc(db, 'conversations', conversationId, 'messages', safeId);
    const snap = await getDoc(ref);
    if (snap.exists()) return;
    await setDoc(ref, {
      id: safeId,
      conversationId,
      userId: uid,
      role: msg.role,
      content: msg.content.slice(0, 60000),
      modelUsed: null,
      providerUsed: null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function syncMemoryToCloud(memory: MemoryItem): Promise<void> {
  const uid = getVerifiedUid();
  const cleanContent = (memory.content || '').trim().slice(0, 500);
  if (!uid || cleanContent.length < 3) return;
  const cleanCategory = (memory.category || 'preference').trim().slice(0, 40) || 'preference';
  const path = `memories/${memory.id}`;
  try {
    const ref = doc(db, 'memories', memory.id);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: memory.id,
        userId: uid,
        category: cleanCategory,
        content: cleanContent,
        createdAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data();
      if (existing.category !== cleanCategory || existing.content !== cleanContent) {
        await updateDoc(ref, {
          category: cleanCategory,
          content: cleanContent,
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteMemoryFromCloud(memoryId: string): Promise<void> {
  const uid = getVerifiedUid();
  if (!uid) return;
  const path = `memories/${memoryId}`;
  try {
    await deleteDoc(doc(db, 'memories', memoryId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchCloudWorkspaceSnapshot(): Promise<{
  projects: ProjectItem[];
  conversations: ConversationItem[];
  memories: MemoryItem[];
} | null> {
  const uid = getVerifiedUid();
  if (!uid) return null;

  const projects: ProjectItem[] = [];
  const conversations: ConversationItem[] = [];
  const memories: MemoryItem[] = [];

  try {
    const pSnap = await getDocs(query(collection(db, 'projects'), where('userId', '==', uid)));
    for (const d of pSnap.docs) {
      const data = d.data();
      projects.push({
        id: String(data.id),
        name: String(data.name),
        description: String(data.description || ''),
        instructions: String(data.instructions || ''),
        category: String(data.category || 'General'),
        created_at: toIsoString(data.createdAt),
        updated_at: toIsoString(data.updatedAt),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'projects');
  }

  try {
    const cSnap = await getDocs(query(collection(db, 'conversations'), where('userId', '==', uid)));
    for (const d of cSnap.docs) {
      const data = d.data();
      conversations.push({
        id: String(data.id),
        project_id: data.projectId ? String(data.projectId) : null,
        title: String(data.title),
        preset: (data.preset || 'zapp-fast') as ConversationItem['preset'],
        tool_id: data.toolId ? String(data.toolId) : null,
        is_pinned: data.isPinned ? 1 : 0,
        is_archived: data.isArchived ? 1 : 0,
        created_at: toIsoString(data.createdAt),
        updated_at: toIsoString(data.updatedAt),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'conversations');
  }

  try {
    const mSnap = await getDocs(query(collection(db, 'memories'), where('userId', '==', uid)));
    for (const d of mSnap.docs) {
      const data = d.data();
      memories.push({
        id: String(data.id),
        category: String(data.category || 'preference'),
        content: String(data.content),
        created_at: toIsoString(data.createdAt),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'memories');
  }

  return { projects, conversations, memories };
}

export async function fetchCloudMessages(conversationId: string): Promise<ChatMessage[]> {
  const uid = getVerifiedUid();
  if (!uid) return [];
  const path = `conversations/${conversationId}/messages`;
  try {
    const snap = await getDocs(
      query(collection(db, 'conversations', conversationId, 'messages'), where('userId', '==', uid))
    );
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id),
          conversation_id: conversationId,
          role: data.role === 'assistant' ? 'assistant' : 'user',
          content: String(data.content || ''),
          created_at: toIsoString(data.createdAt),
        } as ChatMessage;
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}
