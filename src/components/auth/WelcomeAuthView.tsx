import React, { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  Sparkles,
  Lock,
  Mail,
  User,
  Phone,
  AlertCircle,
  KeyRound,
  ShieldCheck,
  Eye,
  EyeOff,
} from 'lucide-react';

export const WelcomeAuthView: React.FC = () => {
  const {
    signIn,
    signUpCustomer,
    signUpStaff,
    completeVerifiedSignup,
    awaitingEmailVerification,
    requestPasswordReset,
    authError,
    clearError,
    loading
  } = useAuth();

  const [mode, setMode] = useState<'signin' | 'register_customer' | 'staff_login'>('signin');
  const [staffAction, setStaffAction] = useState<'login' | 'register'>('login');

  // Form Fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [hairType, setHairType] = useState('4C - High Density Coily');
  const [inviteCode, setInviteCode] = useState('');
  const [enrollmentCode, setEnrollmentCode] = useState('');
  const [publicSalonId, setPublicSalonId] = useState('');
  const [enrollmentSalon, setEnrollmentSalon] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [resetMessage, setResetMessage] = useState<{ tone: 'neutral' | 'error'; text: string } | null>(null);
  const showForgotPassword = mode === 'signin' || (mode === 'staff_login' && staffAction === 'login');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('staffInvite');
    if (code) {
      setInviteCode(code.trim().toUpperCase());
      setMode('staff_login');
      setStaffAction('register');
    }
    const salonLink = params.get('salonLink');
    if (salonLink) {
      const normalized = salonLink.trim().toUpperCase();
      setEnrollmentCode(normalized);
      setMode('register_customer');
      fetch(`/api/enrollment/links/${encodeURIComponent(normalized)}`)
        .then((response) => response.ok ? response.json() : null)
        .then((payload) => setEnrollmentSalon(payload?.salonName || null))
        .catch(() => setEnrollmentSalon(null));
    }
    const publicSalon = params.get('salon');
    if (publicSalon && !salonLink) {
      const normalized = publicSalon.trim();
      setPublicSalonId(normalized);
      setMode('register_customer');
      fetch(`/api/public/salons/${encodeURIComponent(normalized)}`)
        .then((response) => response.ok ? response.json() : null)
        .then((payload) => {
          if (!payload?.salonId) {
            setPublicSalonId('');
            setEnrollmentSalon(null);
            return;
          }
          setEnrollmentSalon(payload.salonName || null);
        })
        .catch(() => {
          setPublicSalonId('');
          setEnrollmentSalon(null);
        });
    }
  }, []);

  const HAIR_TYPES = [
    '4C - High Density Coily',
    '4B - Kinky Coily',
    '4A - Soft Coily',
    '3C - Deep Curls',
    '3B/3A - Curly / Waves',
    'Locs & Sisterlocks',
    'Relaxed / Straightened',
    'Transitioning to Natural'
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setResetMessage(null);
    clearError();

    try {
      if (mode === 'signin') {
        await signIn(email, password);
      } else if (mode === 'register_customer') {
        await signUpCustomer({
          email,
          pass: password,
          name: fullName,
          phone,
          hairType,
          enrollmentCode: publicSalonId ? undefined : enrollmentCode,
          publicSalonId: publicSalonId || undefined,
        });
      } else if (mode === 'staff_login') {
        if (staffAction === 'login') {
          await signIn(email, password);
        } else {
          await signUpStaff({
            email,
            pass: password,
            name: fullName,
            phone,
            inviteCode
          });
        }
      }
    } catch (err) {
      console.error("Auth action error:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleForgotPassword = async () => {
    if (isResetting || isSubmitting) return;
    setIsResetting(true);
    setResetMessage(null);
    clearError();
    try {
      const result = await requestPasswordReset(email);
      setResetMessage({
        tone: result.status === 'sent' ? 'neutral' : 'error',
        text: result.message,
      });
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF8F5] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 relative overflow-hidden">
      
      {/* Background Decorative Glow */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-7xl h-96 bg-gradient-to-b from-[#B68A4C]/10 via-[#8B5E34]/5 to-transparent blur-3xl pointer-events-none" />

      <div className="sm:mx-auto sm:w-full sm:max-w-md relative z-10 space-y-6">
        
        {/* Salon Branding Header */}
        <div className="text-center space-y-3">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-[#2D2D2D] border-2 border-[#B68A4C] shadow-lg text-[#B68A4C] font-serif font-bold text-2xl tracking-widest">
            TL
          </div>
          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight text-[#2D2D2D]">
            TRUE LENGTHS
          </h1>
          <p className="text-xs uppercase tracking-widest text-[#8B5E34] font-semibold">
            LUXURY HAIR CARE & SALON OS
          </p>
        </div>

        {/* Auth Box */}
        <div className="bg-white border border-[#B68A4C]/30 shadow-2xl rounded-3xl p-6 sm:p-8 space-y-6">
          
          {/* Navigation Tabs */}
          <div className="flex rounded-2xl bg-[#F4F1EC] p-1 border border-[#B68A4C]/20 text-xs font-semibold">
            <button
              type="button"
              onClick={() => { setMode('signin'); setResetMessage(null); clearError(); }}
              className={`flex-1 py-2 rounded-xl transition-all cursor-pointer ${
                mode === 'signin'
                  ? 'bg-[#8B5E34] text-[#FAF8F5] shadow-sm'
                  : 'text-[#2D2D2D] hover:text-[#8B5E34]'
              }`}
            >
              Sign In
            </button>

            <button
              type="button"
              onClick={() => { setMode('register_customer'); setResetMessage(null); clearError(); }}
              className={`flex-1 py-2 rounded-xl transition-all cursor-pointer ${
                mode === 'register_customer'
                  ? 'bg-[#8B5E34] text-[#FAF8F5] shadow-sm'
                  : 'text-[#2D2D2D] hover:text-[#8B5E34]'
              }`}
            >
              Create Account
            </button>

            <button
              type="button"
              onClick={() => { setMode('staff_login'); setResetMessage(null); clearError(); }}
              className={`flex-1 py-2 rounded-xl transition-all cursor-pointer ${
                mode === 'staff_login'
                  ? 'bg-[#2D2D2D] text-[#B68A4C] shadow-sm'
                  : 'text-[#2D2D2D] hover:text-[#8B5E34]'
              }`}
            >
              Staff Portal
            </button>
          </div>

          {/* Mode Description Banner */}
          <div className="bg-[#FAF8F5] p-3 rounded-2xl border border-[#B68A4C]/20 text-xs text-[#8B5E34] flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#B68A4C] shrink-0" />
            {mode === 'signin' && (
              <span>Sign in with your email and password to access your appointments & rewards.</span>
            )}
            {mode === 'register_customer' && (
              <span>
                {enrollmentSalon
                  ? `Create your customer account for ${enrollmentSalon}.`
                  : publicSalonId
                    ? 'Create your customer account from this salon’s public booking URL.'
                    : 'Create your customer account with the salon booking link or invitation from that salon.'}
              </span>
            )}
            {mode === 'staff_login' && (
              <span>
                {staffAction === 'login'
                  ? 'Stylist & Salon Owner Portal. Sign in with your existing staff account.'
                  : 'Create a stylist account with the one-time invitation from the salon owner.'}
              </span>
            )}
          </div>

          {awaitingEmailVerification && (
            <div className="bg-[#FAF8F5] border border-[#B68A4C]/30 text-[#2D2D2D] text-xs p-3 rounded-2xl space-y-2">
              <p>Verify this email address, then finish creating the salon profile. Unverified accounts cannot join a salon or consume a staff invitation.</p>
              <button
                type="button"
                onClick={async () => {
                  setIsSubmitting(true);
                  clearError();
                  try {
                    await completeVerifiedSignup();
                  } catch (err) {
                    console.error('Verified signup completion error:', err);
                  } finally {
                    setIsSubmitting(false);
                  }
                }}
                className="w-full py-2 rounded-xl bg-[#2D2D2D] text-[#B68A4C] text-xs font-bold"
              >
                I verified my email
              </button>
            </div>
          )}

          {/* Error Banner */}
          {authError && (
            <div className="bg-red-50 border border-red-200 text-red-700 text-xs p-3 rounded-2xl flex items-start justify-between gap-2 animate-in fade-in">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
              <button
                type="button"
                onClick={clearError}
                className="text-red-500 hover:text-red-800 font-bold"
              >
                ✕
              </button>
            </div>
          )}

          {/* Auth Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            
            {mode === 'staff_login' && (
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#F4F1EC] p-1 border border-[#B68A4C]/20">
                <button
                  type="button"
                  onClick={() => { setStaffAction('login'); setResetMessage(null); clearError(); }}
                  className={`py-2 rounded-lg text-xs font-semibold transition-all ${staffAction === 'login' ? 'bg-white text-[#2D2D2D] shadow-sm' : 'text-gray-500'}`}
                >
                  Staff Sign In
                </button>
                <button
                  type="button"
                  onClick={() => { setStaffAction('register'); setResetMessage(null); clearError(); }}
                  className={`py-2 rounded-lg text-xs font-semibold transition-all ${staffAction === 'register' ? 'bg-[#2D2D2D] text-[#B68A4C] shadow-sm' : 'text-gray-500'}`}
                >
                  Register with Invite
                </button>
              </div>
            )}

            {(mode === 'register_customer' || (mode === 'staff_login' && staffAction === 'register')) && (
              <div>
                <label className="block text-xs font-semibold text-[#2D2D2D] mb-1">Full Name</label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#8B5E34] absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    required={mode === 'register_customer' || staffAction === 'register'}
                    placeholder="Your full name"
                    className="w-full pl-9 pr-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34]"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="login-email" className="block text-xs font-semibold text-[#2D2D2D] mb-1">Email Address</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#8B5E34] absolute left-3 top-2.5" />
                <input
                  id="login-email"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setResetMessage(null);
                  }}
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                  className="w-full pl-9 pr-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-semibold text-[#2D2D2D] mb-1">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#8B5E34] absolute left-3 top-2.5" />
                <input
                  id="login-password"
                  type={passwordVisible ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete={showForgotPassword ? 'current-password' : 'new-password'}
                  placeholder="••••••••"
                  className="w-full pl-9 pr-10 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34]"
                />
                <button
                  type="button"
                  onClick={() => setPasswordVisible((visible) => !visible)}
                  aria-label={passwordVisible ? 'Hide password' : 'Show password'}
                  aria-pressed={passwordVisible}
                  aria-controls="login-password"
                  className="absolute right-2 top-1.5 p-1 rounded-md text-[#8B5E34] hover:text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34]"
                >
                  {passwordVisible ? (
                    <EyeOff className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Eye className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {showForgotPassword && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleForgotPassword}
                  disabled={isResetting || isSubmitting}
                  className="text-xs font-semibold text-[#8B5E34] hover:text-[#2D2D2D] underline-offset-2 hover:underline disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isResetting ? 'Sending reset message...' : 'Forgot password?'}
                </button>
              </div>
            )}

            {showForgotPassword && resetMessage && (
              <p
                role={resetMessage.tone === 'error' ? 'alert' : 'status'}
                className={`text-xs p-3 rounded-2xl border ${
                  resetMessage.tone === 'error'
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-[#FAF8F5] border-[#B68A4C]/20 text-[#8B5E34]'
                }`}
              >
                {resetMessage.text}
              </p>
            )}

            {(mode === 'register_customer' || (mode === 'staff_login' && staffAction === 'register')) && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-[#2D2D2D] mb-1">Phone Number (Optional)</label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-[#8B5E34] absolute left-3 top-2.5" />
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="(555) 234-5678"
                      className="w-full pl-9 pr-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34]"
                    />
                  </div>
                </div>

                {mode === 'register_customer' && publicSalonId && <div>
                  <label className="block text-xs font-semibold text-[#2D2D2D] mb-1">Public salon</label>
                  <input
                    type="text"
                    value={publicSalonId}
                    readOnly
                    className="w-full px-3 py-2 bg-[#F4F1EC] border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D]"
                  />
                  <p className="text-[10px] text-gray-500 mt-1">
                    This public salon URL creates a customer account only. Existing accounts keep their current salon.
                  </p>
                </div>}

                {mode === 'register_customer' && !publicSalonId && <div>
                  <label className="block text-xs font-semibold text-[#2D2D2D] mb-1">Salon booking link or invitation</label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-[#B68A4C] absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={enrollmentCode}
                      onChange={(e) => setEnrollmentCode(e.target.value.toUpperCase())}
                      placeholder="BK-XXXXXXXX"
                      required
                      className="w-full pl-9 pr-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34]"
                    />
                  </div>
                  <p className="text-[10px] text-gray-500 mt-1">
                    Membership is assigned by the salon that issued this link. Existing accounts keep their current salon.
                  </p>
                </div>}

                {mode === 'register_customer' && <div>
                  <label className="block text-xs font-semibold text-[#2D2D2D] mb-1">Hair Type / Texture</label>
                  <select
                    value={hairType}
                    onChange={(e) => setHairType(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34] cursor-pointer"
                  >
                    {HAIR_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>}
              </>
            )}

            {mode === 'staff_login' && staffAction === 'register' && (
              <div className="pt-1">
                <label className="block text-xs font-semibold text-[#2D2D2D] mb-1">
                  Owner Stylist Invitation Code
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-[#B68A4C] absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    placeholder="TL-XXXXXXXX"
                    required
                    className="w-full pl-9 pr-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs text-[#2D2D2D] focus:outline-none focus:ring-2 focus:ring-[#8B5E34]"
                  />
                </div>
                <p className="text-[10px] text-gray-500 mt-1">
                  The code must match the email address invited by the owner. New accounts remain pending until approved.
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || loading}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#8B5E34] to-[#B68A4C] text-[#FAF8F5] text-xs font-bold shadow-md hover:opacity-95 transition-all cursor-pointer flex items-center justify-center gap-2 mt-2"
            >
              {isSubmitting ? (
                <span>Authenticating...</span>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  {mode === 'signin' && 'Sign In'}
                  {mode === 'register_customer' && 'Create Customer Account'}
                  {mode === 'staff_login' && (staffAction === 'login' ? 'Staff Sign In' : 'Create Stylist Account')}
                </>
              )}
            </button>

          </form>

        </div>

        {/* Security Footer Note */}
        <p className="text-center text-[10px] text-gray-500 max-w-xs mx-auto">
          Protected by Firebase Role-Based Security Rules & Firestore Document Controls.
        </p>

      </div>
    </div>
  );
};
