import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useMotionValue, useSpring } from 'framer-motion';
import {
  ArrowLeft, ArrowRight, CalendarDays, CheckCircle2, CircleAlert, Clock3,
  Eye, EyeOff, LockKeyhole, Mail, MapPin, Orbit, Sparkles,
} from 'lucide-react';
import { track } from '@vercel/analytics';
import { supabase } from '../lib/supabase';
import {
  BELIEF_META,
  MBTI_TYPES,
  PRESET_AVATARS,
  login,
  register,
  type BeliefSystem,
} from '../store';
import { getAuthHeaders, getBackendBaseUrl } from '../lib/authHeaders';
import { syncUserProfileToServer } from '../lib/profileSync';
import { BeliefIcon } from '../components/BeliefIcon';
import './authWelcome.css';

type AuthView = 'welcome' | 'login' | 'register';

const WELCOME_BELIEFS = [
  {
    id: 'bazi',
    label: '东方八字',
    accent: 'rgba(216, 180, 108, 0.24)',
    glow: 'radial-gradient(circle, rgba(216, 180, 108, 0.62) 0%, transparent 72%)',
    insight: '依生辰五行与当日干支择吉时方位，让出行顺势而为。',
  },
  {
    id: 'tarot',
    label: '塔罗星象',
    accent: 'rgba(182, 149, 248, 0.24)',
    glow: 'radial-gradient(circle, rgba(168, 130, 245, 0.6) 0%, transparent 72%)',
    insight: '以牌面能量捕捉情绪信号，把周末变成一场治愈仪式。',
  },
  {
    id: 'mbti',
    label: 'MBTI 节奏',
    accent: 'rgba(95, 212, 184, 0.22)',
    glow: 'radial-gradient(circle, rgba(95, 212, 184, 0.56) 0%, transparent 72%)',
    insight: '兼顾 I 人充电与 E 人探索，精准平衡社交密度与留白。',
  },
  {
    id: 'rational',
    label: '唯物科学',
    accent: 'rgba(120, 183, 255, 0.22)',
    glow: 'radial-gradient(circle, rgba(120, 183, 255, 0.56) 0%, transparent 72%)',
    insight: '接入 12306 与高德实时路况天气，只看车程、预算与实测体验。',
  },
] as const;

const STARDUST_MOTES = [
  { left: '12%', top: '76%', size: 3, dur: '11s', delay: '0s', drift: '14px', peak: 0.65 },
  { left: '24%', top: '62%', size: 2, dur: '13s', delay: '2.1s', drift: '-10px', peak: 0.55 },
  { left: '38%', top: '82%', size: 3.5, dur: '10s', delay: '1.2s', drift: '18px', peak: 0.72 },
  { left: '54%', top: '70%', size: 2.5, dur: '14s', delay: '3.4s', drift: '-12px', peak: 0.6 },
  { left: '68%', top: '78%', size: 3, dur: '12s', delay: '0.6s', drift: '10px', peak: 0.7 },
  { left: '82%', top: '66%', size: 2, dur: '11.5s', delay: '4.1s', drift: '-16px', peak: 0.55 },
  { left: '18%', top: '38%', size: 2.5, dur: '15s', delay: '1.8s', drift: '8px', peak: 0.45 },
  { left: '78%', top: '32%', size: 3, dur: '13.5s', delay: '2.8s', drift: '-10px', peak: 0.55 },
  { left: '46%', top: '44%', size: 2, dur: '16s', delay: '5s', drift: '12px', peak: 0.45 },
  { left: '89%', top: '52%', size: 2.5, dur: '12.5s', delay: '0.9s', drift: '-14px', peak: 0.5 },
];

