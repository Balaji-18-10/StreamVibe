import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldAlert,
  Users,
  Video,
  FileText,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Search,
  Filter,
  RefreshCw,
  ExternalLink,
  Trash2,
  Eye,
  Check,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Calendar,
  MessageSquare,
  Shield,
  Flag,
  RotateCcw,
  UserX,
  Languages,
  History,
} from 'lucide-react';
import Button from '../components/ui/Button.jsx';
import Badge from '../components/ui/Badge.jsx';
import Avatar from '../components/ui/Avatar.jsx';
import { adminService } from '../services/index.js';
import { formatTimeAgo, formatViews } from '../utils/formatters.js';

const STATUS_FILTERS = [
  { id: 'all', label: 'All Statuses' },
  { id: 'pending', label: 'Pending' },
  { id: 'under_review', label: 'Under Review' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'dismissed', label: 'Dismissed' },
];

const REASON_FILTERS = [
  { id: 'all', label: 'All Reasons' },
  { id: 'spam', label: 'Spam' },
  { id: 'harassment', label: 'Harassment' },
  { id: 'hate_speech', label: 'Hate Speech' },
  { id: 'offensive_content', label: 'Offensive Content' },
  { id: 'threats', label: 'Threats' },
  { id: 'malicious_links', label: 'Malicious Links' },
  { id: 'impersonation', label: 'Impersonation' },
  { id: 'misleading', label: 'Misleading' },
  { id: 'violence', label: 'Violence' },
  { id: 'copyright', label: 'Copyright' },
  { id: 'other', label: 'Other' },
];

const ENTITY_FILTERS = [
  { id: 'all', label: 'All Types' },
  { id: 'Comment', label: 'Comments' },
  { id: 'Video', label: 'Videos' },
];

