import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  Monitor,
  Smartphone,
  Tablet,
  Globe,
  Clock,
  RefreshCw,
  LogOut,
  Trash2,
  AlertCircle,
  KeyRound,
  History,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Button from '../ui/Button.jsx';
import Badge from '../ui/Badge.jsx';
import Skeleton from '../ui/Skeleton.jsx';
import EmptyState from '../ui/EmptyState.jsx';
import ConfirmDialog from '../ui/ConfirmDialog.jsx';
import { authService } from '../../services/index.js';
import { useAuthStore } from '../../store/authStore.js';
import { formatTimeAgo } from '../../utils/formatters.js';
import {
  formatBrowserSummary,
  formatOsSummary,
  formatDeviceSummary,
  formatApproximateLocation,
  formatSecurityTimestamp,
  getLoginOutcomeMeta,
  formatAuthMethodLabel,
  getAnomalyLabels,
} from '../../utils/securityFormatters.js';

function DeviceTypeIcon({ type, className = 'w-5 h-5' }) {
  const normalized = String(type || '').toLowerCase();
  if (normalized === 'mobile') return <Smartphone className={className} />;
  if (normalized === 'tablet') return <Tablet className={className} />;
  return <Monitor className={className} />;
}

function SectionSkeleton({ rows = 2 }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading security records">
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="p-4 rounded-2xl bg-sv-surface-secondary/60 border border-sv-border/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3 flex-1">
            <Skeleton className="w-10 h-10 shrink-0" rounded="rounded-xl" />
            <div className="space-y-2 flex-1 max-w-md">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3 w-64 max-w-full" />
              <Skeleton className="h-3 w-40" />
            </div>
          </div>
          <Skeleton className="h-8 w-24 shrink-0" rounded="rounded-xl" />
        </div>
      ))}
    </div>
  );
}

function SectionErrorBanner({ message, onRetry }) {
  return (
    <div
      role="alert"
      className="p-4 rounded-2xl bg-red-500/10 border border-red-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
        <p className="text-xs text-red-700 dark:text-red-300 font-medium leading-relaxed">{message}</p>
      </div>
      {onRetry && (
        <Button variant="outline" size="xs" onClick={onRetry} className="shrink-0 self-start sm:self-auto">
          Retry
        </Button>
      )}
    </div>
  );
}

/**
 * Account Security Dashboard inside Settings -> Security tab.
 * Integrates Active Sessions, Trusted Devices, Login History, and read-only Security Preferences.
 */
