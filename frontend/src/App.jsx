import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  downloadComplaintPdf,
  fetchAIStatus,
  fetchComplaintDetail,
  fetchComplaintEvidence,
  fetchComplaints,
  fetchReadiness,
  fetchUserComplaints,
  fetchUserConversations,
  fetchUsers,
  fetchUserSession,
  fetchWhatsAppStatus,
  patchComplaint,
} from './api.js';
import './App.css';

const TOKEN_STORAGE_KEY = 'fraudsos_admin_token';

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'COLLECTING', label: 'Collecting' },
  { value: 'AWAITING_CONFIRMATION', label: 'Awaiting Confirmation' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PDF_READY', label: 'PDF Ready' },
  { value: 'DRAFT', label: 'Legacy Draft' },
];

const CATEGORY_OPTIONS = [
  'job_scam',
  'impersonation',
  'phishing',
  'investment_scam',
  'unauthorized_transaction',
  'upi_fraud',
  'other',
  'unknown',
];

const PROGRESS_STEPS = ['COLLECTING', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'PDF_READY'];
const DETAIL_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'transcript', label: 'Transcript' },
  { id: 'edit', label: 'Edit Draft' },
];

function formatAmount(tx) {
  if (!tx || typeof tx.amountPaise !== 'number') return 'Unknown / N/A';
  const currency = tx.currency || 'INR';
  const major = (tx.amountPaise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${currency} ${major}`;
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function stepIndexForStatus(status) {
  if (status === 'DRAFT') return 0;
  const idx = PROGRESS_STEPS.indexOf(status);
  return idx === -1 ? 0 : idx;
}

function isFinalized(status) {
  return status === 'CONFIRMED' || status === 'PDF_READY';
}

function buildEditForm(detail) {
  return {
    victimName: detail?.victimDetails?.name || '',
    contactPhone: detail?.victimDetails?.contactPhone || detail?.userPhone || '',
    bankName: detail?.transaction?.bankName || '',
    paymentMethod: detail?.transaction?.paymentMethod || '',
    reference: detail?.transaction?.utrNumber || detail?.transaction?.transactionId || '',
    amountRupees:
      typeof detail?.transaction?.amountPaise === 'number'
        ? String(detail.transaction.amountPaise / 100)
        : '',
    transactionDateTime: detail?.transaction?.transactionDateTime || '',
    category: detail?.category || '',
    incidentDescription: detail?.incidentDescription || '',
    victimLocation: detail?.victimDetails?.state || '',
  };
}

export default function App() {
  const [tokenInput, setTokenInput] = useState('');
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_STORAGE_KEY) || '');
  const [authError, setAuthError] = useState('');

  const [view, setView] = useState('complaints'); // complaints | users | system
  const [readiness, setReadiness] = useState(null);
  const [aiStatus, setAiStatus] = useState(null);
  const [waStatus, setWaStatus] = useState(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [complaints, setComplaints] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState('');

  const [selectedId, setSelectedId] = useState(null);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [selectedEvidence, setSelectedEvidence] = useState([]);
  const [selectedMessages, setSelectedMessages] = useState([]);
  const [detailTab, setDetailTab] = useState('overview');
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editForm, setEditForm] = useState(() => buildEditForm(null));

  // Users & Sessions view state
  const [users, setUsers] = useState([]);
  const [usersPage, setUsersPage] = useState(1);
  const [usersPagination, setUsersPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [selectedUserPhone, setSelectedUserPhone] = useState(null);
  const [selectedUserSession, setSelectedUserSession] = useState(null);
  const [selectedUserComplaints, setSelectedUserComplaints] = useState([]);
  const [selectedUserMessages, setSelectedUserMessages] = useState([]);
  const [loadingUserDetail, setLoadingUserDetail] = useState(false);

  const handleLogout = useCallback(() => {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken('');
    setComplaints([]);
    setUsers([]);
    setSelectedId(null);
    setSelectedDetail(null);
    setSelectedEvidence([]);
    setSelectedMessages([]);
    setSelectedUserPhone(null);
    setAiStatus(null);
    setWaStatus(null);
  }, []);

  const refreshDashboard = useCallback(async () => {
    if (!token) return;
    setLoadingList(true);
    setListError('');
    try {
      const [readyData, aiData, waData, listData] = await Promise.all([
        fetchReadiness().catch(() => null),
        fetchAIStatus(token),
        fetchWhatsAppStatus(token),
        fetchComplaints(token, { page, limit: 20, status: statusFilter }),
      ]);
      setReadiness(readyData);
      setAiStatus(aiData);
      setWaStatus(waData);
      setComplaints(listData.data || []);
      setPagination(listData.pagination || { page: 1, totalPages: 1, total: 0 });
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setAuthError('Invalid or unauthorized admin token.');
        handleLogout();
      } else {
        setListError(err.message || 'Failed to load dashboard.');
      }
    } finally {
      setLoadingList(false);
    }
  }, [token, page, statusFilter, handleLogout]);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    Promise.all([
      fetchReadiness().catch(() => null),
      fetchAIStatus(token),
      fetchWhatsAppStatus(token),
      fetchComplaints(token, { page, limit: 20, status: statusFilter }),
    ])
      .then(([readyData, aiData, waData, listData]) => {
        if (cancelled) return;
        setListError('');
        setReadiness(readyData);
        setAiStatus(aiData);
        setWaStatus(waData);
        setComplaints(listData.data || []);
        setPagination(listData.pagination || { page: 1, totalPages: 1, total: 0 });
        setLoadingList(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadingList(false);
        if (err.status === 401 || err.status === 403) {
          setAuthError('Invalid or unauthorized admin token.');
          handleLogout();
        } else {
          setListError(err.message || 'Failed to load dashboard.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, page, statusFilter, handleLogout]);

  useEffect(() => {
    if (!token || view !== 'users') return undefined;
    let cancelled = false;
    fetchUsers(token, { page: usersPage, limit: 20 })
      .then((res) => {
        if (cancelled) return;
        setUsers(res.data || []);
        setUsersPagination(res.pagination || { page: 1, totalPages: 1, total: 0 });
        setLoadingUsers(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadingUsers(false);
        setListError(err.message || 'Failed to load users.');
      });
    return () => {
      cancelled = true;
    };
  }, [token, view, usersPage]);

  const filteredComplaints = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return complaints;
    return complaints.filter((c) => {
      const hay = [
        c.complaintRef,
        c.userPhone,
        c.victimDetails?.name,
        c.category,
        c.transaction?.utrNumber,
        c.transaction?.transactionId,
        c.transaction?.bankName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [complaints, searchQuery]);

  const summaryCounts = useMemo(() => {
    const counts = { collecting: 0, awaiting: 0, finalized: 0 };
    for (const c of complaints) {
      if (c.status === 'COLLECTING' || c.status === 'DRAFT') counts.collecting += 1;
      else if (c.status === 'AWAITING_CONFIRMATION') counts.awaiting += 1;
      else if (isFinalized(c.status)) counts.finalized += 1;
    }
    return counts;
  }, [complaints]);

  const openComplaintDetail = async (id) => {
    setView('complaints');
    setSelectedId(id);
    setDetailTab('overview');
    setLoadingDetail(true);
    setActionMessage('');
    setActionError('');
    try {
      const [detailRes, evidenceRes] = await Promise.all([
        fetchComplaintDetail(token, id),
        fetchComplaintEvidence(token, id),
      ]);
      const detail = detailRes.data;
      setSelectedDetail(detail);
      setSelectedEvidence(evidenceRes.data?.evidence || []);
      setEditForm(buildEditForm(detail));
      if (detail?.userPhone) {
        const convoRes = await fetchUserConversations(token, detail.userPhone, { page: 1, limit: 50 });
        setSelectedMessages([...(convoRes.data || [])].reverse());
      } else {
        setSelectedMessages([]);
      }
    } catch (err) {
      setActionError(err.message || 'Could not load complaint details.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const openUserDetail = async (phone) => {
    setSelectedUserPhone(phone);
    setLoadingUserDetail(true);
    setActionError('');
    try {
      const [sessionRes, complaintsRes, convoRes] = await Promise.all([
        fetchUserSession(token, phone).catch(() => ({ data: null })),
        fetchUserComplaints(token, phone),
        fetchUserConversations(token, phone, { page: 1, limit: 50 }),
      ]);
      setSelectedUserSession(sessionRes.data);
      setSelectedUserComplaints(complaintsRes.data || []);
      setSelectedUserMessages([...(convoRes.data || [])].reverse());
    } catch (err) {
      setActionError(err.message || 'Failed to load user details.');
    } finally {
      setLoadingUserDetail(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!selectedDetail) return;
    setActionMessage('Generating / downloading PDF...');
    setActionError('');
    try {
      await downloadComplaintPdf(
        token,
        selectedDetail._id,
        `${selectedDetail.complaintRef}-draft.pdf`
      );
      setActionMessage('Draft PDF downloaded.');
      refreshDashboard();
      const updated = await fetchComplaintDetail(token, selectedDetail._id);
      setSelectedDetail(updated.data);
    } catch (err) {
      setActionMessage('');
      setActionError(err.message || 'PDF download failed.');
    }
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!selectedDetail || isFinalized(selectedDetail.status)) return;
    setSavingEdit(true);
    setActionMessage('');
    setActionError('');
    try {
      const payload = {
        category: editForm.category.trim() || null,
        incidentDescription: editForm.incidentDescription.trim() || null,
        victimDetails: {
          name: editForm.victimName.trim() || null,
          contactPhone: editForm.contactPhone.trim() || null,
          state: editForm.victimLocation.trim() || null,
        },
        transaction: {
          currency: 'INR',
          bankName: editForm.bankName.trim() || null,
          paymentMethod: editForm.paymentMethod.trim() || null,
          utrNumber: editForm.reference.trim() || null,
          transactionDateTime: editForm.transactionDateTime.trim() || null,
        },
      };

      if (editForm.amountRupees.trim() !== '') {
        const parsed = Number(editForm.amountRupees);
        if (!Number.isFinite(parsed) || parsed < 0) {
          setActionError('Amount must be a non-negative number.');
          setSavingEdit(false);
          return;
        }
        payload.transaction.amountPaise = Math.round(parsed * 100);
      }

      const res = await patchComplaint(token, selectedDetail._id, payload);
      setSelectedDetail(res.data);
      setEditForm(buildEditForm(res.data));
      setActionMessage(`Saved draft revision ${res.data.draftRevision}.`);
      refreshDashboard();
    } catch (err) {
      setActionError(err.message || 'Failed to save draft edits.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSignIn = (e) => {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    if (!cleaned) {
      setAuthError('Enter your API_ADMIN_TOKEN to view protected complaint drafts.');
      return;
    }
    setAuthError('');
    sessionStorage.setItem(TOKEN_STORAGE_KEY, cleaned);
    setToken(cleaned);
    setTokenInput('');
  };

  if (!token) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <h1>FraudSOS Dashboard</h1>
          <p className="muted">
            Assisted cyber fraud intake review. Sign in with your server{' '}
            <code>API_ADMIN_TOKEN</code> (stored only in this tab&apos;s session).
          </p>
          <div className="disclaimer-banner" role="note">
            FraudSOS complaint drafts are <strong>not</strong> official NCRP acknowledgements,
            FIRs, or bank freezes. Always report via <strong>1930</strong> or{' '}
            <strong>cybercrime.gov.in</strong>.
          </div>
          <form onSubmit={handleSignIn} className="auth-form">
            <label htmlFor="admin-token">Admin Bearer Token</label>
            <input
              id="admin-token"
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Paste API_ADMIN_TOKEN"
              autoComplete="off"
              required
            />
            {authError && (
              <p className="error-text" role="alert">
                {authError}
              </p>
            )}
            <button type="submit" className="btn-primary">
              Open Dashboard
            </button>
          </form>
        </div>
      </main>
    );
  }

  const activeStep = selectedDetail ? stepIndexForStatus(selectedDetail.status) : 0;

  return (
    <div className="dashboard">
      <header className="topbar">
        <div>
          <h1>FraudSOS Operations Console</h1>
          <p className="muted">Multimodal WhatsApp intake review, transcripts &amp; draft PDFs</p>
        </div>
        <div className="topbar-actions">
          <button type="button" className="btn-secondary" onClick={refreshDashboard}>
            Refresh
          </button>
          <button type="button" className="btn-secondary" onClick={handleLogout}>
            Sign out
          </button>
        </div>
      </header>

      <nav className="main-nav" aria-label="Dashboard sections">
        <button
          type="button"
          className={view === 'complaints' ? 'nav-btn active' : 'nav-btn'}
          aria-current={view === 'complaints' ? 'page' : undefined}
          onClick={() => setView('complaints')}
        >
          Complaints
        </button>
        <button
          type="button"
          className={view === 'users' ? 'nav-btn active' : 'nav-btn'}
          aria-current={view === 'users' ? 'page' : undefined}
          onClick={() => {
            setLoadingUsers(true);
            setView('users');
          }}
        >
          Users &amp; Sessions
        </button>
        <button
          type="button"
          className={view === 'system' ? 'nav-btn active' : 'nav-btn'}
          aria-current={view === 'system' ? 'page' : undefined}
          onClick={() => setView('system')}
        >
          AI &amp; System Status
        </button>
      </nav>

      <div className="disclaimer-banner" role="note">
        <strong>Draft Disclaimer:</strong> FraudSOS prepares internal complaint drafts only — not
        official NCRP acknowledgement numbers, FIRs, bank freezes, or fund recovery claims.
        Report suspected financial fraud immediately via <strong>1930</strong> or{' '}
        <strong>https://cybercrime.gov.in</strong>.
      </div>

      <section className="kpi-grid" aria-label="Dashboard summary">
        <div className="kpi-card">
          <span className="muted">Total Complaints</span>
          <strong>{pagination.total}</strong>
        </div>
        <div className="kpi-card">
          <span className="muted">Collecting (page)</span>
          <strong>{summaryCounts.collecting}</strong>
        </div>
        <div className="kpi-card">
          <span className="muted">Awaiting Confirmation</span>
          <strong>{summaryCounts.awaiting}</strong>
        </div>
        <div className="kpi-card">
          <span className="muted">Finalized / PDF Ready</span>
          <strong>{summaryCounts.finalized}</strong>
        </div>
      </section>

      {aiStatus && (!aiStatus.configured || aiStatus.degraded) && (
        <div className="warning-banner" role="alert">
          Groq AI is currently degraded (<code>{aiStatus.lastErrorCode || 'MISSING_API_KEY'}</code>
          ). Drafts are preserved safely in MongoDB. Check <code>GROQ_API_KEY</code> and model
          IDs in <code>backend/.env</code>.
        </div>
      )}

      {view === 'complaints' && (
        <div className="layout-grid">
          <section className="panel">
            <div className="panel-header">
              <h2 id="complaints-table-caption">Complaints ({filteredComplaints.length})</h2>
              <div className="filter-row">
                <label htmlFor="search-input" className="sr-only">
                  Search complaints
                </label>
                <input
                  id="search-input"
                  type="search"
                  placeholder="Search ref, phone, UTR..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <label htmlFor="status-filter" className="sr-only">
                  Filter by status
                </label>
                <select
                  id="status-filter"
                  value={statusFilter}
                  onChange={(e) => {
                    setPage(1);
                    setStatusFilter(e.target.value);
                  }}
                >
                  {STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {listError && (
              <p className="error-text" role="alert">
                {listError}
              </p>
            )}

            {loadingList ? (
              <p className="muted pad">Loading complaints…</p>
            ) : filteredComplaints.length === 0 ? (
              <p className="muted pad">No complaints match your filter.</p>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-labelledby="complaints-table-caption"
                className="table-wrapper"
              >
                <table className="complaints-table">
                  <thead>
                    <tr>
                      <th scope="col">Reference</th>
                      <th scope="col">Status</th>
                      <th scope="col">Amount</th>
                      <th scope="col">Category</th>
                      <th scope="col">Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredComplaints.map((c) => (
                      <tr
                        key={c._id}
                        className={selectedId === c._id ? 'selected-row' : ''}
                        onClick={() => openComplaintDetail(c._id)}
                      >
                        <th scope="row">
                          <button
                            type="button"
                            className="row-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              openComplaintDetail(c._id);
                            }}
                          >
                            {c.complaintRef}
                          </button>
                        </th>
                        <td>
                          <span className={`badge badge-${String(c.status).toLowerCase()}`}>
                            {c.status}
                          </span>
                        </td>
                        <td>{formatAmount(c.transaction)}</td>
                        <td>{c.category || 'unknown'}</td>
                        <td>{formatDate(c.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {pagination.totalPages > 1 && (
              <div className="pager">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="muted">
                  Page {pagination.page} of {pagination.totalPages}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={page >= pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </section>

          <section className="panel detail-panel" aria-live="polite">
            <h2>Complaint Detail</h2>
            {!selectedId ? (
              <p className="muted pad">
                Select a complaint to inspect reviewed details, evidence, WhatsApp transcript, edit
                draft fields, or download the draft PDF.
              </p>
            ) : loadingDetail ? (
              <p className="muted pad">Loading details…</p>
            ) : !selectedDetail ? (
              <p className="error-text pad">Unable to display complaint.</p>
            ) : (
              <div className="detail-body">
                <div className="detail-top">
                  <div>
                    <h3>{selectedDetail.complaintRef}</h3>
                    <p className="muted">
                      Rev {selectedDetail.confirmedRevision || selectedDetail.draftRevision || 1} •{' '}
                      Language: {selectedDetail.preferredLanguage || 'en'}
                    </p>
                  </div>
                  <button type="button" className="btn-primary" onClick={handleDownloadPdf}>
                    Download Draft PDF
                  </button>
                </div>

                {actionMessage && <p className="info-text">{actionMessage}</p>}
                {actionError && (
                  <p className="error-text" role="alert">
                    {actionError}
                  </p>
                )}

                <ol className="progress-steps" aria-label="Complaint progress">
                  {PROGRESS_STEPS.map((step, idx) => (
                    <li key={step} className={idx <= activeStep ? 'done' : ''}>
                      {step.replace(/_/g, ' ')}
                    </li>
                  ))}
                </ol>

                <div role="tablist" aria-label="Complaint detail sections" className="tablist">
                  {DETAIL_TABS.map((t) => (
                    <button
                      key={t.id}
                      id={`tab-${t.id}`}
                      type="button"
                      role="tab"
                      aria-selected={detailTab === t.id}
                      className="tab-btn"
                      onClick={() => setDetailTab(t.id)}
                    >
                      {t.label}
                      {t.id === 'evidence' ? ` (${selectedEvidence.length})` : ''}
                      {t.id === 'transcript' ? ` (${selectedMessages.length})` : ''}
                    </button>
                  ))}
                </div>

                <div
                  role="tabpanel"
                  aria-labelledby={`tab-${detailTab}`}
                  className="tabpanel-inner"
                >
                  {detailTab === 'overview' && (
                    <div className="stack">
                      <dl className="kv-grid">
                        <div>
                          <dt>Complainant name</dt>
                          <dd>{selectedDetail.victimDetails?.name || 'Not provided'}</dd>
                        </div>
                        <div>
                          <dt>Mobile number</dt>
                          <dd>{selectedDetail.victimDetails?.contactPhone || selectedDetail.userPhone}</dd>
                        </div>
                        <div>
                          <dt>Bank / Wallet / Merchant name</dt>
                          <dd>{selectedDetail.transaction?.bankName || 'Not provided'}</dd>
                        </div>
                        <div>
                          <dt>Payment method</dt>
                          <dd>{selectedDetail.transaction?.paymentMethod || 'Not provided'}</dd>
                        </div>
                        <div>
                          <dt>Transaction ID / UTR number</dt>
                          <dd>
                            {selectedDetail.transaction?.utrNumber ||
                              selectedDetail.transaction?.transactionId ||
                              'Not provided'}
                          </dd>
                        </div>
                        <div>
                          <dt>Amount debited</dt>
                          <dd>{formatAmount(selectedDetail.transaction)}</dd>
                        </div>
                        <div>
                          <dt>Transaction date and time</dt>
                          <dd>{selectedDetail.transaction?.transactionDateTime || 'Not provided'}</dd>
                        </div>
                        <div>
                          <dt>Fraud type</dt>
                          <dd>{selectedDetail.category || 'Not provided'}</dd>
                        </div>
                        <div>
                          <dt>State / District</dt>
                          <dd>{selectedDetail.victimDetails?.state || 'Not provided'}</dd>
                        </div>
                      </dl>

                      <div className="sub-section">
                        <h4>Incident description</h4>
                        <p>{selectedDetail.incidentDescription || 'Not provided'}</p>
                      </div>
                    </div>
                  )}

                  {detailTab === 'evidence' && (
                    <div className="stack">
                      {selectedEvidence.length === 0 ? (
                        <p className="muted">No evidence records attached yet.</p>
                      ) : (
                        <ul className="evidence-list">
                          {selectedEvidence.map((ev) => (
                            <li key={ev.evidenceId}>
                              <div className="ev-head">
                                <strong>{ev.evidenceId}</strong>
                                <span className="muted">
                                  {ev.type} • {ev.provenance} • {ev.extractionStatus}
                                  {ev.uncertain ? ' • UNCERTAIN' : ''}
                                </span>
                              </div>
                              {ev.excerpt && <p className="ev-excerpt">{ev.excerpt}</p>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {detailTab === 'transcript' && (
                    <div className="stack">
                      {selectedMessages.length === 0 ? (
                        <p className="muted">No messages found for this user.</p>
                      ) : (
                        <ul className="transcript-list">
                          {selectedMessages.map((msg) => (
                            <li
                              key={msg._id}
                              className={`msg-bubble ${msg.direction === 'INBOUND' ? 'inbound' : 'outbound'}`}
                            >
                              <div className="msg-meta">
                                <strong>{msg.direction === 'INBOUND' ? 'User' : 'FraudSOS'}</strong>
                                <span>
                                  {msg.messageType || 'text'} •{' '}
                                  {msg.extractionStatus || msg.deliveryStatus} •{' '}
                                  {formatDate(msg.messageTimestamp || msg.createdAt)}
                                </span>
                              </div>
                              <p className="ev-excerpt">
                                {msg.originalTranscript || msg.text || '[empty]'}
                              </p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {detailTab === 'edit' && (
                    <form onSubmit={handleSaveEdit} className="edit-form">
                      {isFinalized(selectedDetail.status) && (
                        <div className="warning-banner">
                          This complaint is finalized (<strong>{selectedDetail.status}</strong>) and
                          cannot be modified.
                        </div>
                      )}
                      <fieldset
                        disabled={isFinalized(selectedDetail.status) || savingEdit}
                        className="form-grid"
                      >
                        <label>
                          Complainant name
                          <input
                            value={editForm.victimName}
                            onChange={(e) => setEditForm({ ...editForm, victimName: e.target.value })}
                          />
                        </label>
                        <label>
                          Mobile number
                          <input
                            value={editForm.contactPhone}
                            onChange={(e) => setEditForm({ ...editForm, contactPhone: e.target.value })}
                          />
                        </label>
                        <label>
                          Bank / Wallet / Merchant name
                          <input
                            value={editForm.bankName}
                            onChange={(e) => setEditForm({ ...editForm, bankName: e.target.value })}
                          />
                        </label>
                        <label>
                          Payment method
                          <input
                            placeholder="UPI, Card, IMPS, NetBanking..."
                            value={editForm.paymentMethod}
                            onChange={(e) =>
                              setEditForm({ ...editForm, paymentMethod: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          Transaction ID / UTR number
                          <input
                            value={editForm.reference}
                            onChange={(e) => setEditForm({ ...editForm, reference: e.target.value })}
                          />
                        </label>
                        <label>
                          Amount debited (₹)
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editForm.amountRupees}
                            onChange={(e) =>
                              setEditForm({ ...editForm, amountRupees: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          Transaction date and time
                          <input
                            placeholder="29/12/2026, 10:30 AM"
                            value={editForm.transactionDateTime}
                            onChange={(e) =>
                              setEditForm({ ...editForm, transactionDateTime: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          Fraud type
                          <input
                            placeholder="Fake payment link"
                            list="fraud-type-suggestions"
                            value={editForm.category}
                            onChange={(e) => setEditForm({ ...editForm, category: e.target.value })}
                          />
                          <datalist id="fraud-type-suggestions">
                            {CATEGORY_OPTIONS.map((cat) => (
                              <option key={cat} value={cat} />
                            ))}
                          </datalist>
                        </label>
                        <label className="full-width">
                          State / District
                          <input
                            placeholder="Andhra Pradesh / Chittoor"
                            value={editForm.victimLocation}
                            onChange={(e) =>
                              setEditForm({ ...editForm, victimLocation: e.target.value })
                            }
                          />
                        </label>
                        <label className="full-width">
                          Incident description
                          <textarea
                            rows={3}
                            value={editForm.incidentDescription}
                            onChange={(e) =>
                              setEditForm({ ...editForm, incidentDescription: e.target.value })
                            }
                          />
                        </label>
                      </fieldset>
                      {!isFinalized(selectedDetail.status) && (
                        <div>
                          <button type="submit" className="btn-primary" disabled={savingEdit}>
                            {savingEdit ? 'Saving…' : 'Save Draft Changes'}
                          </button>
                        </div>
                      )}
                    </form>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {view === 'users' && (
        <div className="layout-grid">
          <section className="panel">
            <h2 id="users-table-caption">Users ({usersPagination.total})</h2>
            {loadingUsers ? (
              <p className="muted pad">Loading users…</p>
            ) : users.length === 0 ? (
              <p className="muted pad">No users recorded yet.</p>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-labelledby="users-table-caption"
                className="table-wrapper"
              >
                <table className="complaints-table">
                  <thead>
                    <tr>
                      <th scope="col">Phone</th>
                      <th scope="col">Name</th>
                      <th scope="col">Language</th>
                      <th scope="col">Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => (
                      <tr
                        key={u._id}
                        className={selectedUserPhone === u._id ? 'selected-row' : ''}
                        onClick={() => openUserDetail(u._id)}
                      >
                        <th scope="row">
                          <button
                            type="button"
                            className="row-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              openUserDetail(u._id);
                            }}
                          >
                            {u._id}
                          </button>
                        </th>
                        <td>{u.name || '—'}</td>
                        <td>{u.preferredLanguage || 'unset'}</td>
                        <td>{formatDate(u.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {usersPagination.totalPages > 1 && (
              <div className="pager">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={usersPage <= 1}
                  onClick={() => setUsersPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="muted">
                  Page {usersPagination.page} of {usersPagination.totalPages}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={usersPage >= usersPagination.totalPages}
                  onClick={() => setUsersPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </section>

          <section className="panel">
            <h2>Session &amp; History</h2>
            {!selectedUserPhone ? (
              <p className="muted pad">Select a user to inspect session state and history.</p>
            ) : loadingUserDetail ? (
              <p className="muted pad">Loading user session…</p>
            ) : (
              <div className="stack pad">
                <dl className="kv-grid">
                  <div>
                    <dt>Phone</dt>
                    <dd>{selectedUserPhone}</dd>
                  </div>
                  <div>
                    <dt>Session State</dt>
                    <dd>{selectedUserSession?.currentState || 'No active session'}</dd>
                  </div>
                  <div>
                    <dt>Queued Evidence</dt>
                    <dd>{selectedUserSession?.queuedEvidence?.length || 0}</dd>
                  </div>
                  <div>
                    <dt>Awaiting Revision</dt>
                    <dd>{selectedUserSession?.awaitingRevision ?? '—'}</dd>
                  </div>
                </dl>

                <div className="sub-section">
                  <h4>Complaints ({selectedUserComplaints.length})</h4>
                  {selectedUserComplaints.length === 0 ? (
                    <p className="muted">None</p>
                  ) : (
                    <ul className="evidence-list">
                      {selectedUserComplaints.map((c) => (
                        <li key={c._id}>
                          <div className="ev-head">
                            <button
                              type="button"
                              className="row-link"
                              onClick={() => openComplaintDetail(c._id)}
                            >
                              {c.complaintRef}
                            </button>
                            <span className={`badge badge-${String(c.status).toLowerCase()}`}>
                              {c.status}
                            </span>
                          </div>
                          <p className="muted">
                            {formatAmount(c.transaction)} • {c.category || 'unknown'}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="sub-section">
                  <h4>Recent Messages ({selectedUserMessages.length})</h4>
                  <ul className="transcript-list">
                    {selectedUserMessages.slice(-10).map((msg) => (
                      <li
                        key={msg._id}
                        className={`msg-bubble ${msg.direction === 'INBOUND' ? 'inbound' : 'outbound'}`}
                      >
                        <div className="msg-meta">
                          <strong>{msg.direction === 'INBOUND' ? 'User' : 'FraudSOS'}</strong>
                          <span>{formatDate(msg.messageTimestamp || msg.createdAt)}</span>
                        </div>
                        <p className="ev-excerpt">
                          {msg.originalTranscript || msg.text || '[empty]'}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {view === 'system' && (
        <section className="panel stack">
          <h2>AI &amp; Service Diagnostics</h2>
          <div className="status-strip">
            <div className="status-pill">
              <span className={`dot ${readiness?.checks?.database === 'up' ? 'up' : 'down'}`} />
              Database: <strong>{readiness?.checks?.database || 'unknown'}</strong>
            </div>
            <div className="status-pill">
              <span className={`dot ${waStatus?.ready ? 'up' : 'warn'}`} />
              WhatsApp: <strong>{waStatus?.ready ? 'ready' : 'not ready'}</strong> (allowlist:{' '}
              {waStatus?.allowlistCount ?? 0})
            </div>
            <div className="status-pill">
              <span
                className={`dot ${aiStatus?.configured && !aiStatus?.degraded ? 'up' : 'warn'}`}
              />
              Groq AI:{' '}
              <strong>
                {!aiStatus?.configured
                  ? 'unconfigured'
                  : aiStatus?.degraded
                    ? `degraded (${aiStatus.lastErrorCode})`
                    : 'healthy'}
              </strong>
            </div>
          </div>

          <div className="sub-section">
            <h4>Configured Groq Models</h4>
            <dl className="kv-grid">
              <div>
                <dt>OCR (Vision)</dt>
                <dd>
                  <code>{aiStatus?.models?.ocr || '—'}</code>
                </dd>
              </div>
              <div>
                <dt>Speech-to-Text</dt>
                <dd>
                  <code>{aiStatus?.models?.stt || '—'}</code>
                </dd>
              </div>
              <div>
                <dt>Intake Agent</dt>
                <dd>
                  <code>{aiStatus?.models?.agent || '—'}</code>
                </dd>
              </div>
              <div>
                <dt>Fallback Model</dt>
                <dd>
                  <code>{aiStatus?.models?.fallback || 'disabled'}</code>
                </dd>
              </div>
            </dl>
          </div>

          {aiStatus?.modelVerification && (
            <div className="sub-section">
              <h4>Startup Model Verification</h4>
              {aiStatus.modelVerification.ok ? (
                <pre className="json-box">
                  {JSON.stringify(aiStatus.modelVerification.models, null, 2)}
                </pre>
              ) : (
                <div className="warning-banner">
                  Verification failed (<code>{aiStatus.modelVerification.reason}</code>):{' '}
                  {aiStatus.modelVerification.error}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
