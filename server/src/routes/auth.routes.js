import { Router } from 'express';
import {
  register,
  login,
  googleAuth,
  verifyLoginOtp,
  resendLoginOtp,
  logout,
  logoutAllSessions,
  getMySessions,
  revokeMySession,
  getMyTrustedDevices,
  updateTrustedDevicePreferences,
  revokeMyTrustedDevice,
  getMyLoginHistory,
  refreshToken,
  getMe,
  changePassword,
  forgotPassword,
  resetPassword,
} from '../controllers/auth.controller.js';
import { protect, optionalAuth } from '../middleware/auth.middleware.js';

const router = Router();

router.post('/register', register);
router.post('/login', login);
router.post('/google', googleAuth);
router.post('/otp/verify', verifyLoginOtp);
router.post('/otp/resend', resendLoginOtp);
router.post('/logout', optionalAuth, logout);
router.post('/logout-all', protect, logoutAllSessions);
router.get('/sessions', protect, getMySessions);
router.delete('/sessions/:sid', protect, revokeMySession);
router.get('/trusted-devices', protect, getMyTrustedDevices);
router.patch('/trusted-devices/preferences', protect, updateTrustedDevicePreferences);
router.delete('/trusted-devices/:deviceId', protect, revokeMyTrustedDevice);
router.get('/login-history', protect, getMyLoginHistory);
router.post('/refresh', refreshToken);
router.get('/me', protect, getMe);
router.patch('/change-password', protect, changePassword);
router.post('/forgot-password', forgotPassword);
router.post('/reset-password/:token', resetPassword);

export default router;
