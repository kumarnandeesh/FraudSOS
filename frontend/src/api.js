const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api/v1').replace(/\/$/, '');

async function request(path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const json = await res.json();
      message = json?.error?.message || message;
    } catch {
      // ignore non-json errors
    }
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }

  return res.json();
}

export async function fetchReadiness() {
  const res = await fetch(`${API_BASE}/ready`);
  return res.json();
}

export function fetchAIStatus(token) {
  return request('/ai/status', { token });
}

export function fetchWhatsAppStatus(token) {
  return request('/whatsapp/status', { token });
}

export function fetchComplaints(token, { page = 1, limit = 20, status = '' } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (status) {
    params.set('status', status);
  }
  return request(`/complaints?${params.toString()}`, { token });
}

export function fetchComplaintDetail(token, id) {
  return request(`/complaints/${encodeURIComponent(id)}`, { token });
}

export function fetchComplaintEvidence(token, id) {
  return request(`/complaints/${encodeURIComponent(id)}/evidence`, { token });
}

export function patchComplaint(token, id, payload) {
  return request(`/complaints/${encodeURIComponent(id)}`, {
    token,
    method: 'PATCH',
    body: payload,
  });
}

export function fetchUsers(token, { page = 1, limit = 20 } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  return request(`/users?${params.toString()}`, { token });
}

export function fetchUserSession(token, phone) {
  return request(`/users/${encodeURIComponent(phone)}/session`, { token });
}

export function fetchUserConversations(token, phone, { page = 1, limit = 50 } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  return request(`/users/${encodeURIComponent(phone)}/conversations?${params.toString()}`, { token });
}

export function fetchUserComplaints(token, phone) {
  return request(`/users/${encodeURIComponent(phone)}/complaints`, { token });
}

/**
 * Download draft PDF through authenticated Bearer fetch (never uses unauthenticated public URLs).
 */
export async function downloadComplaintPdf(token, id, fallbackName = 'fraudsos-draft.pdf') {
  const res = await fetch(`${API_BASE}/complaints/${encodeURIComponent(id)}/pdf`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    let message = `PDF download failed (${res.status})`;
    try {
      const json = await res.json();
      message = json?.error?.message || message;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/i);
  const fileName = match ? match[1] : fallbackName;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
