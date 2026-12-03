import type { AdminUser, Attachment, LinkPreview, Note, NoteBlock, NoteColor, Label, PublicUser, View } from '../types';
import { mockApi } from './mockClient';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    credentials: 'same-origin',
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? 'Request failed.');
  }
  return data as T;
}

async function upload<T>(path: string, formData: FormData): Promise<T> {
  const res = await fetch(`/api${path}`, { method: 'POST', body: formData, credentials: 'same-origin' });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? 'Upload failed.');
  }
  return data as T;
}

const realApi = {
  login: (email: string, password: string, rememberMe: boolean) =>
    request<{ user: PublicUser | null; error: string | null }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, rememberMe }),
    }),
  logout: () => request<Record<string, never>>('/auth/logout', { method: 'POST' }),
  me: () => request<{ user: PublicUser | null }>('/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ error: string | null }>('/auth/password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }),
  updateProfile: (patch: Partial<Pick<PublicUser, 'email' | 'username'>>) =>
    request<{ user: PublicUser | null; error: string | null }>('/auth/me', { method: 'PATCH', body: JSON.stringify(patch) }),
  registrationStatus: () => request<{ open: boolean }>('/auth/registration-status'),
  register: (email: string, username: string, password: string) =>
    request<{ user: PublicUser | null; error: string | null }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, username, password }),
    }),

  adminListUsers: () => request<{ users: AdminUser[] }>('/admin/users'),
  adminCreateUser: (email: string, username: string, password: string, role: 'user' | 'admin') =>
    request<{ user: AdminUser | null; error: string | null }>('/admin/users', {
      method: 'POST',
      body: JSON.stringify({ email, username, password, role }),
    }),
  adminDeleteUser: (id: string) => request<{ ok: true }>(`/admin/users/${id}`, { method: 'DELETE' }),
  adminUpdateUser: (id: string, patch: Partial<Pick<PublicUser, 'email' | 'username'>>) =>
    request<{ user: AdminUser | null; error: string | null }>(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  adminResetUserPassword: (id: string, newPassword?: string) =>
    request<{ ok: boolean; tempPassword?: string; error: string | null }>(`/admin/users/${id}/password`, {
      method: 'POST',
      body: JSON.stringify(newPassword ? { newPassword } : {}),
    }),
  adminGetSettings: () => request<{ registrationOpen: boolean }>('/admin/settings'),
  adminSetRegistrationOpen: (registrationOpen: boolean) =>
    request<{ registrationOpen: boolean; error: string | null }>('/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ registrationOpen }),
    }),

  listNotes: (view: View, page?: { limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (view.kind === 'archive') params.set('view', 'archive');
    else if (view.kind === 'trash') params.set('view', 'trash');
    else if (view.kind === 'recordings') params.set('view', 'recordings');
    else if (view.kind === 'label') {
      for (const id of view.ids) params.append('label', id);
      params.set('labelMatch', view.match);
    }
    if (page?.limit !== undefined) params.set('limit', String(page.limit));
    if (page?.offset !== undefined) params.set('offset', String(page.offset));
    const qs = params.toString();
    return request<{ notes: Note[] }>(`/notes${qs ? `?${qs}` : ''}`);
  },
  createNote: (title: string, blocks: NoteBlock[], color: string, extra?: { isRecording?: boolean }) =>
    request<{ note: Note }>('/notes', { method: 'POST', body: JSON.stringify({ title, blocks, color, ...extra }) }),
  updateNote: (
    id: string,
    patch: Partial<Pick<Note, 'title' | 'blocks' | 'color' | 'pinned' | 'archived' | 'position'>> & { password?: string },
  ) => request<{ note: Note }>(`/notes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  trashNote: (id: string) => request<{ note: Note }>(`/notes/${id}/trash`, { method: 'POST' }),
  restoreNote: (id: string) => request<{ note: Note }>(`/notes/${id}/restore`, { method: 'POST' }),
  deleteNote: (id: string, options?: { keepalive?: boolean }) =>
    request<{ ok: true }>(`/notes/${id}`, { method: 'DELETE', keepalive: options?.keepalive }),

  lockNote: (id: string, password: string, extra?: { blocks?: NoteBlock[]; title?: string }) =>
    request<{ note: Note }>(`/notes/${id}/lock`, { method: 'POST', body: JSON.stringify({ password, ...extra }) }),
  // Read-only: returns the decrypted body for this one response without changing `locked` server
  // side -- the caller holds the password itself for the rest of the session (see NoteModal).
  unlockNote: (id: string, password: string) =>
    request<{ blocks: NoteBlock[]; attachments: Attachment[] }>(`/notes/${id}/unlock`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  removeNoteLock: (id: string, password: string) =>
    request<{ note: Note }>(`/notes/${id}/remove-lock`, { method: 'POST', body: JSON.stringify({ password }) }),
  unlockAttachment: async (noteId: string, attachmentId: string, password: string): Promise<Blob> => {
    const res = await fetch(`/api/notes/${noteId}/unlock-attachment/${attachmentId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ password }),
    });
    if (!res.ok) {
      let message = 'Incorrect password.';
      try {
        message = (await res.json())?.error ?? message;
      } catch {
        // response body wasn't JSON (the success path is raw bytes, so this only happens on error)
      }
      throw new Error(message);
    }
    return res.blob();
  },

  listLabels: () => request<{ labels: Label[] }>('/labels'),
  createLabel: (name: string, color?: NoteColor) =>
    request<{ label: Label | null; error: string | null }>('/labels', { method: 'POST', body: JSON.stringify({ name, color }) }),
  renameLabel: (id: string, name: string) =>
    request<{ label: Label | null; error: string | null }>(`/labels/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deleteLabel: (id: string) => request<{ ok: true }>(`/labels/${id}`, { method: 'DELETE' }),
  attachLabel: (noteId: string, labelId: string) => request<{ ok: true }>(`/notes/${noteId}/labels/${labelId}`, { method: 'PUT' }),
  detachLabel: (noteId: string, labelId: string) => request<{ ok: true }>(`/notes/${noteId}/labels/${labelId}`, { method: 'DELETE' }),

  listAttachments: (noteId: string) => request<{ attachments: Attachment[] }>(`/notes/${noteId}/attachments`),
  // The file is sent as the raw request body (not multipart) so the server can stream it straight
  // into storage; its name and waveform ride along in headers.
  uploadAttachment: async (noteId: string, file: File | Blob, filename?: string, waveformPeaks?: number[]) => {
    const name = filename ?? (file instanceof File ? file.name : 'file');
    const headers: Record<string, string> = {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Filename': encodeURIComponent(name),
    };
    if (waveformPeaks) headers['X-Waveform-Peaks'] = JSON.stringify(waveformPeaks);
    const res = await fetch(`/api/notes/${noteId}/attachments`, { method: 'POST', body: file, headers, credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error ?? 'Upload failed.');
    return data as { attachment: Attachment };
  },
  deleteAttachment: (noteId: string, attachmentId: string) =>
    request<{ ok: true }>(`/notes/${noteId}/attachments/${attachmentId}`, { method: 'DELETE' }),

  linkPreview: (url: string) =>
    request<{ preview: LinkPreview | null }>(`/link-preview?url=${encodeURIComponent(url)}`),

  exportUrl: () => '/api/export',
  importGoogleKeep: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return upload<{ imported: number; skippedTrashed: number; errors: string[] }>('/import/keep', formData);
  },
};

// The demo build (VITE_DEMO=true, used for the GitHub Pages deploy) has no server to talk to --
// swap in the localStorage-backed mock, which implements the exact same shape.
export const api: typeof realApi = import.meta.env.VITE_DEMO === 'true' ? (mockApi as typeof realApi) : realApi;