export default function AdminDashboard() {
  const [activeTab, setActiveTab] = useState('reports'); // 'reports' | 'audit'

  const [stats, setStats] = useState(null);
  const [isLoadingStats, setIsLoadingStats] = useState(true);

  // Reports state
  const [reports, setReports] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, totalPages: 1, total: 0 });
  const [isLoadingReports, setIsLoadingReports] = useState(true);

  // Filters
  const [statusFilter, setStatusFilter] = useState('all');
  const [reasonFilter, setReasonFilter] = useState('all');
  const [entityFilter, setEntityFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  // Audit Logs state
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditPagination, setAuditPagination] = useState({ page: 1, limit: 15, totalPages: 1, total: 0 });
  const [isLoadingAudit, setIsLoadingAudit] = useState(false);
  const [auditPage, setAuditPage] = useState(1);

  // Detail / Action modal
  const [activeReport, setActiveReport] = useState(null);
  const [moderatorNotes, setModeratorNotes] = useState('');
  const [restrictionDuration, setRestrictionDuration] = useState(24);
  const [isProcessingAction, setIsProcessingAction] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [actionSuccess, setActionSuccess] = useState(null);

  // ─── 1. Load Stats ──────────────────────────────────────────
  const fetchStats = useCallback(async () => {
    setIsLoadingStats(true);
    try {
      const res = await adminService.getStats();
      if (res.data?.success) {
        setStats(res.data.data.stats);
      }
    } catch (err) {
      console.error('Failed to load admin stats:', err);
    } finally {
      setIsLoadingStats(false);
    }
  }, []);

  // ─── 2. Load Reports ────────────────────────────────────────
  const fetchReports = useCallback(async () => {
    setIsLoadingReports(true);
    try {
      const params = {
        page,
        limit: 10,
      };
      if (statusFilter !== 'all') params.status = statusFilter;
      if (reasonFilter !== 'all') params.reason = reasonFilter;
      if (entityFilter !== 'all') params.entityType = entityFilter;
      if (searchQuery.trim()) params.search = searchQuery.trim();
      if (dateFrom) params.dateFrom = dateFrom;
      if (dateTo) params.dateTo = dateTo;

      const res = await adminService.getReports(params);
      if (res.data?.success) {
        setReports(res.data.data.reports || []);
        if (res.data.data.pagination) {
          setPagination(res.data.data.pagination);
        }
      }
    } catch (err) {
      console.error('Failed to load reports:', err);
    } finally {
      setIsLoadingReports(false);
    }
  }, [page, statusFilter, reasonFilter, entityFilter, searchQuery, dateFrom, dateTo]);

  // ─── 3. Load Audit Logs ──────────────────────────────────────
  const fetchAuditLogs = useCallback(async () => {
    setIsLoadingAudit(true);
    try {
      const res = await adminService.getModerationAudit({ page: auditPage, limit: 15 });
      if (res.data?.success) {
        setAuditLogs(res.data.data.auditLogs || []);
        if (res.data.data.pagination) {
          setAuditPagination(res.data.data.pagination);
        }
      }
    } catch (err) {
      console.error('Failed to load moderation audit logs:', err);
    } finally {
      setIsLoadingAudit(false);
    }
  }, [auditPage]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  useEffect(() => {
    if (activeTab === 'reports') {
      fetchReports();
    } else if (activeTab === 'audit') {
      fetchAuditLogs();
    }
  }, [activeTab, fetchReports, fetchAuditLogs]);

  // ─── 4. Action Handlers ─────────────────────────────────────
  const handleUpdateStatus = async (reportId, newStatus, action = 'none') => {
    setIsProcessingAction(true);
    setActionError(null);
    try {
      await adminService.updateReport(reportId, {
        status: newStatus,
        moderationAction: action,
        moderatorNotes: moderatorNotes.trim(),
      });
      setActionSuccess(`Report updated to ${newStatus}.`);
      setTimeout(() => setActionSuccess(null), 3000);
      setActiveReport(null);
      setModeratorNotes('');
      fetchReports();
      fetchStats();
    } catch (err) {
      setActionError(err.response?.data?.message || 'Failed to update report.');
    } finally {
      setIsProcessingAction(false);
    }
  };

  const handleModerateCommentAction = async (commentId, actionType, extraParams = {}) => {
    setIsProcessingAction(true);
    setActionError(null);
    try {
      const res = await adminService.moderateComment(commentId, {
        action: actionType,
        notes: moderatorNotes.trim(),
        ...extraParams,
      });
      setActionSuccess(res.data?.message || 'Action executed successfully.');
      setTimeout(() => setActionSuccess(null), 3000);
      setActiveReport(null);
      setModeratorNotes('');
      fetchReports();
      fetchStats();
    } catch (err) {
      setActionError(err.response?.data?.message || 'Failed to execute moderation action.');
    } finally {
      setIsProcessingAction(false);
    }
  };

  const handleTakedown = async (reportId) => {
    if (!window.confirm('Are you sure you want to take down this reported content? This action will disable or remove the content.')) {
      return;
    }

    setIsProcessingAction(true);
    setActionError(null);
    try {
      await adminService.takedown(reportId, {
        moderatorNotes: moderatorNotes.trim() || 'Content removed by administrator.',
      });
      setActionSuccess('Content successfully removed and report resolved.');
      setTimeout(() => setActionSuccess(null), 3000);
      setActiveReport(null);
      setModeratorNotes('');
      fetchReports();
      fetchStats();
    } catch (err) {
      setActionError(err.response?.data?.message || 'Failed to take down content.');
    } finally {
      setIsProcessingAction(false);
    }
  };

  return (
    <div className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-[#23232C]">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-[#FF3038]/10 border border-[#FF3038]/20 flex items-center justify-center text-[#FF3038]">
            <Shield className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight flex items-center gap-2">
              Admin & Moderation Dashboard
              <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-[#FF3038]/20 text-[#FF3038] border border-[#FF3038]/30">
                Phase 4 Security & Abuse Controls
              </span>
            </h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              Automated abuse detection, multilingual report review, user restrictions, and moderation audit trail.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={RefreshCw}
            isLoading={isLoadingStats || isLoadingReports}
            onClick={() => {
              fetchStats();
              if (activeTab === 'reports') fetchReports();
              else fetchAuditLogs();
            }}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Global Success / Error Toast */}
      {actionSuccess && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs flex items-center gap-2 animate-fade-in">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {/* Stats Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
        <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] flex flex-col gap-1">
          <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Total Reports</span>
          <span className="text-xl sm:text-2xl font-extrabold text-white">
            {isLoadingStats ? '-' : stats?.totalReports ?? 0}
          </span>
        </div>

        <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] flex flex-col gap-1">
          <span className="text-[11px] font-semibold text-amber-400 uppercase tracking-wider">Pending</span>
          <span className="text-xl sm:text-2xl font-extrabold text-amber-400">
            {isLoadingStats ? '-' : stats?.pendingReports ?? 0}
          </span>
        </div>

        <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] flex flex-col gap-1">
          <span className="text-[11px] font-semibold text-blue-400 uppercase tracking-wider">Under Review</span>
          <span className="text-xl sm:text-2xl font-extrabold text-blue-400">
            {isLoadingStats ? '-' : stats?.underReviewReports ?? 0}
          </span>
        </div>

        <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] flex flex-col gap-1">
          <span className="text-[11px] font-semibold text-emerald-400 uppercase tracking-wider">Resolved</span>
          <span className="text-xl sm:text-2xl font-extrabold text-emerald-400">
            {isLoadingStats ? '-' : stats?.resolvedReports ?? 0}
          </span>
        </div>

        <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] flex flex-col gap-1">
          <span className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Dismissed</span>
          <span className="text-xl sm:text-2xl font-extrabold text-zinc-300">
            {isLoadingStats ? '-' : stats?.dismissedReports ?? 0}
          </span>
        </div>

        <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] flex flex-col gap-1">
          <span className="text-[11px] font-semibold text-[#FF3038] uppercase tracking-wider">Total Users</span>
          <span className="text-xl sm:text-2xl font-extrabold text-white">
            {isLoadingStats ? '-' : stats?.totalUsers ?? 0}
          </span>
        </div>
      </div>

      {/* Tabs Navigation */}
      <div className="flex items-center gap-2 border-b border-[#23232C] pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('reports')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === 'reports'
              ? 'bg-[#FF3038] text-white shadow-lg shadow-[#FF3038]/20'
              : 'text-zinc-400 hover:text-white hover:bg-white/5'
          }`}
        >
          <Flag className="w-3.5 h-3.5" />
          <span>Moderation Reports Queue</span>
          {stats?.pendingReports > 0 && (
            <span className="px-1.5 py-0.2 text-[10px] rounded-full bg-white/20 text-white font-mono">
              {stats.pendingReports}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('audit')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === 'audit'
              ? 'bg-[#FF3038] text-white shadow-lg shadow-[#FF3038]/20'
              : 'text-zinc-400 hover:text-white hover:bg-white/5'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>Moderation Audit Trail</span>
        </button>
      </div>

      {/* TAB 1: REPORTS QUEUE */}
      {activeTab === 'reports' && (
        <div className="space-y-6">
          {/* Controls & Filters Bar */}
          <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
              {/* Search */}
              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search by note, reason, or content..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  className="w-full bg-[#0B0B0F] border border-[#23232C] rounded-xl pl-9 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#FF3038]"
                />
              </div>

              {/* Date Filters */}
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <Calendar className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => {
                    setDateFrom(e.target.value);
                    setPage(1);
                  }}
                  className="bg-[#0B0B0F] border border-[#23232C] rounded-xl px-2 py-1 text-xs text-zinc-300 focus:outline-none focus:border-[#FF3038]"
                  title="Date From"
                />
                <span className="text-zinc-600 text-xs">to</span>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => {
                    setDateTo(e.target.value);
                    setPage(1);
                  }}
                  className="bg-[#0B0B0F] border border-[#23232C] rounded-xl px-2 py-1 text-xs text-zinc-300 focus:outline-none focus:border-[#FF3038]"
                  title="Date To"
                />
              </div>
            </div>

            {/* Filter Dropdowns */}
            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/5">
              {/* Status Filter */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-zinc-500 font-medium">Status:</span>
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="bg-[#0B0B0F] border border-[#23232C] rounded-xl px-2.5 py-1 text-xs text-zinc-300 focus:outline-none focus:border-[#FF3038]"
                >
                  {STATUS_FILTERS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Reason Filter */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-zinc-500 font-medium">Reason:</span>
                <select
                  value={reasonFilter}
                  onChange={(e) => {
                    setReasonFilter(e.target.value);
                    setPage(1);
                  }}
                  className="bg-[#0B0B0F] border border-[#23232C] rounded-xl px-2.5 py-1 text-xs text-zinc-300 focus:outline-none focus:border-[#FF3038]"
                >
                  {REASON_FILTERS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Entity Filter */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-zinc-500 font-medium">Type:</span>
                <select
                  value={entityFilter}
                  onChange={(e) => {
                    setEntityFilter(e.target.value);
                    setPage(1);
                  }}
                  className="bg-[#0B0B0F] border border-[#23232C] rounded-xl px-2.5 py-1 text-xs text-zinc-300 focus:outline-none focus:border-[#FF3038]"
                >
                  {ENTITY_FILTERS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Reports Table */}
          <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] overflow-hidden">
            <div className="overflow-x-auto">
              {isLoadingReports ? (
                <div className="py-16 flex flex-col items-center justify-center gap-3 text-xs text-zinc-500">
                  <Loader2 className="w-6 h-6 animate-spin text-[#FF3038]" />
                  <span>Loading moderation queue...</span>
                </div>
              ) : reports.length === 0 ? (
                <div className="py-16 flex flex-col items-center justify-center text-center gap-2">
                  <CheckCircle2 className="w-10 h-10 text-emerald-500/50 mb-1" />
                  <p className="text-sm font-bold text-white">No reports found</p>
                  <p className="text-xs text-zinc-500 max-w-sm">
                    The content moderation queue is clear for the selected filters.
                  </p>
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#23232C] text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
                      <th className="py-3 px-3">Reported Item</th>
                      <th className="py-3 px-3">Reason</th>
                      <th className="py-3 px-3">Risk Assessment</th>
                      <th className="py-3 px-3">Reports Count</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-3">Date</th>
                      <th className="py-3 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-xs">
                    {reports.map((report) => {
                      const isComment = report.entityType === 'Comment';
                      const entity = report.entityId || {};

                      // Risk badge color
                      const riskScore = report.riskScore ?? 0;
                      const isHighRisk = riskScore >= 70;
                      const isWarningRisk = riskScore >= 30 && riskScore < 70;

                      return (
                        <tr key={report._id} className="hover:bg-white/[0.02] transition-colors group">
                          {/* Item Column */}
                          <td className="py-3 px-3 max-w-xs">
                            <div className="flex items-center gap-2">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                                  isComment ? 'bg-blue-500/20 text-blue-400' : 'bg-purple-500/20 text-purple-400'
                                }`}
                              >
                                {report.entityType}
                              </span>
                              <p className="text-zinc-200 truncate max-w-[220px]" title={entity.content || entity.title}>
                                {isComment ? entity.content || '[Comment #' + report.entityId + ']' : entity.title || '[Video]'}
                              </p>
                            </div>
                          </td>

                          {/* Reason Column */}
                          <td className="py-3 px-3">
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white/5 text-zinc-300 border border-white/10 capitalize">
                              {report.reason?.replace('_', ' ')}
                            </span>
                          </td>

                          {/* Risk Score */}
                          <td className="py-3 px-3">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                isHighRisk
                                  ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                                  : isWarningRisk
                                  ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                                  : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                              }`}
                            >
                              <ShieldAlert className="w-2.5 h-2.5" />
                              <span>{riskScore}/100</span>
                            </span>
                          </td>

                          {/* Aggregate Report Count */}
                          <td className="py-3 px-3">
                            <span className="font-semibold text-zinc-300">
                              {report.totalReportsForEntity || 1} report(s)
                            </span>
                          </td>

                          {/* Status */}
                          <td className="py-3 px-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                                report.status === 'pending'
                                  ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                                  : report.status === 'under_review' || report.status === 'reviewed'
                                  ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                                  : report.status === 'resolved'
                                  ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                                  : 'bg-zinc-800 text-zinc-400 border border-zinc-700'
                              }`}
                            >
                              {report.status?.replace('_', ' ')}
                            </span>
                          </td>

                          {/* Date */}
                          <td className="py-3 px-3 text-zinc-400 text-[11px] whitespace-nowrap">
                            {formatTimeAgo(report.createdAt)}
                          </td>

                          {/* Action Button */}
                          <td className="py-3 px-3 text-right">
                            <Button
                              variant="secondary"
                              size="xs"
                              leftIcon={Eye}
                              onClick={() => {
                                setActiveReport(report);
                                setModeratorNotes(report.moderatorNotes || '');
                              }}
                              className="rounded-lg font-semibold"
                            >
                              Moderate
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Pagination Controls */}
            {pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-4 border-t border-white/5 text-xs text-zinc-400">
                <span>
                  Page {pagination.page} of {pagination.totalPages} ({pagination.total} reports)
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={pagination.page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded-lg"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={pagination.page >= pagination.totalPages}
                    onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                    className="rounded-lg"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MODERATION AUDIT TRAIL */}
      {activeTab === 'audit' && (
        <div className="p-4 rounded-2xl bg-[#17171D] border border-[#23232C] space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-white/5">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <History className="w-4 h-4 text-[#FF3038]" />
                <span>Administrative Moderation Audit Trail</span>
              </h3>
              <p className="text-xs text-zinc-400 mt-0.5">
                Complete record of content removals, restorations, user warnings, and account restrictions.
              </p>
            </div>
            <Button variant="secondary" size="xs" onClick={fetchAuditLogs} isLoading={isLoadingAudit}>
              Refresh Logs
            </Button>
          </div>

          <div className="overflow-x-auto">
            {isLoadingAudit ? (
              <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-zinc-500">
                <Loader2 className="w-5 h-5 animate-spin text-[#FF3038]" />
                <span>Loading audit trail...</span>
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="py-12 text-center text-xs text-zinc-500">No moderation audit actions recorded yet.</div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#23232C] text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
                    <th className="py-2.5 px-3">Action</th>
                    <th className="py-2.5 px-3">Moderator</th>
                    <th className="py-2.5 px-3">Target User</th>
                    <th className="py-2.5 px-3">Notes / Rationale</th>
                    <th className="py-2.5 px-3">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-xs">
                  {auditLogs.map((log) => (
                    <tr key={log._id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-white/5 text-zinc-200 border border-white/10 font-mono">
                          {log.action?.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-white font-medium">
                        @{log.moderator?.username || 'admin'}
                      </td>
                      <td className="py-2.5 px-3 text-zinc-300">
                        @{log.targetUser?.username || 'user'}
                      </td>
                      <td className="py-2.5 px-3 text-zinc-400 max-w-sm truncate">
                        {log.notes || log.reason || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-zinc-500 text-[11px] whitespace-nowrap">
                        {formatTimeAgo(log.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* MODERATION ACTION MODAL */}
      {activeReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-2xl bg-[#17171D] border border-[#23232C] rounded-2xl p-6 shadow-2xl relative flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="flex items-start justify-between pb-3 border-b border-white/5">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#FF3038]/10 flex items-center justify-center text-[#FF3038]">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">
                    Content Moderation Review #{activeReport._id.slice(-6)}
                  </h3>
                  <span className="text-xs text-zinc-400">
                    Target: {activeReport.entityType} • Category: {activeReport.reason?.replace('_', ' ')}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveReport(null)}
                className="p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/10"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            {/* Error Message */}
            {actionError && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{actionError}</span>
              </div>
            )}

            {/* Flagged Content & Context */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-semibold text-zinc-400">Flagged Content Details:</span>
              <div className="p-3.5 rounded-xl bg-[#0B0B0F] border border-[#23232C] flex flex-col gap-2.5 text-xs">
                <div className="flex items-center justify-between text-zinc-400">
                  <span className="font-semibold text-white">
                    Author: @{activeReport.entityId?.author?.username || 'unknown'}
                  </span>
                  <span className="text-[11px] text-zinc-500">
                    Warnings: {activeReport.entityId?.author?.warningCount || 0} • Status:{' '}
                    {activeReport.entityId?.author?.isCommentRestricted ? 'Restricted' : 'Active'}
                  </span>
                </div>

                <div className="p-3 bg-[#17171D] rounded-lg border border-white/5 text-zinc-200 font-mono text-xs leading-relaxed">
                  {activeReport.entityType === 'Comment'
                    ? activeReport.entityId?.content || '[No Content]'
                    : activeReport.entityId?.title || '[Video]'}
                </div>

                {/* Multilingual / Translation Context */}
                {activeReport.translation && (
                  <div className="p-2.5 bg-blue-500/5 border border-blue-500/10 rounded-lg flex flex-col gap-1 text-[11px]">
                    <div className="flex items-center gap-1.5 text-blue-400 font-semibold">
                      <Languages className="w-3.5 h-3.5" />
                      <span>
                        Translated Context ({activeReport.translation.sourceLanguage} ➔{' '}
                        {activeReport.translation.targetLanguage}):
                      </span>
                    </div>
                    <p className="text-zinc-300 italic">"{activeReport.translation.translatedText}"</p>
                  </div>
                )}
              </div>
            </div>

            {/* Abuse Detection Indicators */}
            <div className="p-3 rounded-xl bg-[#0B0B0F] border border-[#23232C] flex flex-col gap-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-300">Automated Abuse Indicators:</span>
                <span className="font-bold text-amber-400">Risk Score: {activeReport.riskScore || 0}/100</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeReport.riskFlags && activeReport.riskFlags.length > 0 ? (
                  activeReport.riskFlags.map((flag) => (
                    <span
                      key={flag}
                      className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-500/15 text-red-400 border border-red-500/25"
                    >
                      {flag}
                    </span>
                  ))
                ) : (
                  <span className="text-[11px] text-zinc-500">No high-risk pattern flags triggered.</span>
                )}
              </div>
            </div>

            {/* Reporter Notes */}
            {activeReport.description && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-zinc-400">Reporter's Note:</span>
                <p className="text-xs text-zinc-300 bg-[#0B0B0F] border border-[#23232C] p-2.5 rounded-xl">
                  "{activeReport.description}"
                </p>
              </div>
            )}

            {/* Moderator Rationale Input */}
            <div className="flex flex-col gap-1">
              <label className="text-xs font-semibold text-zinc-300">Moderator Resolution Notes:</label>
              <textarea
                value={moderatorNotes}
                onChange={(e) => setModeratorNotes(e.target.value)}
                placeholder="Reason for decision, policy section, or moderation notes..."
                rows={2}
                className="w-full bg-[#0B0B0F] border border-[#23232C] rounded-xl p-2.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#FF3038] resize-none"
              />
            </div>

            {/* Actions Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-white/5">
              {/* Comment Content Removal & Restoration */}
              {activeReport.entityType === 'Comment' && (
                <div className="flex items-center gap-2">
                  {!activeReport.entityId?.isDeleted ? (
                    <Button
                      variant="danger"
                      size="xs"
                      leftIcon={Trash2}
                      disabled={isProcessingAction}
                      onClick={() => handleModerateCommentAction(activeReport.entityId?._id, 'soft_delete')}
                    >
                      Soft-Delete Comment
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="xs"
                      leftIcon={RotateCcw}
                      disabled={isProcessingAction}
                      onClick={() => handleModerateCommentAction(activeReport.entityId?._id, 'restore')}
                      className="text-emerald-400 hover:text-emerald-300 border-emerald-500/30"
                    >
                      Restore Comment
                    </Button>
                  )}

                  {/* Warn User */}
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={isProcessingAction}
                    onClick={() => handleModerateCommentAction(activeReport.entityId?._id, 'warn_user')}
                    className="text-amber-400 hover:text-amber-300"
                  >
                    Warn User
                  </Button>

                  {/* Restrict Commenting */}
                  <div className="flex items-center gap-1 bg-[#0B0B0F] border border-[#23232C] rounded-lg px-2 py-0.5">
                    <UserX className="w-3 h-3 text-red-400" />
                    <select
                      value={restrictionDuration}
                      onChange={(e) => setRestrictionDuration(Number(e.target.value))}
                      className="bg-transparent text-[11px] text-zinc-300 outline-none"
                    >
                      <option value={24} className="bg-[#17171D]">24h</option>
                      <option value={168} className="bg-[#17171D]">7d</option>
                      <option value={720} className="bg-[#17171D]">30d</option>
                    </select>
                    <button
                      type="button"
                      disabled={isProcessingAction}
                      onClick={() =>
                        handleModerateCommentAction(activeReport.entityId?._id, 'restrict_user', {
                          durationHours: restrictionDuration,
                        })
                      }
                      className="text-[11px] text-red-400 font-semibold hover:underline ml-1"
                    >
                      Restrict
                    </button>
                  </div>
                </div>
              )}

              {/* Status Update Actions */}
              <div className="flex items-center gap-2 ml-auto">
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={isProcessingAction}
                  onClick={() => handleUpdateStatus(activeReport._id, 'dismissed', 'dismissed')}
                >
                  Dismiss
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={isProcessingAction}
                  onClick={() => handleUpdateStatus(activeReport._id, 'under_review')}
                >
                  Under Review
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  disabled={isProcessingAction}
                  onClick={() => handleUpdateStatus(activeReport._id, 'resolved', 'none')}
                  className="font-bold px-3"
                >
                  Resolve
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