export default function AccountSecurityPanel() {
  const navigate = useNavigate();
  const { user, clearLocalSession } = useAuthStore();

  const [sessionsState, setSessionsState] = useState({
    loading: true,
    error: '',
    items: [],
  });
  const [devicesState, setDevicesState] = useState({
    loading: true,
    error: '',
    items: [],
  });
  const [historyState, setHistoryState] = useState({
    loading: true,
    error: '',
    items: [],
    page: 1,
    pagination: null,
  });

  // Confirmation modal state
  const [confirmAction, setConfirmAction] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Trusted-device duration preference state
  const [savedTrustedDays, setSavedTrustedDays] = useState(() => user?.trustedDeviceDurationDays || 30);
  const [trustedDaysInput, setTrustedDaysInput] = useState(() => String(user?.trustedDeviceDurationDays || 30));
  const [maxTrustedDays, setMaxTrustedDays] = useState(90);
  const [savingTrustedDays, setSavingTrustedDays] = useState(false);

  const fetchSessions = useCallback(async () => {
    setSessionsState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const { data } = await authService.getSessions();
      const sessions = Array.isArray(data?.data?.sessions) ? data.data.sessions : [];
      setSessionsState({ loading: false, error: '', items: sessions });
    } catch (err) {
      setSessionsState((prev) => ({
        ...prev,
        loading: false,
        error: err.response?.data?.message || 'Unable to load active sessions right now.',
      }));
    }
  }, []);

  const fetchTrustedDevices = useCallback(async () => {
    setDevicesState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const { data } = await authService.getTrustedDevices();
      const devices = Array.isArray(data?.data?.devices) ? data.data.devices : [];
      const configuredDays = Number(data?.data?.trustedDeviceDurationDays);
      const maxAllowed = Number(data?.data?.maxTrustedDeviceDays);
      if (Number.isInteger(configuredDays) && configuredDays >= 1) {
        setSavedTrustedDays(configuredDays);
        setTrustedDaysInput(String(configuredDays));
      }
      if (Number.isInteger(maxAllowed) && maxAllowed >= 1) {
        setMaxTrustedDays(maxAllowed);
      }
      setDevicesState({ loading: false, error: '', items: devices });
    } catch (err) {
      setDevicesState((prev) => ({
        ...prev,
        loading: false,
        error: err.response?.data?.message || 'Unable to load trusted devices right now.',
      }));
    }
  }, []);

  const fetchLoginHistory = useCallback(async (page = 1) => {
    setHistoryState((prev) => ({ ...prev, loading: true, error: '', page }));
    try {
      const { data } = await authService.getLoginHistory({ page, limit: 8 });
      const history = Array.isArray(data?.data?.history) ? data.data.history : [];
      const pagination = data?.data?.pagination || null;
      setHistoryState({
        loading: false,
        error: '',
        items: history,
        page,
        pagination,
      });
    } catch (err) {
      setHistoryState((prev) => ({
        ...prev,
        loading: false,
        error: err.response?.data?.message || 'Unable to load recent login history right now.',
      }));
    }
  }, []);

  const handleRefreshAll = useCallback(() => {
    fetchSessions();
    fetchTrustedDevices();
    fetchLoginHistory(historyState.page);
  }, [fetchSessions, fetchTrustedDevices, fetchLoginHistory, historyState.page]);

  useEffect(() => {
    fetchSessions();
    fetchTrustedDevices();
    fetchLoginHistory(1);
  }, [fetchSessions, fetchTrustedDevices, fetchLoginHistory]);

  const executeConfirmedAction = async () => {
    if (!confirmAction || actionLoading) return;
    setActionLoading(true);
    try {
      if (confirmAction.type === 'revoke-session') {
        const { session } = confirmAction;
        await authService.revokeSession(session.sid);
        if (session.isCurrent) {
          clearLocalSession();
          toast.success('Current session revoked. Signed out.');
          setConfirmAction(null);
          navigate('/login', { replace: true });
          return;
        }
        setSessionsState((prev) => ({
          ...prev,
          items: prev.items.filter((item) => item.sid !== session.sid),
        }));
        toast.success('Session revoked successfully.');
      } else if (confirmAction.type === 'logout-other-sessions') {
        const { data } = await authService.logoutAll({ exceptCurrent: true });
        setSessionsState((prev) => ({
          ...prev,
          items: prev.items.filter((item) => item.isCurrent),
        }));
        const count = data?.data?.revokedCount;
        toast.success(
          typeof count === 'number' && count > 0
            ? `Signed out of ${count} other session${count === 1 ? '' : 's'}.`
            : 'All other sessions have been signed out.'
        );
      } else if (confirmAction.type === 'revoke-device') {
        const { device } = confirmAction;
        await authService.revokeTrustedDevice(device.id);
        setDevicesState((prev) => ({
          ...prev,
          items: prev.items.filter((item) => item.id !== device.id),
        }));
        toast.success('Trusted device removed.');
      }
      setConfirmAction(null);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Security action failed. Please try again.');
    } finally {
      setActionLoading(false);
    }
  };

  const otherSessionsCount = sessionsState.items.filter((s) => !s.isCurrent).length;
  const isAnyLoading = sessionsState.loading || devicesState.loading || historyState.loading;

  const handleSaveTrustedDuration = async (e) => {
    e?.preventDefault?.();
    if (savingTrustedDays) return;

    const raw = String(trustedDaysInput || '').trim();
    if (!/^\d+$/.test(raw)) {
      toast.error(`Please enter a whole number between 1 and ${maxTrustedDays} days.`);
      return;
    }

    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > maxTrustedDays) {
      toast.error(`Trusted-device duration must be between 1 and ${maxTrustedDays} days.`);
      return;
    }

    setSavingTrustedDays(true);
    try {
      const { data } = await authService.updateTrustedDevicePreferences({
        trustedDeviceDurationDays: parsed,
      });
      const updated = Number(data?.data?.trustedDeviceDurationDays) || parsed;
      setSavedTrustedDays(updated);
      setTrustedDaysInput(String(updated));
      toast.success(data?.message || `New trusted devices will remain trusted for ${updated} days.`);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not update trusted-device duration.');
      setTrustedDaysInput(String(savedTrustedDays));
    } finally {
      setSavingTrustedDays(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Security Overview Header */}
      <div className="bg-sv-card border border-sv-border rounded-3xl p-5 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5">
          <div className="p-3 rounded-2xl bg-[#FF3038]/12 text-[#FF3038] border border-[#FF3038]/25 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-sv-text">Account Security Dashboard</h2>
            <p className="text-xs text-sv-text-muted mt-0.5 leading-relaxed">
              Monitor active sessions, manage trusted browsers, and review login attempts across devices.
            </p>
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          leftIcon={RefreshCw}
          onClick={handleRefreshAll}
          disabled={isAnyLoading}
          className="self-start sm:self-auto shrink-0"
        >
          Refresh
        </Button>
      </div>

      {/* A. Active Sessions */}
      <section
        aria-labelledby="active-sessions-heading"
        className="bg-sv-card border border-sv-border rounded-3xl p-5 sm:p-6 shadow-sm space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 id="active-sessions-heading" className="text-sm font-bold text-sv-text">
                Active Sessions
              </h3>
              {!sessionsState.loading && (
                <Badge variant="default">{sessionsState.items.length}</Badge>
              )}
            </div>
            <p className="text-xs text-sv-text-muted mt-0.5">
              Devices and browsers currently signed in to your account
            </p>
          </div>

          {otherSessionsCount > 0 && (
            <Button
              variant="outline"
              size="xs"
              leftIcon={LogOut}
              onClick={() =>
                setConfirmAction({
                  type: 'logout-other-sessions',
                  title: 'Sign out of all other sessions?',
                  description: `This will immediately revoke ${otherSessionsCount} other active session${
                    otherSessionsCount === 1 ? '' : 's'
                  } and disconnect any open tabs on those devices while keeping your current session signed in.`,
                  confirmLabel: 'Sign Out Others',
                })
              }
              className="text-red-600 dark:text-red-400 border-red-500/30 hover:border-red-500/60 hover:bg-red-500/10 self-start sm:self-auto"
            >
              Sign out other sessions
            </Button>
          )}
        </div>

        {sessionsState.error && (
          <SectionErrorBanner message={sessionsState.error} onRetry={fetchSessions} />
        )}

        {sessionsState.loading ? (
          <SectionSkeleton rows={2} />
        ) : sessionsState.items.length === 0 ? (
          <EmptyState
            icon={Monitor}
            title="No active sessions found"
            description="Your active authenticated sessions across browsers and devices will appear here."
            className="max-w-full py-8"
          />
        ) : (
          <div className="space-y-3">
            {sessionsState.items.map((session) => (
              <div
                key={session.sid}
                className={`p-4 rounded-2xl border transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                  session.isCurrent
                    ? 'bg-[#FF3038]/[0.05] border-[#FF3038]/35'
                    : 'bg-sv-surface-secondary/60 border-sv-border/80'
                }`}
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <div
                    className={`p-2.5 rounded-xl border shrink-0 ${
                      session.isCurrent
                        ? 'bg-[#FF3038]/12 border-[#FF3038]/30 text-[#FF3038]'
                        : 'bg-sv-subtle border-sv-border text-sv-text-muted'
                    }`}
                  >
                    <DeviceTypeIcon type={session.device?.type} className="w-5 h-5" />
                  </div>

                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-sv-text">
                        {formatBrowserSummary(session.browser)} on {formatOsSummary(session.os)}
                      </span>
                      {session.isCurrent && <Badge variant="accent">Current Session</Badge>}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-sv-text-muted">
                      <span>{formatDeviceSummary(session.device)}</span>
                      <span className="inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 shrink-0" />
                        <span>{formatApproximateLocation(session.location, session.ipAddress)}</span>
                      </span>
                      {session.ipAddress && (
                        <span className="font-mono text-[11px] text-sv-text-subtle">
                          IP: {session.ipAddress}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-sv-text-subtle">
                      <span className="inline-flex items-center gap-1" title={formatSecurityTimestamp(session.lastActivityAt)}>
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>Last active {formatTimeAgo(session.lastActivityAt)}</span>
                      </span>
                      <span>Signed in {formatSecurityTimestamp(session.createdAt)}</span>
                    </div>
                  </div>
                </div>

                <Button
                  variant="outline"
                  size="xs"
                  leftIcon={Trash2}
                  onClick={() =>
                    setConfirmAction({
                      type: 'revoke-session',
                      session,
                      title: session.isCurrent ? 'Revoke current session?' : 'Revoke this session?',
                      description: session.isCurrent
                        ? 'Revoking your current session will immediately sign you out on this browser.'
                        : `${formatBrowserSummary(session.browser)} on ${formatOsSummary(session.os)} will be signed out immediately.`,
                      confirmLabel: session.isCurrent ? 'Revoke & Sign Out' : 'Revoke Session',
                    })
                  }
                  className="text-red-600 dark:text-red-400 hover:border-red-500/50 hover:bg-red-500/10 self-start sm:self-center shrink-0"
                >
                  Revoke
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* B. Trusted Devices */}
      <section
        aria-labelledby="trusted-devices-heading"
        className="bg-sv-card border border-sv-border rounded-3xl p-5 sm:p-6 shadow-sm space-y-4"
      >
        <div>
          <div className="flex items-center gap-2">
            <h3 id="trusted-devices-heading" className="text-sm font-bold text-sv-text">
              Trusted Devices
            </h3>
            {!devicesState.loading && (
              <Badge variant="default">{devicesState.items.length}</Badge>
            )}
          </div>
          <p className="text-xs text-sv-text-muted mt-0.5">
            Browsers verified with Email OTP that can skip future verification from familiar locations
          </p>
        </div>

        {devicesState.error && (
          <SectionErrorBanner message={devicesState.error} onRetry={fetchTrustedDevices} />
        )}

        {devicesState.loading ? (
          <SectionSkeleton rows={2} />
        ) : devicesState.items.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            title="No trusted devices saved"
            description="When you verify a login with Email OTP and choose to trust your browser, it will appear here."
            className="max-w-full py-8"
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {devicesState.items.map((device) => (
              <div
                key={device.id}
                className="p-4 rounded-2xl bg-sv-surface-secondary/60 border border-sv-border/80 flex flex-col justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="p-2.5 rounded-xl bg-sv-subtle border border-sv-border text-emerald-600 dark:text-emerald-400 shrink-0">
                    <DeviceTypeIcon type={device.device?.type} className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 space-y-1 flex-1">
                    <p className="text-sm font-semibold text-sv-text truncate">
                      {device.deviceLabel || `${formatBrowserSummary(device.browser)} (${formatOsSummary(device.os)})`}
                    </p>
                    <p className="text-xs text-sv-text-muted">
                      {formatBrowserSummary(device.browser)} • {formatOsSummary(device.os)}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-sv-text-subtle">
                      <span className="inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 shrink-0" />
                        <span>{formatApproximateLocation(device.location, device.trustedIp)}</span>
                      </span>
                      {device.trustedIp && (
                        <span className="font-mono">IP: {device.trustedIp}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="pt-2.5 border-t border-sv-border/60 flex items-center justify-between gap-2 text-[11px] text-sv-text-subtle">
                  <div className="space-y-0.5">
                    <div>Last used {formatTimeAgo(device.lastSeenAt)}</div>
                    <div>Expires {formatSecurityTimestamp(device.trustedUntil)}</div>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    leftIcon={Trash2}
                    onClick={() =>
                      setConfirmAction({
                        type: 'revoke-device',
                        device,
                        title: 'Remove trusted device?',
                        description:
                          'Removing trust means your next sign-in from this browser will require Email OTP verification again.',
                        confirmLabel: 'Remove Device',
                      })
                    }
                    className="text-red-600 dark:text-red-400 hover:border-red-500/50 hover:bg-red-500/10 shrink-0"
                  >
                    Remove
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* C. Login History */}
      <section
        aria-labelledby="login-history-heading"
        className="bg-sv-card border border-sv-border rounded-3xl p-5 sm:p-6 shadow-sm space-y-4"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 id="login-history-heading" className="text-sm font-bold text-sv-text">
                Recent Login History
              </h3>
              {historyState.pagination?.total !== undefined && !historyState.loading && (
                <Badge variant="default">{historyState.pagination.total}</Badge>
              )}
            </div>
            <p className="text-xs text-sv-text-muted mt-0.5">
              Audit trail of successful logins, OTP challenges, and blocked or failed attempts
            </p>
          </div>
        </div>

        {historyState.error && (
          <SectionErrorBanner
            message={historyState.error}
            onRetry={() => fetchLoginHistory(historyState.page)}
          />
        )}

        {historyState.loading ? (
          <SectionSkeleton rows={3} />
        ) : historyState.items.length === 0 ? (
          <EmptyState
            icon={History}
            title="No login activity recorded yet"
            description="Sign-in attempts, OTP challenges, and security outcomes will be listed here."
            className="max-w-full py-8"
          />
        ) : (
          <div className="space-y-2.5">
            {historyState.items.map((attempt, idx) => {
              const outcomeMeta = getLoginOutcomeMeta(attempt.outcome);
              const anomalyFlags = getAnomalyLabels(attempt);
              return (
                <div
                  key={attempt._id || `${attempt.timestamp}-${idx}`}
                  className="p-3.5 sm:p-4 rounded-2xl bg-sv-surface-secondary/50 border border-sv-border/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${outcomeMeta.badgeClass}`}
                      >
                        {outcomeMeta.label}
                      </span>
                      <Badge variant="outline" className="text-[11px]">
                        {formatAuthMethodLabel(attempt.authMethod)}
                      </Badge>
                      {anomalyFlags.map((flag) => (
                        <Badge key={flag} variant="warning" className="text-[10px]">
                          {flag}
                        </Badge>
                      ))}
                    </div>

                    <p className="text-xs font-medium text-sv-text">
                      {formatBrowserSummary(attempt.browser)} • {formatOsSummary(attempt.os)} •{' '}
                      <span className="text-sv-text-muted">{formatDeviceSummary(attempt.device)}</span>
                    </p>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-sv-text-subtle">
                      <span className="inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 shrink-0" />
                        <span>{formatApproximateLocation(attempt.location, attempt.ipAddress)}</span>
                      </span>
                      <span className="font-mono">
                        IP: {attempt.ipAddress || 'Unavailable'}
                      </span>
                    </div>
                  </div>

                  <div className="text-left sm:text-right text-[11px] text-sv-text-subtle shrink-0">
                    <div className="font-medium text-sv-text-muted">
                      {formatSecurityTimestamp(attempt.timestamp)}
                    </div>
                    <div>{formatTimeAgo(attempt.timestamp)}</div>
                  </div>
                </div>
              );
            })}

            {historyState.pagination && historyState.pagination.pages > 1 && (
              <div className="pt-3 flex items-center justify-between gap-3 border-t border-sv-border/60">
                <span className="text-xs text-sv-text-muted">
                  Page {historyState.pagination.page} of {historyState.pagination.pages}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="xs"
                    leftIcon={ChevronLeft}
                    disabled={!historyState.pagination.hasPrevPage || historyState.loading}
                    onClick={() => fetchLoginHistory(historyState.page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    rightIcon={ChevronRight}
                    disabled={!historyState.pagination.hasNextPage || historyState.loading}
                    onClick={() => fetchLoginHistory(historyState.page + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* D. Security Preferences & Policies */}
      <section
        aria-labelledby="security-preferences-heading"
        className="bg-sv-card border border-sv-border rounded-3xl p-5 sm:p-6 shadow-sm space-y-4"
      >
        <div>
          <h3 id="security-preferences-heading" className="text-sm font-bold text-sv-text">
            Security Preferences & Policies
          </h3>
          <p className="text-xs text-sv-text-muted mt-0.5">
            Configure future trusted-device retention and review active anomaly verification rules
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <form
            onSubmit={handleSaveTrustedDuration}
            className="p-4 rounded-2xl bg-sv-surface-secondary/60 border border-sv-border/80 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="trusted-device-days-input"
                className="text-xs font-bold text-sv-text flex items-center gap-1.5"
              >
                <Clock className="w-3.5 h-3.5 text-[#FF3038]" />
                <span>Trusted-Device Duration</span>
              </label>
              <Badge variant="default">{savedTrustedDays} days</Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[7, 14, 30, 60, 90]
                .filter((preset) => preset <= maxTrustedDays)
                .map((preset) => {
                  const selected = Number(trustedDaysInput) === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={savingTrustedDays}
                      onClick={() => setTrustedDaysInput(String(preset))}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                        selected
                          ? 'bg-[#FF3038] text-white'
                          : 'bg-sv-subtle text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle-hover'
                      }`}
                    >
                      {preset}d
                    </button>
                  );
                })}
            </div>

            <div className="flex items-center gap-2">
              <input
                id="trusted-device-days-input"
                type="number"
                min={1}
                max={maxTrustedDays}
                step={1}
                value={trustedDaysInput}
                onChange={(e) => setTrustedDaysInput(e.target.value)}
                disabled={savingTrustedDays}
                className="w-24 bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text text-xs font-semibold rounded-xl px-3 py-2 outline-none"
              />
              <span className="text-xs text-sv-text-muted">days (1–{maxTrustedDays})</span>
              <Button
                type="submit"
                variant="primary"
                size="xs"
                isLoading={savingTrustedDays}
                disabled={savingTrustedDays || String(savedTrustedDays) === String(trustedDaysInput).trim()}
                className="ml-auto"
              >
                Save
              </Button>
            </div>

            <p className="text-[11px] text-sv-text-muted leading-relaxed">
              Applies to newly trusted browsers only. Existing trusted devices keep their original
              expiration date unless removed.
            </p>
          </form>

          <div className="p-4 rounded-2xl bg-sv-surface-secondary/60 border border-sv-border/80 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-sv-text flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-emerald-500" />
                <span>Smart Anomaly Verification</span>
              </span>
              <Badge variant="default" icon={CheckCircle2}>
                Enabled
              </Badge>
            </div>
            <p className="text-[11px] text-sv-text-muted leading-relaxed">
              Sign-ins from unrecognized browsers, devices, or cities require single-use Email OTP
              confirmation before issuing an authenticated session.
            </p>
          </div>
        </div>
      </section>

      <ConfirmDialog
        isOpen={Boolean(confirmAction)}
        title={confirmAction?.title}
        description={confirmAction?.description}
        confirmLabel={confirmAction?.confirmLabel}
        isLoading={actionLoading}
        onConfirm={executeConfirmedAction}
        onCancel={() => !actionLoading && setConfirmAction(null)}
      />
    </div>
  );
}
