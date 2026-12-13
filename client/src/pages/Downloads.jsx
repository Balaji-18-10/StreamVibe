import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Download,
  Search,
  Filter,
  RefreshCw,
  AlertCircle,
  FileVideo,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  CheckCircle2,
  Calendar,
  X,
  Laptop,
  Smartphone,
  Trash2,
} from 'lucide-react';
import Button from '../components/ui/Button.jsx';
import ErrorState from '../components/ui/ErrorState.jsx';
import SubscriptionQuotaDashboard from '../components/downloads/SubscriptionQuotaDashboard.jsx';
import DownloadCard from '../components/downloads/DownloadCard.jsx';
import { downloadService } from '../services/index.js';
import { useAuthStore } from '../store/authStore.js';

export default function Downloads() {
  const navigate = useNavigate();
  const { isAuthenticated, isLoading: isAuthLoading } = useAuthStore();

  // Authentication Guard
  useEffect(() => {
    if (!isAuthLoading && !isAuthenticated) {
      navigate('/login?redirect=/downloads');
    }
  }, [isAuthenticated, isAuthLoading, navigate]);

  // ─── State Management ──────────────────────────────────────────
  const [activeTab, setActiveTab] = useState('history'); // 'history' | 'devices'
  const [quota, setQuota] = useState(null);
  const [entitlement, setEntitlement] = useState(null);
  const [isQuotaLoading, setIsQuotaLoading] = useState(true);

  const [downloads, setDownloads] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 15, totalPages: 1, total: 0 });
  const [isHistoryLoading, setIsHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState(null);

  // Registered Devices State
  const [devices, setDevices] = useState([]);
  const [isDevicesLoading, setIsDevicesLoading] = useState(false);
  const [deviceRevokingId, setDeviceRevokingId] = useState(null);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateRange, setDateRange] = useState('all'); // all | today | week | month

  // Action status tracker
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [feedbackMessage, setFeedbackMessage] = useState(null);

  // Polling ref
  const pollTimerRef = useRef(null);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 350);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // ─── Fetch Quota & Entitlement ─────────────────────────────────
  const fetchQuota = useCallback(async () => {
    if (!isAuthenticated) return;
    setIsQuotaLoading(true);
    try {
      const [quotaRes, entitleRes] = await Promise.all([
        downloadService.getQuota(),
        downloadService.getEntitlement(),
      ]);
      if (quotaRes.data?.success) setQuota(quotaRes.data.data);
      if (entitleRes.data?.success) setEntitlement(entitleRes.data.data);
    } catch (err) {
      console.warn('Failed to fetch download quota:', err.message);
    } finally {
      setIsQuotaLoading(false);
    }
  }, [isAuthenticated]);

  // ─── Fetch Registered Devices ──────────────────────────────────
  const fetchDevices = useCallback(async () => {
    if (!isAuthenticated) return;
    setIsDevicesLoading(true);
    try {
      const res = await downloadService.getDevices();
      if (res.data?.success) {
        setDevices(res.data.data || []);
      }
    } catch (err) {
      console.warn('Failed to load registered devices:', err.message);
    } finally {
      setIsDevicesLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (activeTab === 'devices') {
      fetchDevices();
    }
  }, [activeTab, fetchDevices]);

  // ─── Revoke Registered Device ──────────────────────────────────
  const handleRevokeDevice = async (deviceId) => {
    if (!window.confirm('Are you sure you want to revoke this device? In-flight downloads on this device will be stopped.')) {
      return;
    }
    setDeviceRevokingId(deviceId);
    try {
      const res = await downloadService.revokeDevice(deviceId);
      if (res.data?.success) {
        setFeedbackMessage({
          type: 'info',
          text: 'Device revoked successfully. In-flight downloads on this device have been cancelled.',
        });
        await fetchDevices();
        fetchHistory(pagination.page);
        fetchQuota();
      }
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.response?.data?.message || err.message || 'Failed to revoke device',
      });
    } finally {
      setDeviceRevokingId(null);
    }
  };

  // ─── Fetch Download History ────────────────────────────────────
  const fetchHistory = useCallback(
    async (page = 1) => {
      if (!isAuthenticated) return;
      setIsHistoryLoading(true);
      setHistoryError(null);

      try {
        const params = {
          page,
          limit: 15,
        };

        if (statusFilter !== 'all') {
          params.status = statusFilter;
        }

        if (debouncedSearch) {
          params.search = debouncedSearch;
        }

        // Date calculation
        if (dateRange === 'today') {
          const startOfToday = new Date();
          startOfToday.setHours(0, 0, 0, 0);
          params.startDate = startOfToday.toISOString();
        } else if (dateRange === 'week') {
          const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
          params.startDate = sevenDaysAgo.toISOString();
        } else if (dateRange === 'month') {
          const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
          params.startDate = thirtyDaysAgo.toISOString();
        }

        const res = await downloadService.getHistory(params);
        if (res.data?.success) {
          setDownloads(res.data.data.downloads || []);
          setPagination(
            res.data.data.pagination || { page: 1, limit: 15, totalPages: 1, total: 0 }
          );
        }
      } catch (err) {
        setHistoryError(err.response?.data?.message || err.message || 'Failed to load downloads');
      } finally {
        setIsHistoryLoading(false);
      }
    },
    [isAuthenticated, statusFilter, debouncedSearch, dateRange]
  );

  // Initial load & live subscription update sync
  useEffect(() => {
    fetchQuota();
    const onSubUpdated = () => fetchQuota();
    window.addEventListener('streamvibe:subscription-updated', onSubUpdated);
    return () => window.removeEventListener('streamvibe:subscription-updated', onSubUpdated);
  }, [fetchQuota]);

  useEffect(() => {
    fetchHistory(1);
  }, [fetchHistory]);

  // ─── Controlled Polling for In-Flight Downloads ────────────────
  useEffect(() => {
    const hasActiveDownloads = downloads.some(
      (d) => d.status === 'pending' || d.status === 'processing'
    );

    if (hasActiveDownloads) {
      // Poll every 5s while downloads are processing
      pollTimerRef.current = setTimeout(async () => {
        try {
          const res = await downloadService.getHistory({
            page: pagination.page,
            limit: pagination.limit,
            status: statusFilter !== 'all' ? statusFilter : undefined,
            search: debouncedSearch || undefined,
          });
          if (res.data?.success) {
            setDownloads(res.data.data.downloads || []);
          }
        } catch {
          // Ignore polling errors
        }
      }, 5000);
    }

    return () => {
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
      }
    };
  }, [downloads, pagination.page, pagination.limit, statusFilter, debouncedSearch]);

  // ─── Download Action Handlers ──────────────────────────────────
  const handleDownloadFile = async (downloadRecord) => {
    setActionLoadingId(downloadRecord._id);
    setFeedbackMessage(null);

    try {
      // 1. Fetch file as blob through authenticated streaming endpoint with secure headers
      const fileUrl = downloadService.getFileUrl(downloadRecord._id);
      const token = localStorage.getItem('accessToken');
      const sessionToken = downloadRecord.sessionToken;

      const response = await fetch(fileUrl, {
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(sessionToken ? { 'X-Download-Token': sessionToken } : {}),
        },
      });

      if (!response.ok) {
        const errJson = await response.json().catch(() => null);
        throw new Error(errJson?.message || `Download failed with HTTP ${response.status}`);
      }

      // Extract filename from header or fallback
      const disposition = response.headers.get('content-disposition') || '';
      let filename = 'video.mp4';
      const filenameMatch = disposition.match(/filename="?([^"]+)"?/);
      if (filenameMatch && filenameMatch[1]) {
        filename = filenameMatch[1];
      } else if (downloadRecord.video?.title) {
        filename = `${downloadRecord.video.title.replace(/[^a-zA-Z0-9_\-. ]/g, '').trim()}.mp4`;
      }

      let downloadedBytes = 0;
      let savedDirectly = false;

      // Large file optimization: Use File System Access API streaming where supported
      // Streams chunks directly to disk with zero heap memory buffering
      if (typeof window.showSaveFilePicker === 'function' && response.body) {
        try {
          const fileHandle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [
              {
                description: 'Video file',
                accept: { 'video/mp4': ['.mp4'], 'video/*': ['.mp4', '.webm', '.mkv'] },
              },
            ],
          });
          const writableStream = await fileHandle.createWritable();
          const reader = response.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            downloadedBytes += value.length;
            await writableStream.write(value);
          }
          await writableStream.close();
          savedDirectly = true;
        } catch (pickerErr) {
          if (pickerErr.name === 'AbortError') {
            // User cancelled save dialog — abort cleanly without completing
            return;
          }
          // If file picker failed due to permissions or environment, proceed to fallback
        }
      }

      if (!savedDirectly) {
        // Fallback for browsers without File System Access API (Safari, Firefox, non-secure context)
        const blob = await response.blob();
        downloadedBytes = blob.size || 0;
        const blobUrl = window.URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(blobUrl);
      }

      // 2. Mark completed if not already completed
      if (downloadRecord.status !== 'completed') {
        await downloadService.completeDownload(downloadRecord._id, {
          fileSize: downloadedBytes,
        });
      }

      setFeedbackMessage({
        type: 'success',
        text: `"${filename}" saved successfully!`,
      });

      // Refresh records and quota
      fetchHistory(pagination.page);
      fetchQuota();
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.message || 'Failed to download video file',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleCancelDownload = async (downloadRecord) => {
    setActionLoadingId(downloadRecord._id);
    try {
      await downloadService.cancelDownload(downloadRecord._id, 'Cancelled by user from Downloads page');
      setFeedbackMessage({
        type: 'info',
        text: 'Download cancelled and quota reservation released.',
      });
      fetchHistory(pagination.page);
      fetchQuota();
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.response?.data?.message || err.message || 'Failed to cancel download',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleRetryDownload = async (downloadRecord) => {
    if (!downloadRecord.video?._id) return;
    setActionLoadingId(downloadRecord._id);
    try {
      const res = await downloadService.requestDownload(downloadRecord.video._id);
      if (res.data?.success) {
        setFeedbackMessage({
          type: 'success',
          text: 'Download request re-authorized! Starting file stream...',
        });
        fetchHistory(1);
        fetchQuota();

        // If returned download object, trigger download directly
        if (res.data.data?.downloadId) {
          handleDownloadFile({
            _id: res.data.data.downloadId,
            video: downloadRecord.video,
            status: res.data.data.status,
          });
        }
      }
    } catch (err) {
      setFeedbackMessage({
        type: 'error',
        text: err.response?.data?.message || err.message || 'Failed to re-authorize download',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 md:py-8 animate-fade-in">
      {/* ─── Breadcrumb & Title ────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-extrabold text-sv-text tracking-tight flex items-center gap-3">
            <span>Downloads</span>
            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#FF3038]/10 text-[#FF3038] border border-[#FF3038]/20">
              Offline Library
            </span>
          </h1>
          <p className="text-sm text-sv-text-muted mt-1">
            Manage your saved video downloads and daily subscription allowance
          </p>
        </div>

        <Link
          to="/"
          className="self-start sm:self-auto text-xs font-semibold text-sv-text-secondary hover:text-sv-text bg-sv-subtle hover:bg-sv-subtle-hover px-4 py-2 rounded-xl border border-sv-border transition-all cursor-pointer"
        >
          Explore More Videos
        </Link>
      </div>

      {/* ─── Feedback Banner ───────────────────────────────────────── */}
      {feedbackMessage && (
        <div
          className={`mb-6 p-4 rounded-2xl border flex items-center justify-between gap-3 text-sm animate-fade-in ${
            feedbackMessage.type === 'error'
              ? 'bg-sv-danger-muted border-rose-500/40 text-sv-danger'
              : feedbackMessage.type === 'success'
              ? 'bg-sv-success-muted border-emerald-500/40 text-sv-success'
              : 'bg-blue-500/10 border-blue-500/40 text-blue-500'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {feedbackMessage.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 text-sv-danger" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-sv-success" />
            )}
            <span className="truncate">{feedbackMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="p-1 hover:bg-sv-subtle rounded-lg text-sv-text-muted hover:text-sv-text transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ─── Quota Dashboard ───────────────────────────────────────── */}
      <SubscriptionQuotaDashboard
        quota={quota}
        entitlement={entitlement}
        isLoading={isQuotaLoading}
        onRefresh={fetchQuota}
      />

      {/* ─── Navigation Tabs ────────────────────────────────────────── */}
      <div className="flex items-center gap-2 mb-6 border-b border-sv-border pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
            activeTab === 'history'
              ? 'bg-[#FF3038] text-white shadow-lg shadow-[#FF3038]/20'
              : 'text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle'
          }`}
        >
          <FileVideo className="w-4 h-4" />
          <span>Downloaded Videos</span>
          {pagination.total > 0 && (
            <span className={`ml-1 text-[11px] px-1.5 py-0.5 rounded-full font-bold ${
              activeTab === 'history' ? 'bg-black/25 text-white' : 'bg-sv-subtle-hover text-sv-text-secondary'
            }`}>
              {pagination.total}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('devices');
            fetchDevices();
          }}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
            activeTab === 'devices'
              ? 'bg-[#FF3038] text-white shadow-lg shadow-[#FF3038]/20'
              : 'text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle'
          }`}
        >
          <Laptop className="w-4 h-4" />
          <span>Registered Devices</span>
          {devices.length > 0 && (
            <span className={`ml-1 text-[11px] px-1.5 py-0.5 rounded-full font-bold ${
              activeTab === 'devices' ? 'bg-black/25 text-white' : 'bg-sv-subtle-hover text-sv-text-secondary'
            }`}>
              {devices.filter((d) => d.isActive).length}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'devices' ? (
        /* ─── Registered Devices Section ──────────────────────────── */
        <div className="space-y-4">
          <div className="bg-sv-card border border-sv-border rounded-2xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-sv-text flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-sv-success" />
                <span>Authorized Download Devices</span>
              </h2>
              <p className="text-xs text-sv-text-muted mt-1">
                StreamVibe protects your offline content by binding authorized downloads to verified devices.
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={RefreshCw}
              onClick={fetchDevices}
              disabled={isDevicesLoading}
              className="rounded-xl text-sv-text-muted hover:text-sv-text shrink-0"
            >
              Refresh
            </Button>
          </div>

          {isDevicesLoading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="bg-sv-card border border-sv-border rounded-2xl p-4 animate-pulse h-20" />
              ))}
            </div>
          ) : devices.length === 0 ? (
            <div className="bg-sv-card border border-sv-border rounded-2xl p-10 text-center">
              <div className="w-14 h-14 rounded-2xl bg-sv-subtle border border-sv-border flex items-center justify-center text-sv-text-muted mx-auto mb-3">
                <Laptop className="w-7 h-7" />
              </div>
              <h3 className="text-base font-bold text-sv-text mb-1">No Devices Registered Yet</h3>
              <p className="text-xs text-sv-text-muted max-w-sm mx-auto">
                Devices are registered automatically when you initiate video downloads from this browser or device.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {devices.map((device) => {
                const isMobile = device.deviceType === 'mobile' || device.deviceType === 'tablet';
                const DeviceIcon = isMobile ? Smartphone : Laptop;
                return (
                  <div
                    key={device._id || device.deviceId}
                    className="bg-sv-card border border-sv-border rounded-2xl p-4 flex items-center justify-between gap-3 hover:border-sv-border-hover transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-11 h-11 rounded-xl bg-sv-subtle border border-sv-border flex items-center justify-center shrink-0 text-sv-text-secondary">
                        <DeviceIcon className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="text-sm font-semibold text-sv-text truncate">
                            {device.deviceName || 'Personal Device'}
                          </h4>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                              device.isActive
                                ? 'bg-sv-success-muted text-sv-success border border-emerald-500/25'
                                : 'bg-sv-subtle text-sv-text-muted border border-sv-border'
                            }`}
                          >
                            {device.isActive ? 'Active' : 'Revoked'}
                          </span>
                        </div>
                        <p className="text-xs text-sv-text-muted truncate mt-0.5">
                          {device.browser || 'Browser'} • {device.operatingSystem || 'OS'}
                        </p>
                        <p className="text-[11px] text-sv-text-subtle mt-1">
                          Last active: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : 'Recently'}
                        </p>
                      </div>
                    </div>

                    {device.isActive ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={Trash2}
                        onClick={() => handleRevokeDevice(device.deviceId)}
                        disabled={deviceRevokingId === device.deviceId}
                        className="rounded-xl text-sv-danger hover:bg-sv-danger-muted text-xs shrink-0"
                        title="Revoke device download authorization"
                      >
                        {deviceRevokingId === device.deviceId ? 'Revoking...' : 'Revoke'}
                      </Button>
                    ) : (
                      <span className="text-[11px] text-sv-text-subtle italic shrink-0 px-2">
                        Revoked
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* ─── Download History Section ────────────────────────────── */
        <>
          {/* ─── Filters & Search Controls ─────────────────────────────── */}
          <div className="bg-sv-card border border-sv-border rounded-2xl p-4 mb-6 flex flex-col md:flex-row gap-4 items-stretch md:items-center justify-between">
            {/* Search input */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-sv-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search downloads by video title..."
                className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] rounded-xl pl-10 pr-4 py-2 text-xs md:text-sm text-sv-text placeholder:text-sv-text-subtle focus:outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-sv-text-muted hover:text-sv-text p-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Filter selectors */}
            <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
              {/* Status selector */}
              <div className="flex items-center gap-1.5 bg-sv-input border border-sv-border rounded-xl px-3 py-1.5 shrink-0">
                <Filter className="w-3.5 h-3.5 text-sv-text-muted" />
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="bg-transparent text-xs text-sv-text-secondary font-medium focus:outline-none cursor-pointer"
                >
                  <option value="all" className="bg-sv-card text-sv-text">All Statuses</option>
                  <option value="completed" className="bg-sv-card text-sv-text">Completed</option>
                  <option value="pending" className="bg-sv-card text-sv-text">Pending</option>
                  <option value="processing" className="bg-sv-card text-sv-text">Processing</option>
                  <option value="failed" className="bg-sv-card text-sv-text">Failed</option>
                  <option value="interrupted" className="bg-sv-card text-sv-text">Interrupted</option>
                  <option value="cancelled" className="bg-sv-card text-sv-text">Cancelled</option>
                </select>
              </div>

              {/* Date range selector */}
              <div className="flex items-center gap-1.5 bg-sv-input border border-sv-border rounded-xl px-3 py-1.5 shrink-0">
                <Calendar className="w-3.5 h-3.5 text-sv-text-muted" />
                <select
                  value={dateRange}
                  onChange={(e) => setDateRange(e.target.value)}
                  className="bg-transparent text-xs text-sv-text-secondary font-medium focus:outline-none cursor-pointer"
                >
                  <option value="all" className="bg-sv-card text-sv-text">All Time</option>
                  <option value="today" className="bg-sv-card text-sv-text">Today</option>
                  <option value="week" className="bg-sv-card text-sv-text">Last 7 Days</option>
                  <option value="month" className="bg-sv-card text-sv-text">Last 30 Days</option>
                </select>
              </div>

              {/* Quick Refresh */}
              <Button
                variant="ghost"
                size="sm"
                leftIcon={RefreshCw}
                onClick={() => fetchHistory(pagination.page)}
                disabled={isHistoryLoading}
                className="rounded-xl text-sv-text-muted hover:text-sv-text shrink-0 px-2.5"
                title="Reload history"
              />
            </div>
          </div>

          {/* ─── Downloads List Content ─────────────────────────────────── */}
          {isHistoryLoading ? (
            <div className="space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="bg-sv-card border border-sv-border rounded-2xl p-4 animate-pulse flex items-center gap-4"
                >
                  <div className="w-32 aspect-video bg-sv-skeleton rounded-xl shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="w-2/3 h-4 bg-sv-skeleton rounded" />
                    <div className="w-1/3 h-3 bg-sv-subtle rounded" />
                    <div className="w-1/4 h-3 bg-sv-subtle rounded" />
                  </div>
                </div>
              ))}
            </div>
          ) : historyError ? (
            <ErrorState
              title="Could not load downloads"
              message={historyError}
              onRetry={() => fetchHistory(pagination.page)}
            />
          ) : downloads.length === 0 ? (
            <div className="bg-sv-card border border-sv-border rounded-2xl p-10 text-center my-6">
              <div className="w-16 h-16 rounded-2xl bg-[#FF3038]/10 border border-[#FF3038]/20 flex items-center justify-center text-[#FF3038] mx-auto mb-4">
                <Download className="w-8 h-8" />
              </div>
              <h3 className="text-lg font-bold text-sv-text mb-2">
                {debouncedSearch || statusFilter !== 'all' || dateRange !== 'all'
                  ? 'No downloads match your search filters'
                  : 'No videos downloaded yet'}
              </h3>
              <p className="text-xs md:text-sm text-sv-text-muted max-w-md mx-auto mb-6">
                {debouncedSearch || statusFilter !== 'all' || dateRange !== 'all'
                  ? 'Try adjusting your status filter, search query, or date range to find what you are looking for.'
                  : 'Save videos for offline watching using your daily subscription allowance. Downloaded videos will stay accessible here.'}
              </p>
              <div className="flex items-center justify-center gap-3">
                {debouncedSearch || statusFilter !== 'all' || dateRange !== 'all' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSearchQuery('');
                      setStatusFilter('all');
                      setDateRange('all');
                    }}
                    className="rounded-xl"
                  >
                    Clear Filters
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => navigate('/')}
                    className="rounded-xl"
                  >
                    Browse Videos to Download
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {downloads.map((item) => (
                <DownloadCard
                  key={item._id}
                  download={item}
                  onDownloadFile={handleDownloadFile}
                  onCancelDownload={handleCancelDownload}
                  onRetryDownload={handleRetryDownload}
                  actionLoadingId={actionLoadingId}
                />
              ))}

              {/* ─── Pagination Controls ─────────────────────────────────── */}
              {pagination.totalPages > 1 && (
                <div className="mt-8 pt-4 border-t border-sv-border flex items-center justify-between">
                  <span className="text-xs text-sv-text-muted">
                    Page {pagination.page} of {pagination.totalPages} ({pagination.total} total downloads)
                  </span>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={ChevronLeft}
                      disabled={!pagination.hasPrev || isHistoryLoading}
                      onClick={() => fetchHistory(pagination.page - 1)}
                      className="rounded-xl text-xs"
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      rightIcon={ChevronRight}
                      disabled={!pagination.hasNext || isHistoryLoading}
                      onClick={() => fetchHistory(pagination.page + 1)}
                      className="rounded-xl text-xs"
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
