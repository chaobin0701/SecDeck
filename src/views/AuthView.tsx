import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { ApiError, apiClient } from '../lib/api-client';
import { ApiSetupStatus } from '../types/api';

interface AuthViewProps {
  onAuthenticated: () => Promise<void>;
  initialMessage?: string | null;
}

export const AuthView: React.FC<AuthViewProps> = ({
  onAuthenticated,
  initialMessage,
}) => {
  const [checkingServer, setCheckingServer] = useState(true);
  const [liveOk, setLiveOk] = useState<boolean | null>(null);
  const [initialized, setInitialized] = useState<boolean>(true);
  const [serverError, setServerError] = useState<string | null>(null);

  // Login form (never prefilled with hardcoded credentials)
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Initial setup form (only shown if initialized === false)
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupWorkspace, setSetupWorkspace] = useState('SecDeck');

  // Optional MFA challenge over same-origin authentication
  const [mfaStep, setMfaStep] = useState<'none' | 'totp' | 'backup'>('none');
  const [mfaCode, setMfaCode] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialMessage || null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const probeBackend = useCallback(async () => {
    setCheckingServer(true);
    setServerError(null);
    try {
      await apiClient.get('/health/live', true);
      setLiveOk(true);
      const setup = await apiClient.get<ApiSetupStatus>('/api/v1/setup', true);
      setInitialized(Boolean(setup?.initialized));
    } catch (err) {
      setLiveOk(false);
      const message =
        err instanceof ApiError
          ? `${err.message} (${err.code})`
          : '无法连接到后端服务器，请确认本地服务已经启动';
      setServerError(message);
    } finally {
      setCheckingServer(false);
    }
  }, []);

  useEffect(() => {
    probeBackend();
  }, [probeBackend]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    const identifier = loginIdentifier.trim();
    if (!identifier || !password) {
      setErrorMsg('请输入账号或邮箱与登录密码');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.login(identifier, password);
      if (res?.twoFactorRedirect) {
        setMfaStep('totp');
        setMfaCode('');
        setInfoMsg('请输入双因素认证 (MFA) 动态验证码');
        return;
      }
      await onAuthenticated();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401 || err.code === 'INVALID_EMAIL_OR_PASSWORD') {
          setErrorMsg('账号、邮箱或密码错误，请核对凭证后重试');
        } else {
          setErrorMsg(`${err.message}${err.code ? ` (${err.code})` : ''}`);
        }
      } else {
        setErrorMsg('登录请求异常，请检查网络或服务端状态');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!mfaCode.trim()) {
      setErrorMsg('请输入验证码');
      return;
    }
    setSubmitting(true);
    try {
      if (mfaStep === 'totp') {
        await apiClient.verifyTotp(mfaCode.trim(), false);
      } else {
        await apiClient.verifyBackupCode(mfaCode.trim());
      }
      await onAuthenticated();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'MFA 验证失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!setupName.trim() || !setupEmail.trim() || password.length < 12) {
      setErrorMsg('请填写管理员姓名、邮箱，且密码长度需为 12 至 128 位');
      return;
    }
    setSubmitting(true);
    try {
      await apiClient.post(
        '/api/v1/setup',
        {
          name: setupName.trim(),
          email: setupEmail.trim(),
          password,
          workspaceName: setupWorkspace.trim() || 'SecDeck',
        },
        true
      );
      setInitialized(true);
      await apiClient.login(setupName.trim(), password);
      await onAuthenticated();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : '初始化工作空间失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-[100dvh] w-full overflow-hidden bg-gradient-to-br from-[#f4f8ff] via-[#eef5ff] to-[#e6f0ff] text-slate-900 flex flex-col justify-between p-4 sm:p-8 selection:bg-sky-500/20 selection:text-sky-900">
      <style>{`
        @keyframes secdeckRadarSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes secdeckBlip {
          0%, 100% { opacity: 0.25; transform: scale(0.9); }
          45% { opacity: 1; transform: scale(1.25); }
        }
        @keyframes secdeckScanY {
          0% { transform: translateY(-100%); opacity: 0; }
          15% { opacity: 0.35; }
          85% { opacity: 0.35; }
          100% { transform: translateY(100vh); opacity: 0; }
        }
        .secdeck-radar-sweep {
          transform-origin: 340px 340px;
          animation: secdeckRadarSpin 11s linear infinite;
        }
        .secdeck-blip-1 { transform-origin: 548px 186px; animation: secdeckBlip 4.5s ease-in-out infinite; }
        .secdeck-blip-2 { transform-origin: 126px 218px; animation: secdeckBlip 5.8s ease-in-out 1.4s infinite; }
        .secdeck-blip-3 { transform-origin: 534px 488px; animation: secdeckBlip 5.2s ease-in-out 2.6s infinite; }
        .secdeck-blip-4 { transform-origin: 148px 472px; animation: secdeckBlip 6.4s ease-in-out 0.8s infinite; }
        .secdeck-scanline { animation: secdeckScanY 11s linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .secdeck-radar-sweep, .secdeck-blip-1, .secdeck-blip-2, .secdeck-blip-3, .secdeck-blip-4, .secdeck-scanline {
            animation: none !important;
          }
        }
      `}</style>

      {/* Ambient Blue-White Tactical Grid & Radial Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 50%, rgba(14, 165, 233, 0.14), transparent 55%), radial-gradient(circle at 82% 16%, rgba(37, 99, 235, 0.1), transparent 44%), linear-gradient(rgba(37, 99, 235, 0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(37, 99, 235, 0.045) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 100% 100%, 40px 40px, 40px 40px',
        }}
      />
      <div
        aria-hidden="true"
        className="secdeck-scanline pointer-events-none fixed inset-x-0 top-0 h-28 bg-gradient-to-b from-transparent via-sky-400/[0.08] to-transparent"
      />

      {/* Centered Giant Backdrop Tactical Radar */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 flex items-center justify-center overflow-hidden"
      >
        <svg
          viewBox="0 0 680 680"
          className="w-[620px] h-[620px] sm:w-[760px] sm:h-[760px] lg:w-[860px] lg:h-[860px] opacity-90"
        >
          <defs>
            <radialGradient id="secdeckRadarGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.14" />
              <stop offset="60%" stopColor="#2563eb" stopOpacity="0.04" />
              <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="secdeckSweepGrad" x1="50%" y1="50%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#0284c7" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
          </defs>

          <circle cx="340" cy="340" r="326" fill="url(#secdeckRadarGlow)" />

          {/* Concentric Range Rings */}
          <circle cx="340" cy="340" r="312" fill="none" stroke="rgba(14,165,233,0.24)" strokeWidth="1" strokeDasharray="3 6" />
          <circle cx="340" cy="340" r="248" fill="none" stroke="rgba(37,99,235,0.18)" strokeWidth="1" />
          <circle cx="340" cy="340" r="184" fill="none" stroke="rgba(14,165,233,0.16)" strokeWidth="1" strokeDasharray="2 5" />
          <circle cx="340" cy="340" r="118" fill="none" stroke="rgba(37,99,235,0.2)" strokeWidth="1" />

          {/* Crosshair Axes */}
          <line x1="340" y1="20" x2="340" y2="660" stroke="rgba(37,99,235,0.14)" strokeWidth="1" />
          <line x1="20" y1="340" x2="660" y2="340" stroke="rgba(37,99,235,0.14)" strokeWidth="1" />
          <line x1="120" y1="120" x2="560" y2="560" stroke="rgba(14,165,233,0.08)" strokeWidth="1" />
          <line x1="560" y1="120" x2="120" y2="560" stroke="rgba(14,165,233,0.08)" strokeWidth="1" />

          {/* Outer Graph Links */}
          <g stroke="rgba(14,165,233,0.22)" strokeWidth="1" strokeDasharray="2 4">
            <line x1="340" y1="340" x2="548" y2="186" />
            <line x1="340" y1="340" x2="126" y2="218" />
            <line x1="340" y1="340" x2="534" y2="488" />
            <line x1="126" y1="218" x2="148" y2="472" />
          </g>

          {/* Rotating Radar Sweep Beam */}
          <g className="secdeck-radar-sweep">
            <path
              d="M340,340 L340,28 A312,312 0 0,1 580,140 Z"
              fill="url(#secdeckSweepGrad)"
            />
            <line
              x1="340"
              y1="340"
              x2="340"
              y2="28"
              stroke="#0284c7"
              strokeWidth="1.5"
              strokeOpacity="0.65"
            />
          </g>

          {/* Orbiting Blips outside the centered card */}
          <g className="secdeck-blip-1">
            <circle cx="548" cy="186" r="12" fill="rgba(14,165,233,0.18)" />
            <circle cx="548" cy="186" r="3.5" fill="#0284c7" />
          </g>
          <g className="secdeck-blip-2">
            <circle cx="126" cy="218" r="10" fill="rgba(37,99,235,0.18)" />
            <circle cx="126" cy="218" r="3.2" fill="#2563eb" />
          </g>
          <g className="secdeck-blip-3">
            <circle cx="534" cy="488" r="12" fill="rgba(14,165,233,0.18)" />
            <circle cx="534" cy="488" r="3.5" fill="#0ea5e9" />
          </g>
          <g className="secdeck-blip-4">
            <circle cx="148" cy="472" r="9" fill="rgba(37,99,235,0.16)" />
            <circle cx="148" cy="472" r="3" fill="#3b82f6" />
          </g>

          {/* Azimuth Labels */}
          <text x="340" y="16" textAnchor="middle" fill="rgba(51,65,85,0.45)" fontSize="10" fontFamily="monospace">000°</text>
          <text x="668" y="343" textAnchor="middle" fill="rgba(51,65,85,0.45)" fontSize="10" fontFamily="monospace">090°</text>
          <text x="340" y="674" textAnchor="middle" fill="rgba(51,65,85,0.45)" fontSize="10" fontFamily="monospace">180°</text>
          <text x="12" y="343" textAnchor="middle" fill="rgba(51,65,85,0.45)" fontSize="10" fontFamily="monospace">270°</text>
        </svg>
      </div>

      {/* Top HUD Header */}
      <header className="relative z-10 max-w-6xl w-full mx-auto flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-white/95 border border-sky-200 p-1.5 flex items-center justify-center shadow-[0_6px_20px_-6px_rgba(14,116,244,0.28)]">
            <img
              src="/assets/secdeck/secdeck-shield-blue-fade.png?v=4"
              alt="SecDeck"
              className="w-full h-full object-contain"
            />
          </div>
          <div>
            <div className="font-display text-[20px] font-extrabold tracking-tight text-slate-900 leading-none">
              Sec<span className="text-sky-600">Deck</span>
            </div>
            <div className="mt-1 text-[11px] font-medium tracking-wider text-sky-700/80 hidden sm:block">
              智能安全渗透与治理工作台
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="hidden md:inline-flex text-[11.5px] font-medium text-slate-600 px-3 py-1 rounded-full border border-sky-200/80 bg-white/80 backdrop-blur-md shadow-2xs">
            全链路加密会话
          </span>
          <div
            className={`px-3 py-1.5 rounded-full border text-[11.5px] font-medium inline-flex items-center gap-2 backdrop-blur-md shadow-2xs ${
              checkingServer
                ? 'bg-white/80 border-slate-200 text-slate-500'
                : liveOk
                  ? 'bg-sky-50/90 border-sky-200 text-sky-700'
                  : 'bg-rose-50/90 border-rose-200 text-rose-700'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                checkingServer
                  ? 'bg-slate-400 animate-pulse'
                  : liveOk
                    ? 'bg-sky-500 shadow-[0_0_8px_#0ea5e9]'
                    : 'bg-rose-500'
              }`}
            />
            <span>
              {checkingServer
                ? '检测服务中...'
                : liveOk
                  ? '服务端在线'
                  : '后端连接失败'}
            </span>
          </div>
        </div>
      </header>

      {/* Center Floating Authentication Deck */}
      <main className="relative z-10 w-full max-w-[440px] mx-auto my-8 space-y-5">
        <div className="relative rounded-2xl bg-white/90 backdrop-blur-2xl border border-sky-200/80 shadow-[0_24px_70px_-20px_rgba(14,116,244,0.2),0_4px_20px_-4px_rgba(15,23,42,0.06)] p-6 sm:p-8 space-y-6 overflow-hidden">
          {/* Top 1px Sky Highlight Line */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-sky-500/80 to-transparent"
          />
          {/* Tactical Corner Brackets */}
          <span aria-hidden="true" className="pointer-events-none absolute top-2.5 left-2.5 w-2.5 h-2.5 border-t border-l border-sky-400/60" />
          <span aria-hidden="true" className="pointer-events-none absolute top-2.5 right-2.5 w-2.5 h-2.5 border-t border-r border-sky-400/60" />
          <span aria-hidden="true" className="pointer-events-none absolute bottom-2.5 left-2.5 w-2.5 h-2.5 border-b border-l border-sky-400/60" />
          <span aria-hidden="true" className="pointer-events-none absolute bottom-2.5 right-2.5 w-2.5 h-2.5 border-b border-r border-sky-400/60" />

          {/* Card Brand & Title */}
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-sky-50 to-white border border-sky-200 p-1.5 shrink-0 flex items-center justify-center shadow-xs">
              <img
                src="/assets/secdeck/secdeck-shield-blue-fade.png?v=4"
                alt="SecDeck Core"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="space-y-1 min-w-0">
              <div className="text-[11px] font-semibold tracking-wider text-sky-600">
                {!initialized
                  ? '工作空间初始化'
                  : mfaStep !== 'none'
                    ? '双重身份验证'
                    : '安全工作台接入'}
              </div>
              <h1 className="font-display text-[22px] font-bold tracking-tight text-slate-900 leading-tight">
                {!initialized
                  ? '初始化 SecDeck 工作空间'
                  : mfaStep !== 'none'
                    ? '输入双因素验证码'
                    : '登录安全渗透工作台'}
              </h1>
              {(!initialized || mfaStep !== 'none') && (
                <p className="text-[12.5px] text-slate-500">
                  {!initialized
                    ? '创建首个管理员账号以启用控制台。'
                    : '输入 6 位动态验证码或备用恢复码。'}
                </p>
              )}
            </div>
          </div>

          {serverError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-[12px] text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
              <div className="flex-1 space-y-1">
                <div className="font-semibold">无法连接到后端接口</div>
                <div className="text-[11px] opacity-85">{serverError}</div>
                <button
                  type="button"
                  onClick={probeBackend}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 underline cursor-pointer pt-0.5"
                >
                  <RefreshCw className="w-3 h-3" /> 重新检测
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-[12px] text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && (
            <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-[12px] text-sky-800 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-sky-600" />
              <span>{infoMsg}</span>
            </div>
          )}

          {/* Setup Form */}
          {!initialized && (
            <form onSubmit={handleSetupSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[12px] font-semibold text-slate-700">
                  工作空间名称
                </label>
                <input
                  type="text"
                  value={setupWorkspace}
                  onChange={(e) => setSetupWorkspace(e.target.value)}
                  required
                  placeholder="SecDeck"
                  className="w-full h-10.5 px-3.5 rounded-xl bg-slate-50/80 border border-slate-200 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[12px] font-semibold text-slate-700">
                  管理员姓名
                </label>
                <input
                  type="text"
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  required
                  placeholder="例如：安全管理员"
                  className="w-full h-10.5 px-3.5 rounded-xl bg-slate-50/80 border border-slate-200 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[12px] font-semibold text-slate-700">
                  管理员邮箱
                </label>
                <input
                  type="email"
                  value={setupEmail}
                  onChange={(e) => setSetupEmail(e.target.value)}
                  required
                  autoComplete="email"
                  placeholder="admin@company.local"
                  className="w-full h-10.5 px-3.5 rounded-xl bg-slate-50/80 border border-slate-200 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[12px] font-semibold text-slate-700">
                  设置密码 (12–128 位)
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={12}
                    maxLength={128}
                    autoComplete="new-password"
                    placeholder="至少 12 位高强度密码"
                    className="w-full h-10.5 pl-3.5 pr-10 rounded-xl bg-slate-50/80 border border-slate-200 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10.5 rounded-xl bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 disabled:opacity-60 text-white text-[13.5px] font-bold inline-flex items-center justify-center gap-2 shadow-[0_10px_24px_-8px_rgba(37,99,235,0.5)] cursor-pointer transition-all"
              >
                <Sparkles className="w-4 h-4" />
                <span>{submitting ? '正在初始化并登录...' : '完成初始化并进入工作台'}</span>
              </button>
            </form>
          )}

          {/* MFA Form */}
          {initialized && mfaStep !== 'none' && (
            <form onSubmit={handleMfaSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[12px] font-semibold text-slate-700">
                  {mfaStep === 'totp' ? '6 位动态验证码' : '备用恢复码'}
                </label>
                <input
                  type="text"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  required
                  autoFocus
                  placeholder={mfaStep === 'totp' ? '000000' : '输入备用恢复码'}
                  className="w-full h-10.5 px-3.5 rounded-xl bg-slate-50/80 border border-slate-200 font-mono text-[14px] tracking-widest text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10.5 rounded-xl bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 disabled:opacity-60 text-white text-[13.5px] font-bold inline-flex items-center justify-center gap-2 shadow-[0_10px_24px_-8px_rgba(37,99,235,0.5)] cursor-pointer transition-all"
              >
                <KeyRound className="w-4 h-4" />
                <span>{submitting ? '正在校验...' : '验证并登录'}</span>
              </button>

              <div className="flex items-center justify-between text-[12px]">
                <button
                  type="button"
                  onClick={() =>
                    setMfaStep((prev) => (prev === 'totp' ? 'backup' : 'totp'))
                  }
                  className="text-sky-600 hover:text-sky-700 hover:underline cursor-pointer font-medium"
                >
                  {mfaStep === 'totp' ? '使用备用恢复码' : '切回动态验证码'}
                </button>
                <button
                  type="button"
                  onClick={() => setMfaStep('none')}
                  className="text-slate-500 hover:text-slate-700 cursor-pointer"
                >
                  返回登录
                </button>
              </div>
            </form>
          )}

          {/* Standard Login Form */}
          {initialized && mfaStep === 'none' && (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-[12px] font-semibold text-slate-700">
                  账号或邮箱
                </label>
                <input
                  type="text"
                  value={loginIdentifier}
                  onChange={(e) => setLoginIdentifier(e.target.value)}
                  required
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="输入账号名称或完整邮箱"
                  className="w-full h-10.5 px-3.5 rounded-xl bg-slate-50/80 border border-slate-200 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[12px] font-semibold text-slate-700">
                    登录密码
                  </label>
                  <span className="text-[11px] text-slate-400">密码找回请联系管理员重置</span>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete="current-password"
                    placeholder="输入账号密码"
                    className="w-full h-10.5 pl-10 pr-10 rounded-xl bg-slate-50/80 border border-slate-200 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10.5 rounded-xl bg-gradient-to-r from-sky-500 to-blue-600 hover:from-sky-400 hover:to-blue-500 disabled:opacity-60 text-white text-[13.5px] font-bold inline-flex items-center justify-center gap-2 shadow-[0_10px_24px_-8px_rgba(37,99,235,0.5)] cursor-pointer transition-all"
              >
                <span>{submitting ? '正在验证身份...' : '进入工作台'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          )}
        </div>

        {/* 4-Stage Tactical Pipeline Strip under Centered Card */}
        <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
          {[
            { code: '01', label: '资产侦察' },
            { code: '02', label: '风险测试' },
            { code: '03', label: '深度验证' },
            { code: '04', label: '报告交付' },
          ].map((stage, idx) => (
            <React.Fragment key={stage.code}>
              <div className="px-2.5 py-1 rounded-lg bg-white/80 border border-sky-200/80 text-slate-700 backdrop-blur-md shadow-2xs inline-flex items-center gap-1.5">
                <span className="font-mono text-sky-600 font-semibold">{stage.code}</span>
                <span className="font-medium">{stage.label}</span>
              </div>
              {idx < 3 && <span className="text-sky-400/70">·</span>}
            </React.Fragment>
          ))}
        </div>
      </main>

      {/* Bottom Telemetry HUD Footer */}
      <footer className="relative z-10 max-w-6xl w-full mx-auto flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-sky-200/70 text-[11.5px] text-slate-500">
        <div className="flex flex-wrap items-center gap-4">
          <span>
            执行核心：<strong className="text-slate-700 font-medium">持久化智能体引擎</strong>
          </span>
          <span className="hidden sm:inline text-slate-300">|</span>
          <span className="hidden sm:inline">
            知识底座：<strong className="text-slate-700 font-medium">双层图谱与报告工坊</strong>
          </span>
        </div>
        <span>SecDeck 企业级安全渗透工作台</span>
      </footer>
    </div>
  );
};
