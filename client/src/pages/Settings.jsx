import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Settings as SettingsIcon,
  User,
  Shield,
  Palette,
  Bell,
  Sliders,
  Camera,
  Image as ImageIcon,
  Check,
  AlertCircle,
  Eye,
  EyeOff,
  LogOut,
  Trash2,
  Lock,
  Mail,
  AtSign,
  Globe,
  Twitter,
  Instagram,
  CheckCircle2,
  Loader2,
  Sun,
  Moon,
  Clock,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Avatar from '../components/ui/Avatar.jsx';
import Button from '../components/ui/Button.jsx';
import Badge from '../components/ui/Badge.jsx';
import AccountSecurityPanel from '../components/settings/AccountSecurityPanel.jsx';
import GoogleLoginButton from '../components/auth/GoogleLoginButton.jsx';
import { useAuthStore } from '../store/authStore.js';
import { useUIStore } from '../store/uiStore.js';
import { userService, authService } from '../services/index.js';
import { resolveMediaUrl, validateUsernameInput } from '../utils/formatters.js';

const VALID_SETTINGS_TABS = ['profile', 'security', 'preferences', 'danger'];

const SUPPORTED_LANGUAGES = {
  en: 'English',
  ta: 'Tamil',
  hi: 'Hindi',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  te: 'Telugu',
  bn: 'Bengali',
  ar: 'Arabic',
  ja: 'Japanese',
  zh: 'Chinese',
  ko: 'Korean',
  ru: 'Russian',
  pt: 'Portuguese',
  it: 'Italian',
};

