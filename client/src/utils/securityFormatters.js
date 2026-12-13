/**
 * Pure formatting and mapping helpers for Account Security Dashboard views.
 */

const OUTCOME_META_MAP = {
  success: {
    label: 'Signed In',
    category: 'success',
    badgeClass:
      'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30',
  },
  otp_verified: {
    label: 'OTP Verified',
    category: 'success',
    badgeClass:
      'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30',
  },
  otp_required: {
    label: 'OTP Challenged',
    category: 'challenge',
    badgeClass:
      'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30',
  },
  failed_credentials: {
    label: 'Failed Credentials',
    category: 'failed',
    badgeClass: 'bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30',
  },
  otp_failed: {
    label: 'Incorrect OTP',
    category: 'failed',
    badgeClass: 'bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30',
  },
  blocked: {
    label: 'Blocked',
    category: 'failed',
    badgeClass: 'bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30',
  },
  error: {
    label: 'Error',
    category: 'failed',
    badgeClass: 'bg-sv-subtle text-sv-text-muted border border-sv-border',
  },
};

const AUTH_METHOD_LABELS = {
  password: 'Password',
  google: 'Google',
  otp: 'Email OTP',
  refresh: 'Session Refresh',
};

export function formatBrowserSummary(browser) {
  const name = browser?.name && browser.name !== 'Unknown' ? browser.name : 'Unknown browser';
  const version = browser?.version ? ` ${browser.version}` : '';
  return `${name}${version}`;
}

export function formatOsSummary(os) {
  const name = os?.name && os.name !== 'Unknown' ? os.name : 'Unknown OS';
  const version = os?.version ? ` ${os.version}` : '';
  return `${name}${version}`;
}

export function formatDeviceSummary(device) {
  const type = device?.type && device.type !== 'unknown' ? device.type : '';
  const model = device?.model ? device.model : '';
  if (model && type) {
    return `${model} (${type})`;
  }
  if (model) return model;
  if (type) return type.charAt(0).toUpperCase() + type.slice(1);
  return 'Desktop / Standard client';
}

export function formatApproximateLocation(location, ipAddress = '') {
  if (location && location.approximateLocation && location.approximateLocation !== 'Unavailable') {
    return location.approximateLocation;
  }
  const parts = [location?.city, location?.state, location?.country].filter(
    (part) => part && part !== 'Unknown'
  );
  if (parts.length > 0) {
    return parts.join(', ');
  }
  if (ipAddress) {
    return 'Approximate location unavailable';
  }
  return 'Location & IP unavailable';
}

export function formatSecurityTimestamp(dateValue) {
  if (!dateValue) return 'Unknown time';
  const parsed = new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) return 'Unknown time';
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function getLoginOutcomeMeta(outcome) {
  return (
    OUTCOME_META_MAP[outcome] || {
      label: outcome ? String(outcome).replace(/_/g, ' ') : 'Unknown',
      category: 'unknown',
      badgeClass: 'bg-sv-subtle text-sv-text-muted border border-sv-border',
    }
  );
}

export function formatAuthMethodLabel(method) {
  return AUTH_METHOD_LABELS[method] || 'Password';
}

export function getAnomalyLabels(entry = {}) {
  const flags = [];
  if (entry.isNewDevice) flags.push('New device');
  if (entry.isNewBrowser) flags.push('New browser');
  if (entry.isNewLocation) flags.push('New location');
  if (entry.isNewIp) flags.push('New IP');
  return flags;
}