export const AuthPageV2 = () => {
  const navigate = useNavigate();
  const [view, setView] = useState<AuthView>('welcome');
  const [registerStep, setRegisterStep] = useState<1 | 2>(1);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [authUnavailable, setAuthUnavailable] = useState(false);
  const [beliefSystem, setBeliefSystem] = useState<BeliefSystem>('bazi');
  const [selectedAvatar, setSelectedAvatar] = useState<string>(PRESET_AVATARS[0].url);
  const [homeCity, setHomeCity] = useState('杭州');
  const [mbtiType, setMbtiType] = useState<string>('INFP');
  const [rationalPriority, setRationalPriority] = useState<'rating' | 'value' | 'no_queue' | 'easy_walk'>('no_queue');
  const [birthDate, setBirthDate] = useState('1998-06-15');
  const [birthTime, setBirthTime] = useState('12:00');
  const [birthPlace, setBirthPlace] = useState('杭州');

  const seedInitialMemory = async () => {
    try {
      const beliefLabel = BELIEF_META[beliefSystem]?.label || beliefSystem;
      const parts: string[] = [];
      if (homeCity.trim()) parts.push(`常驻城市：${homeCity.trim()}`);
      if (beliefSystem === 'mbti') parts.push(`决策偏好：MBTI（${mbtiType}）`);
      else parts.push(`决策偏好：${beliefLabel}`);
      const content = parts.join('，');
      if (!content) return;
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      await fetch(`${getBackendBaseUrl()}/api/chat/memories`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ content, category: 'belief' }),
      });
    } catch {
      // 静默忽略，不阻塞注册流程
    }
  };
  const [activeBeliefIdx, setActiveBeliefIdx] = useState(0);
  const [pointerPos, setPointerPos] = useState({ x: 50, y: 28 });

  const rawRotateX = useMotionValue(0);
  const rawRotateY = useMotionValue(0);
  const rotateX = useSpring(rawRotateX, { stiffness: 120, damping: 18 });
  const rotateY = useSpring(rawRotateY, { stiffness: 120, damping: 18 });

  useEffect(() => {
    if (view !== 'welcome') return;
    const timer = window.setInterval(() => {
      setActiveBeliefIdx((prev) => (prev + 1) % WELCOME_BELIEFS.length);
    }, 4200);
    return () => window.clearInterval(timer);
  }, [view]);

  const activeBelief = WELCOME_BELIEFS[activeBeliefIdx];

  const handleWelcomePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    setPointerPos({ x: Math.round(nx * 100), y: Math.round(ny * 100) });
    rawRotateY.set((nx - 0.5) * 18);
    rawRotateX.set((0.5 - ny) * 18);
  };

  const handleWelcomePointerLeave = () => {
    rawRotateX.set(0);
    rawRotateY.set(0);
  };

  const localModeAvailable = true;
  const isLogin = view === 'login';

  const resetFeedback = () => {
    setError('');
    setNotice('');
    setAuthUnavailable(false);
  };

  const openAuth = (nextView: Exclude<AuthView, 'welcome'>) => {
    resetFeedback();
    setRegisterStep(1);
    setView(nextView);
  };

  const goBack = () => {
    resetFeedback();
    if (view === 'register' && registerStep === 2) {
      setRegisterStep(1);
    } else {
      setView('welcome');
    }
  };

  const validateAccount = () => {
    if (!email.trim() || !password) {
      setError('请输入邮箱和密码');
      return false;
    }
    if (password.length < 6) {
      setError('密码至少需要 6 位');
      return false;
    }
    return true;
  };

  const authenticateDirectly = async (trimmedEmail: string) => {
    const { data, error: directError } = isLogin
      ? await supabase.auth.signInWithPassword({ email: trimmedEmail, password })
      : await supabase.auth.signUp({ email: trimmedEmail, password });

    if (directError) {
      throw directError;
    }

    return data;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    resetFeedback();
    if (!validateAccount()) return;
    if (view === 'register' && registerStep === 1) {
      setRegisterStep(2);
      return;
    }

    setLoading(true);
    const trimmedEmail = email.trim();
    try {
      const configuredBackend = import.meta.env.VITE_BACKEND_URL?.trim();
      const baseUrl = configuredBackend || window.location.origin;
      const endpoint = isLogin ? '/api/auth/signin' : '/api/auth/signup';
      let response: Response | null = null;

      try {
        response = await fetch(baseUrl.replace(/\/$/, '') + endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: trimmedEmail, password }),
        });
      } catch {
        response = null;
      }

      let result: Awaited<ReturnType<typeof authenticateDirectly>>;
      const unavailableStatuses = [404, 502, 503, 504];
      if (!response || unavailableStatuses.includes(response.status)) {
        result = await authenticateDirectly(trimmedEmail);
      } else {
        const responseResult = await response.json().catch(() => ({}));
        const responseMessage = responseResult.message || responseResult.error;
        if (!response.ok && response.status === 500 && !responseMessage) {
          result = await authenticateDirectly(trimmedEmail);
        } else if (!response.ok) {
          throw new Error(responseMessage || '认证服务返回错误 ' + response.status);
        } else {
          result = responseResult;
        }
      }

      if (result.session) {
        await supabase.auth.setSession({
          access_token: result.session.access_token,
          refresh_token: result.session.refresh_token,
        });
        const userEmail = result.session.user.email || trimmedEmail;
        const username = userEmail.split('@')[0];
        const userId = result.session.user.id;
        track(isLogin ? 'user_login_success' : 'user_register_success');
        if (isLogin) {
          const loggedIn = login(username, userId, userEmail);
          void syncUserProfileToServer(loggedIn);
        } else {
          const legacyPref: 'bazi' | 'tarot' = beliefSystem === 'bazi' ? 'bazi' : 'tarot';
          const created = register(
            username,
            userId,
            userEmail,
            legacyPref,
            beliefSystem === 'bazi' ? { birthDate, birthTime, birthPlace } : undefined,
            {
              avatar: selectedAvatar,
              beliefSystem,
              homeCity: homeCity.trim() || '杭州',
              mbtiType: beliefSystem === 'mbti' ? mbtiType : undefined,
              rationalPriority: beliefSystem === 'rational' ? rationalPriority : undefined,
            }
          );
          void syncUserProfileToServer(created);
          void seedInitialMemory();
        }
        navigate('/', { replace: true });
      } else if (!isLogin && result.user) {
        track('user_register_pending_confirmation');
        setView('login');
        setRegisterStep(1);
        setNotice('确认邮件已发送，请完成邮箱验证后登录');
      } else {
        setError('暂未收到有效响应，请稍后重试');
      }
    } catch (caughtError: unknown) {
      const message = caughtError instanceof Error ? caughtError.message : '请求失败';
      const friendlyMessage = /already registered|already exists/i.test(message)
        ? '该邮箱已经注册，请直接登录'
        : /invalid login credentials/i.test(message)
          ? '邮箱或密码不正确'
          : /email.*rate limit|rate limit/i.test(message)
            ? '请求过于频繁，请稍后再试'
            : /password/i.test(message) && /least|short|weak/i.test(message)
              ? '密码强度不足，请使用至少 6 位字符'
              : message;

      if (/fetch failed|failed to fetch|network|timeout/i.test(message)) {
        setAuthUnavailable(true);
        setError('云端认证当前不可达，你可以先创建仅保存在此设备的本地账号');
      } else {
        setError(friendlyMessage || '操作失败，请重试');
      }
      const errorCategory = /fetch failed|failed to fetch|network|timeout/i.test(message)
        ? 'network'
        : /invalid login credentials/i.test(message)
          ? 'invalid_credentials'
          : /already registered|already exists/i.test(message)
            ? 'already_registered'
            : /rate limit/i.test(message)
              ? 'rate_limit'
              : 'other';
      track(isLogin ? 'user_login_failure' : 'user_register_failure', { category: errorCategory });
    } finally {
      setLoading(false);
    }
  };

  const enterLocalMode = () => {
    const localEmail = email.trim() || 'local@freeweek.dev';
    const username = localEmail.split('@')[0] || 'local-user';
    const userId = 'local_' + encodeURIComponent(localEmail);
    if (isLogin) {
      const loggedIn = login(username, userId, localEmail);
      void syncUserProfileToServer(loggedIn);
    } else {
      const legacyPref: 'bazi' | 'tarot' = beliefSystem === 'bazi' ? 'bazi' : 'tarot';
      const created = register(
        username,
        userId,
        localEmail,
        legacyPref,
        beliefSystem === 'bazi' ? { birthDate, birthTime, birthPlace } : undefined,
        {
          avatar: selectedAvatar,
          beliefSystem,
          homeCity: homeCity.trim() || '杭州',
          mbtiType: beliefSystem === 'mbti' ? mbtiType : undefined,
          rationalPriority: beliefSystem === 'rational' ? rationalPriority : undefined,
        }
      );
      void syncUserProfileToServer(created);
      void seedInitialMemory();
    }
    track('local_auth_fallback', { mode: isLogin ? 'login' : 'register' });
    navigate('/', { replace: true });
  };

  return (
    <main className="app-auth-page">
      <div className="app-auth-backdrop" aria-hidden="true" />
      <div className="app-auth-scrim" aria-hidden="true" />
      <AnimatePresence mode="wait" initial={false}>
        {view === 'welcome' ? (
          <motion.section
            key="welcome"
            className="wl-stage"
            onPointerMove={handleWelcomePointerMove}
            onPointerLeave={handleWelcomePointerLeave}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, y: -18 }}
            transition={{ duration: 0.45 }}
          >
            {/* Multi-layer ambient canvas */}
            <div className="wl-bg-photo" aria-hidden="true" />
            <div className="wl-bg-scrim" aria-hidden="true" />
            <div
              className="wl-pointer-glow"
              aria-hidden="true"
              style={{
                background: `radial-gradient(260px circle at ${pointerPos.x}% ${pointerPos.y}%, rgba(232, 196, 104, 0.14), transparent 72%)`,
              }}
            />
            <div className="wl-stardust" aria-hidden="true">
              {STARDUST_MOTES.map((m, i) => (
                <span
                  key={i}
                  className="wl-mote"
                  style={
                    {
                      left: m.left,
                      top: m.top,
                      width: `${m.size}px`,
                      height: `${m.size}px`,
                      '--dur': m.dur,
                      '--delay': m.delay,
                      '--drift': m.drift,
                      '--peak': m.peak,
                    } as React.CSSProperties
                  }
                />
              ))}
            </div>

            {/* Top Brand Bar */}
            <motion.header
              className="wl-topbar"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="wl-brand">
                <div className="wl-brand-mark" aria-hidden="true"><Orbit /></div>
                <span className="wl-brand-name">XUANTU AGENT</span>
              </div>
              <div className="wl-live-pill">
                <span className="wl-live-dot" />
                <span>实时星盘在线</span>
              </div>
            </motion.header>

            {/* Interactive 3D Celestial Astrolabe */}
            <motion.div
              className="wl-astrolabe-wrap"
              style={{ rotateX, rotateY }}
              initial={{ opacity: 0, scale: 0.88 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.75, ease: [0.22, 1, 0.36, 1] }}
              aria-hidden="true"
            >
              <div className="wl-astrolabe-halo" style={{ background: activeBelief.glow }} />
              <svg className="wl-astrolabe-svg" viewBox="0 0 240 240">
                <defs>
                  <linearGradient id="wlGoldRing" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#fff1c2" stopOpacity="0.92" />
                    <stop offset="50%" stopColor="#d4af37" stopOpacity="0.45" />
                    <stop offset="100%" stopColor="#f6dc93" stopOpacity="0.88" />
                  </linearGradient>
                  <radialGradient id="wlCoreOrb" cx="42%" cy="38%" r="60%">
                    <stop offset="0%" stopColor="#fff8df" />
                    <stop offset="48%" stopColor="#e5be63" />
                    <stop offset="100%" stopColor="#6b4e16" stopOpacity="0.9" />
                  </radialGradient>
                </defs>

                {/* Outer Degree Ring */}
                <g className="wl-ring-cw">
                  <circle cx="120" cy="120" r="106" fill="none" stroke="url(#wlGoldRing)" strokeWidth="0.9" strokeDasharray="3 5" opacity="0.7" />
                  <circle cx="120" cy="120" r="98" fill="none" stroke="rgba(246,220,147,0.22)" strokeWidth="0.8" />
                  <circle cx="120" cy="14" r="3" fill="#fff0be" />
                  <circle cx="226" cy="120" r="2.2" fill="#d8b46c" />
                  <circle cx="120" cy="226" r="2.2" fill="#d8b46c" />
                  <circle cx="14" cy="120" r="2.2" fill="#d8b46c" />
                </g>

                {/* Middle Celestial Orbit */}
                <g className="wl-ring-ccw">
                  <ellipse cx="120" cy="120" rx="84" ry="42" fill="none" stroke="url(#wlGoldRing)" strokeWidth="1" opacity="0.55" transform="rotate(-24 120 120)" />
                  <ellipse cx="120" cy="120" rx="84" ry="42" fill="none" stroke="rgba(182,149,248,0.38)" strokeWidth="0.9" transform="rotate(34 120 120)" />
                  <circle cx="120" cy="120" r="72" fill="none" stroke="rgba(246,220,147,0.32)" strokeWidth="0.9" strokeDasharray="16 8 2 8" />
                  <circle cx="192" cy="120" r="3.4" fill="#b695f8" />
                  <circle cx="48" cy="120" r="2.6" fill="#5fd4b8" />
                </g>

                {/* Inner Compass Ring */}
                <g className="wl-ring-fast">
                  <circle cx="120" cy="120" r="44" fill="none" stroke="url(#wlGoldRing)" strokeWidth="1.1" opacity="0.75" />
                  <path d="M120 68 L124 84 L120 80 L116 84 Z" fill="#fff1c2" />
                  <path d="M120 172 L124 156 L120 160 L116 156 Z" fill="#d4af37" opacity="0.75" />
                </g>

                {/* Luminous Center Core */}
                <circle cx="120" cy="120" r="18" fill="rgba(232,196,104,0.16)" />
                <circle cx="120" cy="120" r="10.5" fill="url(#wlCoreOrb)" />
                <path d="M120 101 L122.4 117.6 L139 120 L122.4 122.4 L120 139 L117.6 122.4 L101 120 L117.6 117.6 Z" fill="#fff6d6" opacity="0.88" />
              </svg>
            </motion.div>

            {/* Editorial Headline */}
            <motion.div
              className="wl-hero"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
            >
              <p className="wl-eyebrow">
                <Sparkles size={11} /> 跨信仰群体决策 · 玄学行程 AGENT
              </p>
              <h1 className="wl-title">玄途 Agent</h1>
              <p className="wl-subtitle">
                融合八字、塔罗、MBTI 与实时交通天气，把分歧调和成一条合时、合地、合心意的路线。
              </p>
            </motion.div>

            {/* Interactive 4-Belief Mode Showcase */}
            <motion.div
              className="wl-belief-box"
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="wl-belief-tabs" role="tablist" aria-label="四大决策体系预览">
                {WELCOME_BELIEFS.map((item, idx) => {
                  const isActive = idx === activeBeliefIdx;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`wl-belief-tab ${isActive ? 'active' : ''}`}
                      onClick={() => setActiveBeliefIdx(idx)}
                      onMouseEnter={() => setActiveBeliefIdx(idx)}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="wlBeliefPill"
                          className="wl-belief-tab-bg"
                          style={{ background: item.accent }}
                          transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                        />
                      )}
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <div className="wl-belief-insight">
                <AnimatePresence mode="wait">
                  <motion.span
                    key={activeBelief.id}
                    initial={{ opacity: 0, y: 5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -5 }}
                    transition={{ duration: 0.22 }}
                  >
                    {activeBelief.insight}
                  </motion.span>
                </AnimatePresence>
              </div>
            </motion.div>

            {/* CTA Buttons */}
            <motion.div
              className="wl-actions"
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.32, ease: [0.22, 1, 0.36, 1] }}
            >
              <motion.button
                className="wl-cta-primary"
                type="button"
                whileTap={{ scale: 0.985 }}
                onClick={() => openAuth('register')}
              >
                开启玄途规划 <ArrowRight aria-hidden="true" />
              </motion.button>
              <motion.button
                className="wl-cta-secondary"
                type="button"
                whileTap={{ scale: 0.985 }}
                onClick={() => openAuth('login')}
              >
                已有账号，直接登录
              </motion.button>
              <p className="wl-perks">
                <span>新用户即赠 <strong>2,000.00</strong> 永久 AI 积分</span>
                <span>·</span>
                <span>每日签到 +500</span>
              </p>
            </motion.div>
          </motion.section>
        ) : (
          <motion.section
            key={view + '-' + registerStep}
            className="app-auth-sheet"
            initial={{ opacity: 0, y: 48 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ type: 'spring', stiffness: 280, damping: 30 }}
          >
            <div className="app-auth-sheet-handle" aria-hidden="true" />
            <header className="app-auth-sheet-header">
              <button className="app-auth-icon-button" type="button" onClick={goBack} aria-label="返回">
                <ArrowLeft aria-hidden="true" />
              </button>
              {view === 'register' && (
                <div className="app-auth-progress" aria-label={'注册步骤 ' + registerStep + '/2'}>
                  <span className="active" />
                  <span className={registerStep === 2 ? 'active' : ''} />
                </div>
              )}
            </header>

            <div className="app-auth-sheet-copy">
              <p>{isLogin ? '欢迎回来' : '创建账号 · ' + registerStep + '/2'}</p>
              <h2>{isLogin ? '继续你的玄学行程' : registerStep === 1 ? '先认识一下你' : '建立个人玄学档案'}</h2>
              <span>
                {isLogin
                  ? '登录后继续调整、导航并保存你的玄学行程'
                  : registerStep === 1
                    ? '使用邮箱创建账号，稍后可随时修改资料'
                    : '这些信息只用于生成更贴近你的玄学行程'}
              </span>
            </div>

            <form className="app-auth-form" onSubmit={handleSubmit}>
              {(isLogin || registerStep === 1) && (
                <>
                  <label className="app-auth-field">
                    <span>邮箱</span>
                    <div>
                      <Mail aria-hidden="true" />
                      <input type="email" autoComplete="email" placeholder="name@example.com"
                        value={email} onChange={(event) => setEmail(event.target.value)} />
                    </div>
                  </label>
                  <label className="app-auth-field">
                    <span>密码</span>
                    <div>
                      <LockKeyhole aria-hidden="true" />
                      <input type={showPassword ? 'text' : 'password'}
                        autoComplete={isLogin ? 'current-password' : 'new-password'}
                        placeholder="至少 6 位字符" value={password}
                        onChange={(event) => setPassword(event.target.value)} />
                      <button type="button" className="app-auth-password-toggle"
                        onClick={() => setShowPassword((current) => !current)}
                        aria-label={showPassword ? '隐藏密码' : '显示密码'}>
                        {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                      </button>
                    </div>
                  </label>
                </>
              )}

              {view === 'register' && registerStep === 2 && (
                <div className="app-auth-profile-fields">
                  {/* 1. 挑选专属神秘头像 */}
                  <div className="reg-section">
                    <div className="reg-section-label">挑选专属化身</div>
                    <div className="reg-avatar-strip">
                      {PRESET_AVATARS.map((item) => {
                        const active = selectedAvatar === item.url;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`reg-avatar-chip ${active ? 'active' : ''}`}
                            onClick={() => setSelectedAvatar(item.url)}
                            title={item.name}
                          >
                            <img src={item.url} alt={item.name} />
                            <span>{item.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 2. 四大决策体系（2×2 卡片） */}
                  <div className="reg-section">
                    <div className="reg-section-label">选择你的决策体系</div>
                    <div className="reg-belief-grid">
                      {(['bazi', 'tarot', 'mbti', 'rational'] as BeliefSystem[]).map((key) => {
                        const meta = BELIEF_META[key];
                        const active = beliefSystem === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`reg-belief-card ${active ? 'active' : ''}`}
                            style={{ '--belief-accent': meta.accent } as React.CSSProperties}
                            onClick={() => setBeliefSystem(key)}
                          >
                            <div className="reg-belief-top">
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                <BeliefIcon belief={key} size={15} />
                                <strong>{meta.label}</strong>
                              </span>
                              {active && <CheckCircle2 size={14} />}
                            </div>
                            <small>{meta.badge}</small>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 3. 按决策体系展开的专属参数 */}
                  {beliefSystem === 'bazi' && (
                    <div className="app-auth-birth-grid">
                      <label className="app-auth-field full">
                        <span>出生日期</span>
                        <div><CalendarDays aria-hidden="true" />
                          <input value={birthDate} onChange={(event) => setBirthDate(event.target.value)} placeholder="1998-06-15" /></div>
                      </label>
                      <label className="app-auth-field">
                        <span>出生时间</span>
                        <div><Clock3 aria-hidden="true" />
                          <input value={birthTime} onChange={(event) => setBirthTime(event.target.value)} placeholder="12:00" /></div>
                      </label>
                      <label className="app-auth-field">
                        <span>出生地点</span>
                        <div><MapPin aria-hidden="true" />
                          <input value={birthPlace} onChange={(event) => setBirthPlace(event.target.value)} placeholder="城市" /></div>
                      </label>
                    </div>
                  )}

                  {beliefSystem === 'mbti' && (
                    <div className="reg-section">
                      <div className="reg-section-label">你的 MBTI 人格</div>
                      <div className="reg-mbti-grid">
                        {MBTI_TYPES.map((t) => (
                          <button
                            key={t}
                            type="button"
                            className={`reg-mini-pill ${mbtiType === t ? 'active' : ''}`}
                            onClick={() => setMbtiType(t)}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {beliefSystem === 'rational' && (
                    <div className="reg-section">
                      <div className="reg-section-label">最看重的出行指标</div>
                      <div className="reg-priority-grid">
                        {([
                          { id: 'no_queue', label: '免排队高效' },
                          { id: 'rating', label: '口碑高评分' },
                          { id: 'value', label: '高性价比' },
                          { id: 'easy_walk', label: '少走路省力' },
                        ] as const).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            className={`reg-mini-pill ${rationalPriority === opt.id ? 'active' : ''}`}
                            onClick={() => setRationalPriority(opt.id)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 4. 常驻城市（写入 AI 长期记忆） */}
                  <label className="app-auth-field">
                    <span>常驻城市（AI 长期记住，查票查天气免重复输入）</span>
                    <div>
                      <MapPin aria-hidden="true" />
                      <input
                        value={homeCity}
                        onChange={(event) => setHomeCity(event.target.value)}
                        placeholder="例如：杭州、南京、深圳"
                      />
                    </div>
                  </label>
                </div>
              )}

              <AnimatePresence initial={false}>
                {(error || notice) && (
                  <motion.div className={'app-auth-feedback ' + (notice ? 'success' : '')}
                    initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}>
                    {notice ? <CheckCircle2 aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
                    <span>{notice || error}</span>
                  </motion.div>
                )}
              </AnimatePresence>

              {authUnavailable && localModeAvailable ? (
                <button className="app-auth-primary" type="button" onClick={enterLocalMode}>
                  {isLogin ? '使用本地身份进入' : '创建本地账号 · 领 2,000 积分'}
                  <ArrowRight aria-hidden="true" />
                </button>
              ) : (
                <button className="app-auth-primary" type="submit" disabled={loading}>
                  {loading ? '请稍候…' : isLogin ? '登录' : registerStep === 1 ? '继续' : '完成注册 · 领 2,000 积分'}
                  {!loading && <ArrowRight aria-hidden="true" />}
                </button>
              )}
            </form>

            <footer className="app-auth-switch">
              <span>{isLogin ? '还没有账号？' : '已经有账号？'}</span>
              <button type="button" onClick={() => openAuth(isLogin ? 'register' : 'login')}>
                {isLogin ? '创建账号' : '直接登录'}
              </button>
            </footer>
          </motion.section>
        )}
      </AnimatePresence>
    </main>
  );
};