export default function Settings() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isAuthenticated, updateUser, logout, clearLocalSession } = useAuthStore();
  const {
    theme,
    themePreference,
    themeSource,
    themeSaving,
    themeError,
    setThemePreference,
  } = useUIStore();

  const initialTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState(
    VALID_SETTINGS_TABS.includes(initialTab) ? initialTab : 'profile'
  );

  useEffect(() => {
    const paramTab = searchParams.get('tab');
    if (paramTab && VALID_SETTINGS_TABS.includes(paramTab) && paramTab !== activeTab) {
      setActiveTab(paramTab);
    }
  }, [searchParams, activeTab]);

  const selectTab = (tabId) => {
    setActiveTab(tabId);
    setSearchParams(tabId === 'profile' ? {} : { tab: tabId }, { replace: true });
  };

  // ─── Profile State ──────────────────────────────────────────
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [username, setUsername] = useState(user?.username || '');
  const [email, setEmail] = useState(user?.email || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [website, setWebsite] = useState(user?.links?.website || '');
  const [twitter, setTwitter] = useState(user?.links?.twitter || '');
  const [instagram, setInstagram] = useState(user?.links?.instagram || '');

  const [profileSaving, setProfileSaving] = useState(false);
  const [profileSuccess, setProfileSuccess] = useState('');
  const [profileError, setProfileError] = useState('');

  // ─── Avatar & Banner Upload State ───────────────────────────
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [bannerUploading, setBannerUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadSuccess, setUploadSuccess] = useState('');

  const avatarInputRef = useRef(null);
  const bannerInputRef = useRef(null);

  // ─── Password Change State ──────────────────────────────────
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const [passwordError, setPasswordError] = useState('');

  // ─── Preferences State ──────────────────────────────────────
  const [autoplay, setAutoplay] = useState(() => {
    return localStorage.getItem('streamvibe_autoplay') !== 'false';
  });
  const [toastAlerts, setToastAlerts] = useState(() => {
    return localStorage.getItem('streamvibe_toast_alerts') !== 'false';
  });
  const [defaultQuality, setDefaultQuality] = useState(() => {
    return localStorage.getItem('streamvibe_default_quality') || 'auto';
  });
  const [preferredLanguage, setPreferredLanguage] = useState(user?.preferredLanguage || 'en');
  const [langSaving, setLangSaving] = useState(false);

  // ─── Danger Zone: Delete Account ────────────────────────────
  const isGoogleOnlyAccount = user?.authMethod === 'google' || user?.hasPassword === false;
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteOtpChallenge, setDeleteOtpChallenge] = useState(null);
  const [deleteOtpCode, setDeleteOtpCode] = useState('');
  const [deleteOtpSending, setDeleteOtpSending] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  // Synchronize initial form with user store
  useEffect(() => {
    if (user) {
      setDisplayName(user.displayName || '');
      setUsername(user.username || '');
      setEmail(user.email || '');
      setBio(user.bio || '');
      setWebsite(user.links?.website || '');
      setTwitter(user.links?.twitter || '');
      setInstagram(user.links?.instagram || '');
      setPreferredLanguage(user.preferredLanguage || 'en');
    }
  }, [user]);

  // Password strength calculation
  const newPasswordStrength = useMemo(() => {
    if (!newPassword) return { score: 0, label: '', color: 'bg-zinc-700' };
    let score = 0;
    if (newPassword.length >= 8) score += 1;
    if (/[A-Z]/.test(newPassword)) score += 1;
    if (/[0-9]/.test(newPassword)) score += 1;
    if (/[^A-Za-z0-9]/.test(newPassword)) score += 1;

    switch (score) {
      case 1:
        return { score: 1, label: 'Weak', color: 'bg-red-500' };
      case 2:
        return { score: 2, label: 'Fair', color: 'bg-amber-500' };
      case 3:
        return { score: 3, label: 'Good', color: 'bg-blue-500' };
      case 4:
        return { score: 4, label: 'Strong', color: 'bg-emerald-500' };
      default:
        return { score: 0, label: 'Too short', color: 'bg-red-500' };
    }
  }, [newPassword]);

  // ─── 1. Handle Profile Update ───────────────────────────────
  const handleProfileSubmit = async (e) => {
    e.preventDefault();
    setProfileError('');
    setProfileSuccess('');

    const cleanDisplayName = displayName.trim();
    const usernameCheck = validateUsernameInput(username);
    const cleanUsername = usernameCheck.normalized;
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanDisplayName) {
      setProfileError('Display name cannot be empty.');
      return;
    }
    if (!usernameCheck.valid) {
      setProfileError(usernameCheck.error);
      return;
    }

    setProfileSaving(true);
    try {
      const res = await userService.updateProfile({
        displayName: cleanDisplayName,
        username: cleanUsername,
        email: cleanEmail,
        bio: bio.trim(),
        links: {
          website: website.trim(),
          twitter: twitter.trim(),
          instagram: instagram.trim(),
        },
      });

      if (res.data?.success) {
        updateUser(res.data.data.user);
        setProfileSuccess('Profile updated successfully.');
        setTimeout(() => setProfileSuccess(''), 4000);
      }
    } catch (err) {
      console.error('Profile update failed:', err);
      setProfileError(err.response?.data?.message || 'Failed to update profile.');
    } finally {
      setProfileSaving(false);
    }
  };

  // ─── 2. Handle Avatar File Upload ───────────────────────────
  const handleAvatarChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setUploadError('Please select a valid image file (JPEG, PNG, WebP).');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setUploadError('Image size exceeds 5MB limit.');
      return;
    }

    setUploadError('');
    setUploadSuccess('');
    setAvatarUploading(true);

    const formData = new FormData();
    formData.append('avatar', file);

    try {
      const res = await userService.updateAvatar(formData);
      if (res.data?.success) {
        updateUser({ avatar: res.data.data.avatar });
        setUploadSuccess('Avatar updated successfully.');
        setTimeout(() => setUploadSuccess(''), 4000);
      }
    } catch (err) {
      console.error('Avatar upload failed:', err);
      setUploadError(err.response?.data?.message || 'Failed to upload avatar.');
    } finally {
      setAvatarUploading(false);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }
  };

  // ─── 3. Handle Banner File Upload ───────────────────────────
  const handleBannerChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setUploadError('Please select a valid image file for the banner.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setUploadError('Banner image size exceeds 10MB limit.');
      return;
    }

    setUploadError('');
    setUploadSuccess('');
    setBannerUploading(true);

    const formData = new FormData();
    formData.append('banner', file);

    try {
      const res = await userService.updateBanner(formData);
      if (res.data?.success) {
        updateUser({ banner: res.data.data.banner });
        setUploadSuccess('Channel banner updated successfully.');
        setTimeout(() => setUploadSuccess(''), 4000);
      }
    } catch (err) {
      console.error('Banner upload failed:', err);
      setUploadError(err.response?.data?.message || 'Failed to upload banner.');
    } finally {
      setBannerUploading(false);
      if (bannerInputRef.current) bannerInputRef.current.value = '';
    }
  };

  // ─── 4. Handle Password Change ──────────────────────────────
  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess('');

    if (!currentPassword) {
      setPasswordError('Please enter your current password.');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError('New passwords do not match.');
      return;
    }

    setPasswordSaving(true);
    try {
      const res = await authService.changePassword({
        currentPassword,
        newPassword,
      });
      if (res.data?.success) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
        if (res.data?.data?.sessionsRevoked) {
          clearLocalSession();
          toast.success('Password changed. All sessions have been signed out for security. Please sign in again.');
          navigate('/login', { replace: true });
          return;
        }
        setPasswordSuccess('Password changed successfully.');
        setTimeout(() => setPasswordSuccess(''), 4000);
      }
    } catch (err) {
      console.error('Password change error:', err);
      setPasswordError(err.response?.data?.message || 'Failed to change password.');
    } finally {
      setPasswordSaving(false);
    }
  };

  // ─── 5. Handle Preferences Change ───────────────────────────
  const toggleAutoplay = () => {
    const next = !autoplay;
    setAutoplay(next);
    localStorage.setItem('streamvibe_autoplay', String(next));
  };

  const toggleToastAlerts = () => {
    const next = !toastAlerts;
    setToastAlerts(next);
    localStorage.setItem('streamvibe_toast_alerts', String(next));
  };

  const changeDefaultQuality = (quality) => {
    setDefaultQuality(quality);
    localStorage.setItem('streamvibe_default_quality', quality);
  };

  const handleLanguageChange = async (e) => {
    const newLang = e.target.value;
    setPreferredLanguage(newLang);
    setLangSaving(true);
    try {
      const res = await userService.updateProfile({ preferredLanguage: newLang });
      if (res.data?.success) {
        updateUser({ preferredLanguage: newLang });
      }
    } catch (err) {
      console.warn('Failed to update preferred language:', err);
    } finally {
      setLangSaving(false);
    }
  };

  // ─── 6. Handle Account Deletion ─────────────────────────────
  const handleSendDeleteOtp = async () => {
    if (deleteOtpSending || isDeleting) return;
    setDeleteError('');
    setDeleteOtpSending(true);
    try {
      const res = await userService.requestDeleteAccountOtp();
      if (res.data?.success && res.data?.data?.challengeToken) {
        setDeleteOtpChallenge(res.data.data);
        setDeleteOtpCode('');
        toast.success(`Verification code sent to ${res.data.data.maskedDestination || 'your email'}.`);
      }
    } catch (err) {
      setDeleteError(err.response?.data?.message || 'Unable to send verification code. Please try again.');
    } finally {
      setDeleteOtpSending(false);
    }
  };

  const resetDeleteModal = () => {
    setDeleteModalOpen(false);
    setDeletePassword('');
    setDeleteOtpChallenge(null);
    setDeleteOtpCode('');
    setDeleteError('');
  };

  const handleDeleteAccount = async (googleCredential = null) => {
    if (isDeleting) return;
    setDeleteError('');

    let payload;
    if (typeof googleCredential === 'string' && googleCredential.trim()) {
      payload = { credential: googleCredential.trim() };
    } else if (isGoogleOnlyAccount) {
      const cleanOtp = deleteOtpCode.replace(/\D/g, '');
      if (!deleteOtpChallenge?.challengeToken || cleanOtp.length !== 6) {
        setDeleteError('Request an email verification code and enter the 6-digit code, or re-verify with Google.');
        return;
      }
      payload = {
        challengeToken: deleteOtpChallenge.challengeToken,
        otp: cleanOtp,
      };
    } else {
      if (!deletePassword) {
        setDeleteError('Please enter your current password to confirm deletion.');
        return;
      }
      payload = { password: deletePassword };
    }

    setIsDeleting(true);
    try {
      const res = await userService.deleteAccount(payload);
      if (res.data?.success) {
        resetDeleteModal();
        clearLocalSession();
        toast.success(res.data?.message || 'Account permanently deleted.');
        navigate('/', { replace: true });
      }
    } catch (err) {
      console.error('Account deletion failed:', err);
      setDeleteError(err.response?.data?.message || 'Account deletion verification failed.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleThemeSelect = async (nextPref) => {
    const result = await setThemePreference(nextPref, { isAuthenticated });
    if (result.success) {
      const label =
        nextPref === 'auto'
          ? `Auto (Asia/Kolkata • ${result.activeTheme === 'light' ? 'Light' : 'Dark'})`
          : nextPref === 'light'
            ? 'Light'
            : 'Dark';
      toast.success(`Theme updated to ${label}`);
    } else {
      toast.error(result.message || 'Failed to save theme preference. Reverted changes.');
    }
  };

  return (
    <div className="max-w-5xl mx-auto py-2">
      {/* ─── Header ────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 pb-6 border-b border-sv-border/60">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-sv-card border border-sv-border flex items-center justify-center text-[#FF3038] shadow-sm">
            <SettingsIcon className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-black text-sv-text tracking-tight">Account Settings</h1>
            <p className="text-xs text-sv-text-muted mt-0.5">
              Customize your channel profile, security credentials, appearance, and playback options
            </p>
          </div>
        </div>

        {/* Quick Link to Public Channel */}
        {user?.username && (
          <Button
            to={`/@${user.username}`}
            variant="outline"
            size="sm"
            className="rounded-full self-start sm:self-auto"
          >
            View Public Channel
          </Button>
        )}
      </div>

      {/* ─── Tab Navigation Bar ────────────────────────────────── */}
      <div className="flex items-center gap-2 mb-8 overflow-x-auto pb-2 scrollbar-none border-b border-sv-border/60">
        <button
          type="button"
          onClick={() => selectTab('profile')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'profile'
              ? 'bg-[#FF3038] text-white shadow-lg shadow-[#FF3038]/20'
              : 'text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle'
          }`}
        >
          <User className="w-4 h-4" />
          <span>Profile & Channel</span>
        </button>

        <button
          type="button"
          onClick={() => selectTab('security')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'security'
              ? 'bg-[#FF3038] text-white shadow-lg shadow-[#FF3038]/20'
              : 'text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle'
          }`}
        >
          <Shield className="w-4 h-4" />
          <span>Security & Password</span>
        </button>

        <button
          type="button"
          onClick={() => selectTab('preferences')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'preferences'
              ? 'bg-[#FF3038] text-white shadow-lg shadow-[#FF3038]/20'
              : 'text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle'
          }`}
        >
          <Sliders className="w-4 h-4" />
          <span>Preferences</span>
        </button>

        <button
          type="button"
          onClick={() => selectTab('danger')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'danger'
              ? 'bg-red-600 text-white shadow-lg shadow-red-600/20'
              : 'text-sv-text-muted hover:text-red-500 hover:bg-red-500/10'
          }`}
        >
          <Trash2 className="w-4 h-4" />
          <span>Danger Zone</span>
        </button>
      </div>

      {/* ─── TAB 1: Profile & Channel ──────────────────────────── */}
      {activeTab === 'profile' && (
        <div className="space-y-8 animate-fade-in">
          {/* Upload Feedback */}
          {uploadSuccess && (
            <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 font-medium flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{uploadSuccess}</span>
            </div>
          )}
          {uploadError && (
            <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{uploadError}</span>
            </div>
          )}

          {/* Banner & Avatar Visual Card */}
          <div className="bg-sv-card border border-sv-border rounded-3xl overflow-hidden shadow-xl">
            {/* Banner preview */}
            <div className="h-40 sm:h-56 w-full bg-gradient-to-r from-slate-200 via-slate-100 to-slate-200 dark:from-zinc-900 dark:via-zinc-800 dark:to-zinc-900 relative group overflow-hidden">
              {resolveMediaUrl(user?.banner) ? (
                <img
                  src={resolveMediaUrl(user?.banner)}
                  alt="Channel Banner"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-sv-text-subtle">
                  <ImageIcon className="w-10 h-10 mb-1" />
                  <span className="text-xs">No banner uploaded</span>
                </div>
              )}

              {/* Banner Upload Button Overlay */}
              <div className="absolute top-4 right-4">
                <input
                  type="file"
                  ref={bannerInputRef}
                  onChange={handleBannerChange}
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => bannerInputRef.current?.click()}
                  disabled={bannerUploading}
                  className="px-3.5 py-2 rounded-xl bg-black/60 hover:bg-black/80 backdrop-blur-md text-white text-xs font-semibold flex items-center gap-2 border border-white/10 shadow-lg transition-transform active:scale-95 disabled:opacity-50"
                >
                  {bannerUploading ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#FF3038]" />
                  ) : (
                    <Camera className="w-4 h-4" />
                  )}
                  <span>Change Banner</span>
                </button>
              </div>
            </div>

            {/* Avatar Section */}
            <div className="px-6 pb-6 pt-0 relative flex flex-col sm:flex-row sm:items-end justify-between gap-4 -mt-12 sm:-mt-16">
              <div className="flex items-end gap-4">
                <div className="relative group shrink-0">
                  <Avatar
                    src={resolveMediaUrl(user?.avatar)}
                    name={user?.displayName || user?.username}
                    size="xl"
                    border
                    className="w-24 h-24 sm:w-28 sm:h-28 ring-4 ring-sv-card"
                  />
                  <input
                    type="file"
                    ref={avatarInputRef}
                    onChange={handleAvatarChange}
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => avatarInputRef.current?.click()}
                    disabled={avatarUploading}
                    className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white text-[10px] font-semibold transition-opacity"
                    title="Change Avatar"
                  >
                    {avatarUploading ? (
                      <Loader2 className="w-5 h-5 animate-spin text-[#FF3038]" />
                    ) : (
                      <>
                        <Camera className="w-5 h-5 mb-0.5" />
                        <span>Update</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="pb-1">
                  <h3 className="text-lg font-bold text-sv-text leading-tight">
                    {user?.displayName || user?.username}
                  </h3>
                  <p className="text-xs text-sv-text-muted">@{user?.username}</p>
                </div>
              </div>

              <div className="text-xs text-sv-text-subtle">
                Recommended: Avatar 400x400 • Banner 2560x424
              </div>
            </div>
          </div>

          {/* Profile Form */}
          <div className="bg-sv-card border border-sv-border rounded-3xl p-6 sm:p-8 shadow-xl">
            <h3 className="text-base font-bold text-sv-text mb-1">Basic Information</h3>
            <p className="text-xs text-sv-text-muted mb-6">
              This information will be displayed on your public channel and video pages
            </p>

            {profileSuccess && (
              <div className="mb-6 p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 font-medium flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{profileSuccess}</span>
              </div>
            )}
            {profileError && (
              <div className="mb-6 p-3.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{profileError}</span>
              </div>
            )}

            <form onSubmit={handleProfileSubmit} className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                {/* Display Name */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                    Display Name
                  </label>
                  <div className="relative flex items-center">
                    <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                      <User className="w-4 h-4" />
                    </div>
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Your Channel Name"
                      className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-4 py-2.5 outline-none transition-colors"
                    />
                  </div>
                </div>

                {/* Username */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                    Username Handle
                  </label>
                  <div className="relative flex items-center">
                    <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                      <AtSign className="w-4 h-4" />
                    </div>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/\s+/g, ''))}
                      placeholder="handle"
                      className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle rounded-xl pl-10 pr-4 py-2.5 outline-none transition-colors font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Email Address */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                  Email Address
                </label>
                <div className="relative flex items-center">
                  <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                    <Mail className="w-4 h-4" />
                  </div>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-4 py-2.5 outline-none transition-colors"
                  />
                </div>
              </div>

              {/* Bio */}
              <div className="space-y-1.5">
                <div className="flex justify-between items-center">
                  <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                    Channel Bio
                  </label>
                  <span className="text-[10px] text-sv-text-subtle">{bio.length} / 1000</span>
                </div>
                <textarea
                  rows={4}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Tell your viewers what your channel is about..."
                  maxLength={1000}
                  className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl p-3.5 outline-none transition-colors resize-none leading-relaxed"
                />
              </div>

              {/* Social Links */}
              <div className="pt-2 border-t border-sv-border/60 space-y-4">
                <h4 className="text-xs font-bold text-sv-text-secondary uppercase tracking-wider">
                  Social Links
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {/* Website */}
                  <div className="space-y-1">
                    <label className="block text-[11px] text-sv-text-muted">Website</label>
                    <div className="relative flex items-center">
                      <Globe className="w-3.5 h-3.5 text-sv-text-subtle absolute left-3 pointer-events-none" />
                      <input
                        type="url"
                        value={website}
                        onChange={(e) => setWebsite(e.target.value)}
                        placeholder="https://mysite.com"
                        className="w-full bg-sv-input border border-sv-border text-xs text-sv-text placeholder-sv-text-subtle rounded-xl pl-8 pr-3 py-2 outline-none focus:border-[#FF3038]"
                      />
                    </div>
                  </div>

                  {/* Twitter */}
                  <div className="space-y-1">
                    <label className="block text-[11px] text-sv-text-muted">Twitter / X</label>
                    <div className="relative flex items-center">
                      <Twitter className="w-3.5 h-3.5 text-sv-text-subtle absolute left-3 pointer-events-none" />
                      <input
                        type="text"
                        value={twitter}
                        onChange={(e) => setTwitter(e.target.value)}
                        placeholder="@username"
                        className="w-full bg-sv-input border border-sv-border text-xs text-sv-text placeholder-sv-text-subtle rounded-xl pl-8 pr-3 py-2 outline-none focus:border-[#FF3038]"
                      />
                    </div>
                  </div>

                  {/* Instagram */}
                  <div className="space-y-1">
                    <label className="block text-[11px] text-sv-text-muted">Instagram</label>
                    <div className="relative flex items-center">
                      <Instagram className="w-3.5 h-3.5 text-sv-text-subtle absolute left-3 pointer-events-none" />
                      <input
                        type="text"
                        value={instagram}
                        onChange={(e) => setInstagram(e.target.value)}
                        placeholder="@username"
                        className="w-full bg-sv-input border border-sv-border text-xs text-sv-text placeholder-sv-text-subtle rounded-xl pl-8 pr-3 py-2 outline-none focus:border-[#FF3038]"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Submit Profile */}
              <div className="pt-4 flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  isLoading={profileSaving}
                  disabled={profileSaving}
                  className="rounded-xl px-6 shadow-lg shadow-[#FF3038]/20"
                >
                  Save Profile Changes
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── TAB 2: Security & Password ────────────────────────── */}
      {activeTab === 'security' && (
        <div className="space-y-8 animate-fade-in max-w-4xl">
          <AccountSecurityPanel />

          <div className="bg-sv-card border border-sv-border rounded-3xl p-6 sm:p-8 shadow-xl max-w-2xl">
            <h3 className="text-base font-bold text-sv-text mb-1">Change Password</h3>
            {isGoogleOnlyAccount ? (
              <p className="text-xs text-sv-text-muted leading-relaxed">
                Your account signs in via Google OAuth and does not use a separate local password.
                Session revocation and security monitoring above still protect all active devices.
              </p>
            ) : (
              <>
                <p className="text-xs text-sv-text-muted mb-6">
                  Updating your password automatically signs out all active sessions across your devices.
                </p>

                {passwordSuccess && (
                  <div className="mb-6 p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300 font-medium flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{passwordSuccess}</span>
                  </div>
                )}
                {passwordError && (
                  <div className="mb-6 p-3.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{passwordError}</span>
                  </div>
                )}

                <form onSubmit={handlePasswordSubmit} className="space-y-4">
              {/* Current Password */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                  Current Password
                </label>
                <div className="relative flex items-center">
                  <Lock className="w-4 h-4 text-sv-text-muted absolute left-3.5 pointer-events-none" />
                  <input
                    type={showCurrentPassword ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-11 py-2.5 outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword((prev) => !prev)}
                    className="absolute right-3 p-1 rounded-lg text-sv-text-muted hover:text-sv-text"
                  >
                    {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* New Password */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                  New Password
                </label>
                <div className="relative flex items-center">
                  <Lock className="w-4 h-4 text-sv-text-muted absolute left-3.5 pointer-events-none" />
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-11 py-2.5 outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    className="absolute right-3 p-1 rounded-lg text-sv-text-muted hover:text-sv-text"
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {/* Strength Meter */}
                {newPassword && (
                  <div className="pt-1.5 space-y-1">
                    <div className="flex items-center gap-1.5 h-1.5 w-full">
                      {[1, 2, 3, 4].map((step) => (
                        <div
                          key={step}
                          className={`h-full flex-1 rounded-full transition-colors duration-300 ${
                            step <= newPasswordStrength.score
                              ? newPasswordStrength.color
                              : 'bg-sv-skeleton'
                          }`}
                        />
                      ))}
                    </div>
                    <div className="flex justify-between items-center text-[10px] text-sv-text-muted">
                      <span>Strength: {newPasswordStrength.label}</span>
                      <span>Min 8 chars</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Confirm New Password */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                  Confirm New Password
                </label>
                <div className="relative flex items-center">
                  <Lock className="w-4 h-4 text-sv-text-muted absolute left-3.5 pointer-events-none" />
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-11 py-2.5 outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    className="absolute right-3 p-1 rounded-lg text-sv-text-muted hover:text-sv-text"
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="pt-4 flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  isLoading={passwordSaving}
                  disabled={passwordSaving}
                  className="rounded-xl px-6"
                >
                  Update Password
                </Button>
              </div>
            </form>
              </>
            )}
          </div>
        </div>
      )}

      {/* ─── TAB 3: Preferences ────────────────────────────────── */}
      {activeTab === 'preferences' && (
        <div className="space-y-4 animate-fade-in max-w-3xl">
          {/* Theme & Visuals */}
          <div className="p-5 sm:p-6 rounded-3xl bg-sv-card border border-sv-border space-y-5 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-4">
                <div className="p-3 rounded-2xl bg-[#FF3038]/10 text-[#FF3038]">
                  <Palette className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-sv-text flex items-center gap-2">
                    <span>Platform Theme</span>
                    {themeSaving && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#FF3038]" />}
                  </h3>
                  <p className="text-xs text-sv-text-muted">
                    Syncs across sessions and devices. Auto uses Asia/Kolkata time (05:00–12:00 IST Light).
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 self-start sm:self-auto">
                <Badge variant={theme === 'light' ? 'warning' : 'accent'}>
                  Active: {theme === 'light' ? 'Light' : 'Dark'}
                </Badge>
                <span className="text-[11px] text-sv-text-subtle">
                  {themeSource === 'manual' ? 'Manual override' : 'Asia/Kolkata schedule'}
                </span>
              </div>
            </div>

            {themeError && (
              <div className="p-3 rounded-2xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{themeError}</span>
              </div>
            )}

            <div
              className="grid grid-cols-1 sm:grid-cols-3 gap-3"
              role="radiogroup"
              aria-label="Select Platform Theme"
            >
              {[
                {
                  id: 'auto',
                  title: 'Auto (Asia/Kolkata)',
                  desc: 'Light 05:00–12:00 IST, Dark otherwise',
                  Icon: Clock,
                  preview: (
                    <div className="h-10 rounded-lg border border-sv-border overflow-hidden flex">
                      <div className="w-1/2 bg-[#F8FAFC] p-1.5 flex flex-col justify-between">
                        <span className="w-5 h-1.5 rounded bg-[#FF3038]" />
                        <span className="w-8 h-1 rounded bg-slate-300" />
                      </div>
                      <div className="w-1/2 bg-[#0B0B0F] p-1.5 flex flex-col justify-between">
                        <span className="w-5 h-1.5 rounded bg-[#FF3038]" />
                        <span className="w-8 h-1 rounded bg-zinc-700" />
                      </div>
                    </div>
                  ),
                },
                {
                  id: 'light',
                  title: 'Light',
                  desc: 'Clean bright surfaces and crisp text',
                  Icon: Sun,
                  preview: (
                    <div className="h-10 rounded-lg border border-slate-200 bg-[#F8FAFC] p-1.5 flex flex-col justify-between">
                      <div className="flex items-center justify-between">
                        <span className="w-6 h-1.5 rounded bg-[#FF3038]" />
                        <span className="w-3 h-1.5 rounded bg-slate-300" />
                      </div>
                      <span className="w-14 h-1.5 rounded bg-slate-300" />
                    </div>
                  ),
                },
                {
                  id: 'dark',
                  title: 'Dark',
                  desc: 'Cinematic dark identity (#0B0B0F)',
                  Icon: Moon,
                  preview: (
                    <div className="h-10 rounded-lg border border-[#23232C] bg-[#0B0B0F] p-1.5 flex flex-col justify-between">
                      <div className="flex items-center justify-between">
                        <span className="w-6 h-1.5 rounded bg-[#FF3038]" />
                        <span className="w-3 h-1.5 rounded bg-zinc-700" />
                      </div>
                      <span className="w-14 h-1.5 rounded bg-zinc-700" />
                    </div>
                  ),
                },
              ].map((option) => {
                const selected = themePreference === option.id;
                const Icon = option.Icon;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={themeSaving}
                    onClick={() => handleThemeSelect(option.id)}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col gap-2.5 disabled:opacity-60 ${
                      selected
                        ? 'border-[#FF3038] bg-[#FF3038]/[0.07] ring-1 ring-[#FF3038]'
                        : 'border-sv-border bg-sv-surface-secondary/50 hover:border-sv-border-hover hover:bg-sv-subtle'
                    }`}
                  >
                    {option.preview}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Icon
                            className={`w-3.5 h-3.5 shrink-0 ${
                              selected ? 'text-[#FF3038]' : 'text-sv-text-muted'
                            }`}
                          />
                          <span className="text-xs font-bold text-sv-text truncate">
                            {option.title}
                          </span>
                        </div>
                        <p className="text-[11px] text-sv-text-muted mt-1 leading-snug">
                          {option.desc}
                        </p>
                      </div>
                      {selected && (
                        <span className="w-5 h-5 rounded-full bg-[#FF3038] text-white flex items-center justify-center shrink-0">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Real-Time Toast Notifications */}
          <div className="p-5 rounded-3xl bg-sv-card border border-sv-border flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="p-3 rounded-2xl bg-sv-subtle text-emerald-500">
                <Bell className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-sv-text">Real-Time Alerts</h3>
                <p className="text-xs text-sv-text-muted">
                  Show immediate toast popups when new comments, likes, or subscribers arrive
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={toggleToastAlerts}
              aria-label="Toggle real-time toast notifications"
              className={`w-12 h-6 flex items-center rounded-full p-1 transition-colors ${
                toastAlerts ? 'bg-[#FF3038]' : 'bg-slate-300 dark:bg-zinc-700'
              }`}
            >
              <div
                className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform ${
                  toastAlerts ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Autoplay Next Video */}
          <div className="p-5 rounded-3xl bg-sv-card border border-sv-border flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="p-3 rounded-2xl bg-sv-subtle text-blue-500">
                <Sliders className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-sv-text">Autoplay Next Video</h3>
                <p className="text-xs text-sv-text-muted">
                  Automatically start recommended videos when the current video ends
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={toggleAutoplay}
              aria-label="Toggle autoplay next video"
              className={`w-12 h-6 flex items-center rounded-full p-1 transition-colors ${
                autoplay ? 'bg-[#FF3038]' : 'bg-slate-300 dark:bg-zinc-700'
              }`}
            >
              <div
                className={`bg-white w-4 h-4 rounded-full shadow-md transform transition-transform ${
                  autoplay ? 'translate-x-6' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Default Playback Quality */}
          <div className="p-5 rounded-3xl bg-sv-card border border-sv-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-bold text-sv-text">Default Video Quality</h3>
              <p className="text-xs text-sv-text-muted">
                Choose preferred resolution for video streams
              </p>
            </div>
            <div className="flex items-center gap-2 bg-sv-surface-secondary p-1 rounded-xl border border-sv-border">
              {['auto', '1080p', '720p', '480p'].map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => changeDefaultQuality(q)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg capitalize transition-colors ${
                    defaultQuality === q
                      ? 'bg-[#FF3038] text-white'
                      : 'text-sv-text-muted hover:text-sv-text'
                  }`}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* Preferred Translation Language */}
          <div className="p-5 rounded-3xl bg-sv-card border border-sv-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="p-3 rounded-2xl bg-sv-subtle text-[#FF3038]">
                <Globe className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-sv-text flex items-center gap-2">
                  <span>Preferred Translation Language</span>
                  {langSaving && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#FF3038]" />}
                </h3>
                <p className="text-xs text-sv-text-muted">
                  Comments and discussion replies will automatically translate to this language
                </p>
              </div>
            </div>
            <select
              value={preferredLanguage}
              onChange={handleLanguageChange}
              disabled={langSaving}
              className="bg-sv-input border border-sv-border text-sv-text text-xs rounded-xl px-3 py-2.5 outline-none focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] transition-colors cursor-pointer"
            >
              {Object.entries(SUPPORTED_LANGUAGES).map(([code, name]) => (
                <option key={code} value={code} className="bg-sv-card text-sv-text">
                  {name} ({code})
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* ─── TAB 4: Danger Zone ────────────────────────────────── */}
      {activeTab === 'danger' && (
        <div className="space-y-6 animate-fade-in max-w-2xl">
          {/* Sign Out Card */}
          <div className="bg-sv-card border border-sv-border rounded-3xl p-6 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-sv-text">Sign Out</h3>
              <p className="text-xs text-sv-text-muted">
                End your active session on this device
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              leftIcon={LogOut}
              onClick={async () => {
                await logout();
                navigate('/');
              }}
              className="text-red-600 dark:text-red-400 hover:border-red-500/50"
            >
              Sign Out
            </Button>
          </div>

          {/* Permanent Account Deletion */}
          <div className="bg-red-500/5 border border-red-500/20 rounded-3xl p-6 sm:p-8">
            <h3 className="text-base font-bold text-red-600 dark:text-red-400 mb-1">Delete Account Permanently</h3>
            <p className="text-xs text-sv-text-muted leading-relaxed mb-6">
              Deleting your account is permanent. All your uploaded videos, channel comments, custom
              playlists, subscriber counts, and preferences will be permanently wiped. This action
              cannot be undone.
            </p>
            <Button
              variant="danger"
              size="md"
              leftIcon={Trash2}
              onClick={() => setDeleteModalOpen(true)}
              className="rounded-xl px-6"
            >
              Delete My Account
            </Button>
          </div>

          {/* Delete Confirmation Modal */}
          {deleteModalOpen && (
            <div className="fixed inset-0 bg-black/60 dark:bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4 animate-fade-in">
              <div className="bg-sv-elevated border border-red-500/30 rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl">
                <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-500 dark:text-red-400 mx-auto mb-4">
                  <Trash2 className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-bold text-sv-text text-center mb-1">
                  Are you absolutely sure?
                </h3>
                <p className="text-xs text-sv-text-muted text-center mb-6 leading-relaxed">
                  {isGoogleOnlyAccount
                    ? 'Verify your identity via Email OTP or fresh Google Sign-In to confirm permanent account deletion.'
                    : 'Please enter your password to confirm permanent account deletion.'}
                </p>

                {deleteError && (
                  <div className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{deleteError}</span>
                  </div>
                )}

                <div className="space-y-4">
                  {isGoogleOnlyAccount ? (
                    <>
                      <div className="p-3.5 rounded-2xl bg-sv-surface-secondary border border-sv-border space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-sv-text">
                            Option 1: Email Verification Code
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            isLoading={deleteOtpSending}
                            disabled={deleteOtpSending || isDeleting}
                            onClick={handleSendDeleteOtp}
                          >
                            {deleteOtpChallenge ? 'Resend Code' : 'Send Code'}
                          </Button>
                        </div>

                        {deleteOtpChallenge?.maskedDestination && (
                          <p className="text-[11px] text-sv-text-muted">
                            Code sent to <strong className="text-sv-text">{deleteOtpChallenge.maskedDestination}</strong>
                          </p>
                        )}

                        {deleteOtpChallenge && (
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            placeholder="Enter 6-digit code"
                            value={deleteOtpCode}
                            onChange={(e) => setDeleteOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            disabled={isDeleting}
                            className="w-full bg-sv-input border border-sv-border text-sm text-sv-text font-mono tracking-widest text-center rounded-xl px-4 py-2.5 outline-none focus:border-[#FF3038]"
                          />
                        )}
                      </div>

                      {import.meta.env.VITE_GOOGLE_CLIENT_ID && (
                        <div className="space-y-2">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-center text-sv-text-subtle">
                            Or re-verify directly with Google
                          </div>
                          <GoogleLoginButton
                            isLoading={isDeleting}
                            onSuccess={(credential) => handleDeleteAccount(credential)}
                            onError={(err) => setDeleteError(err?.message || 'Google re-verification failed.')}
                          />
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="space-y-1">
                      <label className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider">
                        Account Password
                      </label>
                      <input
                        type="password"
                        placeholder="••••••••"
                        value={deletePassword}
                        onChange={(e) => setDeletePassword(e.target.value)}
                        className="w-full bg-sv-input border border-sv-border text-sm text-sv-text rounded-xl px-4 py-2.5 outline-none focus:border-[#FF3038]"
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-3 pt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isDeleting}
                      onClick={resetDeleteModal}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      isLoading={isDeleting}
                      disabled={
                        isDeleting ||
                        (isGoogleOnlyAccount
                          ? !deleteOtpChallenge || deleteOtpCode.length !== 6
                          : !deletePassword)
                      }
                      onClick={() => handleDeleteAccount()}
                    >
                      Permanently Delete
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
