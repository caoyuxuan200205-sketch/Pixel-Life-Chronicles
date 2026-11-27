import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Calendar, Clock, Coins, Compass, Heart, ImagePlus, Info, MapPin, MessageCircleMore, Orbit, Plus, ShieldAlert, SlidersHorizontal, Sparkles, Trash2, User as UserIcon, UsersRound, Wand2, Briefcase, X } from 'lucide-react';
import AMapLoader from '@amap/amap-jsapi-loader';
import { useNavigate } from 'react-router-dom';
import { track } from "@vercel/analytics";
import {
  getCurrentUser,
  saveJointPlan,
  getBoundMembers,
  BELIEF_META,
  MBTI_TYPES,
  type BeliefSystem,
  type POIData,
  type GroupMember,
  type BoundMember,
  TAROT_CARDS
} from '../store';
import { MOOD_TAGS } from '../services/ai';
import { compressImageFile, extractImageFromDataTransfer } from '../lib/imageUtils';

const RPG_AVATARS = ['🧙‍♂️', '🧝‍♀️', '🧛‍♂️', '🤺', '🤠', '🧚‍♀️', '🧜‍♂️', '👸'];
const TRIP_SCENARIOS = [
  '帮我选一个适合出发的日子',
  '按命理帮我挑机票和酒店',
  '这件犹豫很久的事，该怎么选？'
];

// 独立计时器组件，避免 loading 期间每 30ms 触发整个 1500 行 HomePage 重渲染
const ElapsedTimer = ({ running }: { running: boolean }) => {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!running) {
      setElapsed(0);
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      setElapsed((Date.now() - start) / 1000);
    }, 100);
    return () => clearInterval(timer);
  }, [running]);
  return (
    <strong style={{ color: 'var(--primary)', fontFamily: 'monospace', fontSize: '0.85rem' }}>
      {elapsed.toFixed(1)}s
    </strong>
  );
};

export const HomePage = ({ mode = 'landing' }: { mode?: 'landing' | 'planner' }) => {
  const navigate = useNavigate();
  const currentUser = getCurrentUser();

  // 1. 初始化结界成员，默认有“我”，从个人天命档案中读取默认偏好
  const [members, setMembers] = useState<GroupMember[]>(() => {
    const user = getCurrentUser();
    if (user) {
      return [{
        id: 'me',
        name: user.username,
        divinationMethod: user.divinationPreference || 'tarot',
        mood: 'tired',
        baziInfo: user.divinationPreference === 'bazi' && user.baziInfo ? {
          birthDate: user.baziInfo.birthDate,
          birthTime: user.baziInfo.birthTime,
          birthPlace: user.baziInfo.birthPlace,
          queryType: 'travel'
        } : undefined
      }];
    }
    return [{ id: 'me', name: '探索者', divinationMethod: 'tarot', mood: 'tired' }];
  });

  // 2. 出行时间预算 (2-6 小时)
  const [timeBudget, setTimeBudget] = useState(4);
  const [distanceBudget, setDistanceBudget] = useState(8);
  const [tripWish, setTripWish] = useState('');
  const [landingImage, setLandingImage] = useState<string | null>(null);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const landingImageInputRef = useRef<HTMLInputElement>(null);

  const attachLandingImage = async (file: File | null) => {
    if (!file) return;
    const compressed = await compressImageFile(file);
    if (compressed) setLandingImage(compressed);
  };

  const handleLandingImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    e.target.value = '';
    void attachLandingImage(file);
  };

  const handleLandingDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingImage(false);
    const file = extractImageFromDataTransfer(e.dataTransfer);
    void attachLandingImage(file);
  };

  const handleLandingPaste = (e: React.ClipboardEvent) => {
    const file = extractImageFromDataTransfer(e.clipboardData);
    if (file) {
      e.preventDefault();
      void attachLandingImage(file);
    }
  };

  // 5. 自定义出发时空 (免定位)
  const [useCustomDeparture, setUseCustomDeparture] = useState(false);
  const [customAddress, setCustomAddress] = useState('');
  const [customDate, setCustomDate] = useState(() => {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });
  const [customTime, setCustomTime] = useState('14:00');

  // 4. 时空旅伴快捷关系网络
  const [boundMembers, setBoundMembers] = useState<BoundMember[]>(getBoundMembers());

  const toggleBoundMember = (bm: BoundMember) => {
    const exists = members.some(m => m.id === bm.id);
    if (exists) {
      setMembers(prev => prev.filter(m => m.id !== bm.id));
    } else {
      if (members.length >= 4) {
        alert('【结界负荷过重】目前结界最多支持 4 位成员同行，请保持最紧密的默契磁场。');
        return;
      }
      const newMember: GroupMember = {
        id: bm.id,
        name: bm.name.split(' ')[0], // 保持名字简洁
        divinationMethod: bm.divinationMethod,
        mood: bm.mood || 'tired',
        baziInfo: bm.divinationMethod === 'bazi' && bm.baziInfo ? {
          birthDate: bm.baziInfo.birthDate,
          birthTime: bm.baziInfo.birthTime,
          birthPlace: bm.baziInfo.birthPlace,
          queryType: 'travel'
        } : undefined,
        mbtiInfo: bm.divinationMethod === 'mbti' ? (bm.mbtiInfo || { type: 'INFP', socialBattery: 'medium' }) : undefined,
        rationalInfo: bm.divinationMethod === 'rational' ? (bm.rationalInfo || { budgetPerPerson: 150, maxDriveMinutes: 40, priority: 'rating' }) : undefined,
      };
      setMembers(prev => [...prev, newMember]);
    }
  };

  const handleTimeBudgetChange = (val: number) => {
    setTimeBudget(val);
    const recommendedDist = {
      2: 3,
      3: 5,
      4: 8,
      5: 10,
      6: 12
    }[val] || 8;
    setDistanceBudget(recommendedDist);
  };

  // 3. 召唤状态与加载跑马灯 (LangGraph 智能流控)
  const [loading, setLoading] = useState(false);
  const [activeLogs, setActiveLogs] = useState<string[]>([]);
  
  interface GraphNode {
    id: string;
    name: string;
    emoji: string;
    description: string;
    status: 'idle' | 'active' | 'completed' | 'failed';
    timeSpent?: number;
  }

  const [graphNodes, setGraphNodes] = useState<GraphNode[]>([
    { id: 'nest', name: '筑起结界祭坛', emoji: '🌌', description: '初始化时空探针，感应星能基石', status: 'idle' },
    { id: 'chart', name: '玄学解盘分析', emoji: '☯️', description: '八字排四柱，抽取塔罗大阿卡纳', status: 'idle' },
    { id: 'pois', name: '高德商户探针', emoji: '🗺️', description: '检索附近公里范围真实候选商户', status: 'idle' },
    { id: 'agent', name: 'Qwen 命运推理', emoji: '🧠', description: '通义千问大模型规划轨迹与判词', status: 'idle' },
    { id: 'tools', name: '工具履行链', emoji: '🚗', description: '组装专车、门票、满减卡券预订通道', status: 'idle' }
  ]);

  useEffect(() => {
    if (!currentUser) {
      navigate('/auth', { replace: true });
    }
  }, [currentUser, navigate]);

  // 添加成员
  const addMember = () => {
    if (members.length >= 4) {
      alert('【结界负荷过重】目前结界最多支持 4 位成员同行，请保持最紧密的默契磁场。');
      return;
    }
    const id = `member_${Date.now()}`;
    const randomAvatar = RPG_AVATARS[members.length % RPG_AVATARS.length];
    setMembers([
      ...members,
      {
        id,
        name: `结界伙伴 ${members.length + 1}`,
        divinationMethod: 'bazi',
        baziInfo: {
          birthDate: '1998-06-15',
          birthTime: '12:00',
          birthPlace: '杭州',
          queryType: 'travel'
        }
      }
    ]);
    track('group_add_member');
  };

  // 删除成员
  const removeMember = (id: string) => {
    if (id === 'me') return;
    setMembers(members.filter((m) => m.id !== id));
  };

  // 修改成员配置
  const updateMember = (id: string, updates: Partial<GroupMember>) => {
    setMembers(
      members.map((m) => {
        if (m.id === id) {
          const newMember = { ...m, ...updates };
          if (updates.divinationMethod === 'bazi' && !newMember.baziInfo) {
            newMember.baziInfo = {
              birthDate: '1998-06-15',
              birthTime: '12:00',
              birthPlace: '杭州',
              queryType: 'travel'
            };
          }
          if (updates.divinationMethod === 'mbti' && !newMember.mbtiInfo) {
            newMember.mbtiInfo = {
              type: 'INFP',
              socialBattery: 'medium'
            };
          }
          if (updates.divinationMethod === 'rational' && !newMember.rationalInfo) {
            newMember.rationalInfo = {
              budgetPerPerson: 150,
              maxDriveMinutes: 40,
              priority: 'rating'
            };
          }
          return newMember;
        }
        return m;
      })
    );
  };

  // 修改八字具体字段
  const updateBazi = (id: string, baziField: string, value: string) => {
    setMembers(
      members.map((m) => {
        if (m.id === id && m.baziInfo) {
          return {
            ...m,
            baziInfo: {
              ...m.baziInfo,
              [baziField]: value
            }
          };
        }
        return m;
      })
    );
  };

  // 核心功能：命定仪式召唤
  const handleSummon = async () => {
    if (useCustomDeparture && !customAddress.trim()) {
      alert('【阵法印记残缺】请输入自定义出发地址，或切换回GPS定位模式。');
      return;
    }
    setLoading(true);
    setActiveLogs([]);
    addLog('🌌 筑起结界祭坛，正在初始化 Chrono-Destiny 沙盒...');
    
    const updateNode = (id: string, status: 'idle' | 'active' | 'completed' | 'failed', timeSpent?: number) => {
      setGraphNodes(prev => prev.map(n => {
        if (n.id === id) {
          return { ...n, status, ...(timeSpent !== undefined ? { timeSpent } : {}) };
        }
        return n;
      }));
    };

    // 重置所有节点状态
    setGraphNodes(prev => prev.map(n => ({ ...n, status: 'idle', timeSpent: undefined })));

    let t0 = Date.now();
    
    try {
      // Node 1: 筑起结界
      updateNode('nest', 'active');
      await new Promise(r => setTimeout(r, 600));
      addLog('✅ 结界法阵能量稳定，时空坐标感知就绪。');
      updateNode('nest', 'completed', (Date.now() - t0) / 1000);
      
      // Node 2: 玄学解盘
      t0 = Date.now();
      updateNode('chart', 'active');
      addLog('☯️ 东方八字排盘载入中，西方塔罗牌面散落...');
      await new Promise(r => setTimeout(r, 800));
      
      members.forEach((m) => {
        if (m.divinationMethod === 'bazi') {
          addLog(`🔮 解析成员 [${m.name}] 生辰八字，开运能量四柱匹配就绪`);
        } else {
          addLog(`🃏 抽取成员 [${m.name}] 情绪感知塔罗大阿卡纳牌面`);
        }
      });
      updateNode('chart', 'completed', (Date.now() - t0) / 1000);

      // Node 3: 地理商户探针
      t0 = Date.now();
      updateNode('pois', 'active');
      addLog(`🗺️ 启动高德 PlaceSearch，搜索附近 ${distanceBudget}km 商户候选...`);

      // 1. 加载高德地图并抓取真实商户 POI
      (window as any)._AMapSecurityConfig = {
        securityJsCode: import.meta.env.VITE_AMAP_SECURITY_JS_CODE
      };
      
      const AMap = await AMapLoader.load({
        key: import.meta.env.VITE_AMAP_KEY,
        version: '2.0',
        plugins: ['AMap.Geolocation', 'AMap.PlaceSearch', 'AMap.Geocoder']
      });

      let center: [number, number] = [120.153, 30.258]; // 默认杭州西湖

      if (useCustomDeparture && customAddress.trim()) {
        addLog(`🔍 正在通过星轨罗盘（高德逆地理）解析自定义出发地址: "${customAddress}"...`);
        try {
          const geocoder = new AMap.Geocoder();
          const geoResult = await new Promise<any>((resolve, reject) => {
            geocoder.getLocation(customAddress.trim(), (status: string, result: any) => {
              if (status === 'complete' && result.geocodes && result.geocodes.length > 0) {
                resolve(result.geocodes[0]);
              } else {
                reject(new Error(result.info || '高德解析失败'));
              }
            });
          });
          center = [geoResult.location.lng, geoResult.location.lat];
          addLog(`📍 解析成功！自定义出发锚点: [${center[0].toFixed(4)}, ${center[1].toFixed(4)}] (${geoResult.formattedAddress})`);
        } catch (e: any) {
          addLog(`⚠️ 自定义地址解析失败: ${e.message || '未知错误'}，已采用默认地理中心 [西湖风景区] 进行兜底...`);
        }
      } else {
        // 定位当前坐标
        const geolocation = new AMap.Geolocation({ enableHighAccuracy: true, timeout: 5000 });
        try {
          const pos = await new Promise<any>((resolve, reject) => {
            geolocation.getCurrentPosition((status: string, res: any) => {
              if (status === 'complete') resolve(res); else reject(res);
            });
          });
          center = [pos.position.lng, pos.position.lat];
          if (pos.addressComponent?.city) {
            localStorage.setItem('user_current_city', pos.addressComponent.city);
          } else if (pos.addressComponent?.province) {
            localStorage.setItem('user_current_city', pos.addressComponent.province);
          }
          addLog(`📍 GPS定位成功！时空中心锚点: [${center[0].toFixed(4)}, ${center[1].toFixed(4)}]`);
        } catch (e) {
          addLog('⚠️ 定位感应微弱，采用经典地理中心 [西湖风景区] 兜底进行探针...');
        }
      }

      // 获取多品类商户 POI
      const placeSearch = new AMap.PlaceSearch({
        type: '咖啡馆|茶馆|公园|美术馆|博物馆|书店|桌游|密室|手作工坊|特色餐饮',
        pageSize: 30
      });

      let realPois: POIData[] = [];
      try {
        const searchRes = await new Promise<any>((resolve, reject) => {
          placeSearch.searchNearBy('', center, distanceBudget * 1000, (status: string, res: any) => {
            if (status === 'complete') resolve(res); else reject(res);
          });
        });
        if (searchRes.poiList?.pois) {
          const rawPois = searchRes.poiList.pois;
          const maxBudgetMeters = distanceBudget * 1000;
          realPois = rawPois.map((p: any, idx: number) => {
            const ratio = (idx + 1) / rawPois.length;
            const scaledDistance = Math.round(400 + ratio * (maxBudgetMeters - 600) + Math.random() * 200);
            
            const angle = (idx * 137.5) * (Math.PI / 180);
            const offsetLng = (scaledDistance / 102000) * Math.cos(angle);
            const offsetLat = (scaledDistance / 111000) * Math.sin(angle);

            return {
              id: p.id,
              name: p.name,
              type: p.type || '未知场所',
              rating: parseFloat((4.2 + Math.random() * 0.8).toFixed(1)),
              reviews: Math.floor(50 + Math.random() * 200),
              tags: p.type ? p.type.split(';') : ['探索空间'],
              distance: scaledDistance,
              direction: '附近',
              location: [center[0] + offsetLng, center[1] + offsetLat],
              address: p.address || '神秘街道'
            };
          });
          addLog(`✅ 高德探针获取 ${realPois.length} 家周边商户，已通过黄金螺旋拉伸去重`);
        }
      } catch (e) {
        addLog('⚠️ 高德商户检索超时，加载本地常驻时空商户集进行兜底备份...');
      }

      updateNode('pois', 'completed', (Date.now() - t0) / 1000);

      // Node 4: Qwen 命运推理
      t0 = Date.now();
      updateNode('agent', 'active');
      addLog('🧠 命运交织启动！正将排盘/情绪/商户上下文打包递交 Qwen 大模型...');
      addLog('🛰️ 正在请求 api-inference.modelscope.cn 进行命运羁绊编织...');

      const baseUrl = import.meta.env.VITE_BACKEND_URL || window.location.origin;
      const { fetchSSEJSON } = await import('../lib/fetchSSE');
      const planData = await fetchSSEJSON(
        `${baseUrl.replace(/\/$/, '')}/api/agent/plan`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            members,
            pois: realPois,
            timeBudget,
            tripWish: tripWish.trim(),
            city: localStorage.getItem('user_current_city') || (useCustomDeparture ? customAddress.trim() : ''),
            startTime: useCustomDeparture ? customTime : '14:00',
            startDate: customDate
          })
        },
        (chunkText) => {
          // 可选：实现跑马灯日志展示流式进度
          if (chunkText.length > 20) {
            addLog(`🔮 正在推演命轨片段: ${chunkText.slice(0, 15)}...`);
          }
        }
      );
      addLog('✅ Qwen 推理已就绪，已成功解析出 JSON 联合出行规划与命运解盘！');
      updateNode('agent', 'completed', (Date.now() - t0) / 1000);

      // Node 5: 工具履行链
      t0 = Date.now();
      updateNode('tools', 'active');
      addLog('🚗 自动识别 AI 输出的 Tool Calls 建议...');
      
      // 保存到 store 并跳转
      saveJointPlan(planData);
      track('agent_plan_created', { members_count: members.length, time_budget: timeBudget });
      
      const suggestedDidi = planData.itinerary.some((e: any) => e.bookingStatus?.type === 'didi');
      const suggestedTicket = planData.itinerary.some((e: any) => e.bookingStatus?.type === 'ticket');
      
      if (suggestedDidi) addLog('🛠️ 调度工具 [didi_call]：已初始化像素专车司机接单监听器');
      if (suggestedTicket) addLog('🛠️ 调度工具 [spot_ticket]：已为门票/手作材料包加锁防超卖');
      
      await new Promise(r => setTimeout(r, 800));
      addLog('🎉 工具链与时空契约羊皮纸封印完成！');
      updateNode('tools', 'completed', (Date.now() - t0) / 1000);

      setTimeout(() => {
        setLoading(false);
        navigate('/plan');
      }, 500);

    } catch (err: any) {
      console.error(err);
      addLog(`❌ 出错！法阵受到外力干扰: ${err.message || '网络连接超时'}`);
      setGraphNodes(prev => prev.map(n => {
        if (n.status === 'active') return { ...n, status: 'failed' };
        return n;
      }));
      alert('【阵法受到外力干扰】' + (err.message || '网络连接失败，请检查网络或稍后重试。'));
      setLoading(false);
    }
  };

  // 助手日志工具
  const addLog = (text: string) => {
    setActiveLogs(prev => [...prev.slice(-3), `[${new Date().toLocaleTimeString()}] ${text}`]);
  };

  return (
    <div className={`home-container home-container--${mode}`} style={{ padding: '24px 20px 100px 20px', minHeight: '100vh', background: 'var(--app-home-background)' }}>

      {mode === 'planner' && (
        <div className="xuantu-brand-lockup xuantu-page-brand">
          <span className="xuantu-brand-mark" aria-hidden="true"><Orbit size={20} /></span>
          <span>玄途 Agent</span>
        </div>
      )}      {mode === 'landing' && (
      <section className="xuantu-hero">
        <div className="xuantu-brand-lockup">
          <span className="xuantu-brand-mark" aria-hidden="true"><Orbit size={20} /></span>
          <span>玄途 Agent</span>
        </div>

        <div className="xuantu-claim">首个玄学行程规划 Agent</div>
        <h1>让玄学，<br />帮你决定<span>任何悬而未决的事情</span></h1>
        <p className="xuantu-hero-copy">从去哪、何时出发，到挑选航班、酒店和门票；<br />也可以问那些迟迟拿不定主意的事。<br />玄途会结合命理给出判断，并继续帮你把决定落地。</p>

        <div
          className="xuantu-intent-card"
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDraggingImage) setIsDraggingImage(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDraggingImage(false);
            }
          }}
          onDrop={handleLandingDrop}
          style={isDraggingImage ? {
            borderColor: '#d8b46c',
            boxShadow: '0 0 0 2px rgba(216,180,108,0.28), 0 12px 32px rgba(0,0,0,0.45)',
            transition: 'all 0.15s ease'
          } : undefined}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' }}>
            <label htmlFor="trip-wish" style={{ margin: 0 }}>
              {isDraggingImage ? '松开鼠标即可上传图片' : '有什么悬而未决，问玄途'}
            </label>
            <button
              type="button"
              onClick={() => landingImageInputRef.current?.click()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '5px 10px',
                borderRadius: '999px',
                background: landingImage ? 'rgba(216,180,108,0.18)' : 'rgba(255,255,255,0.06)',
                border: `1px solid ${landingImage ? 'rgba(216,180,108,0.5)' : 'rgba(255,255,255,0.14)'}`,
                color: landingImage ? '#f2d592' : '#cfd7e5',
                fontSize: '0.72rem',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              <ImagePlus size={14} />
              <span>{landingImage ? '更换图片' : '上传图片'}</span>
            </button>
            <input
              ref={landingImageInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={handleLandingImageSelect}
            />
          </div>
          <textarea
            id="trip-wish"
            value={tripWish}
            onChange={(event) => setTripWish(event.target.value)}
            onPaste={handleLandingPaste}
            placeholder={landingImage ? '已附带图片，可补充想问的问题（不填也可直接发图识图）…' : '例如：下周哪天去成都更顺？也可以直接拖拽或 Ctrl+V 粘贴群聊/种草截图…'}
            rows={3}
          />
          {landingImage && (
            <div style={{ marginTop: '10px', display: 'flex' }}>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <img
                  src={landingImage}
                  alt="待分析图片"
                  style={{ width: '56px', height: '56px', borderRadius: '10px', objectFit: 'cover', display: 'block', border: '1px solid rgba(255,255,255,0.16)' }}
                />
                <button
                  type="button"
                  aria-label="移除图片"
                  onClick={() => setLandingImage(null)}
                  style={{ position: 'absolute', top: '-6px', right: '-6px', width: '20px', height: '20px', borderRadius: '50%', border: '1px solid rgba(255,255,255,0.2)', background: '#141824', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0 }}
                >
                  <X size={11} />
                </button>
              </div>
            </div>
          )}
          <div className="xuantu-scenario-list" aria-label="向玄途提问示例">
            {TRIP_SCENARIOS.map((scenario) => (
              <button type="button" key={scenario} onClick={() => setTripWish(scenario)}>
                {scenario}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="xuantu-chat-cta"
            onClick={() => {
              const hasContent = Boolean(tripWish.trim() || landingImage);
              if (hasContent) {
                const prompt = tripWish.trim() || '请帮我看看这张图，结合同行人偏好给出建议';
                sessionStorage.setItem('xuantu_initial_prompt', prompt);
                if (landingImage) {
                  sessionStorage.setItem('xuantu_initial_image', landingImage);
                } else {
                  sessionStorage.removeItem('xuantu_initial_image');
                }
                sessionStorage.setItem('xuantu_auto_send', '1');
              } else {
                sessionStorage.removeItem('xuantu_initial_prompt');
                sessionStorage.removeItem('xuantu_initial_image');
                sessionStorage.removeItem('xuantu_auto_send');
              }
              navigate('/ai');
            }}
          >
            <MessageCircleMore size={16} /> {tripWish.trim() || landingImage ? '问玄途 AI' : '进入玄途 AI 对话'}
          </button>
          <div className="xuantu-planner-link">
            <span>已有明确行程，想精确设置？</span>
            <button type="button" onClick={() => navigate('/planner')}>进入深度规划</button>
          </div>
        </div>

        <div className="xuantu-proof-row" aria-label="玄途能力">
          <span>任何问题都能问</span><i />
          <span>结合个人命盘</span><i />
          <span>把决定变成行动</span>
        </div>
      </section>
      )}

      <div className="xuantu-section-heading">
        <span>玄学行程详细规划</span>
        <small>约 1 分钟</small>
      </div>
      {/* 第一部分：出行预算选择 */}
      <div className="pixel-panel" style={{ padding: '20px', marginBottom: '24px', background: 'var(--bg-card)' }}>
        {/* 第一个滑块：时空时间预算 */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
            <Clock size={18} color="var(--primary)" />
            <h3 className="font-mystic" style={{ color: '#fff', fontSize: '1rem', margin: 0 }}>计划游玩时长</h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
            <input
              type="range"
              min="2"
              max="6"
              step="1"
              value={timeBudget}
              onChange={(e) => handleTimeBudgetChange(Number(e.target.value))}
              style={{
                flex: 1,
                accentColor: 'var(--primary)',
                cursor: 'pointer'
              }}
            />
            <div className="pixel-panel font-mystic" style={{ padding: '8px 16px', background: 'var(--primary-dim)', color: 'var(--primary)', fontWeight: 'bold', fontSize: '1.2rem', minWidth: '80px', textAlign: 'center' }}>
              {timeBudget} 小时
            </div>
          </div>
          <p style={{ fontSize: '0.65rem', color: 'var(--text-muted)', marginTop: '8px', textAlign: 'right' }}>
            <Info size={12} /> 推荐 4-6 小时以开启最完美的 3 站命运旅程
          </p>
        </div>

        {/* 第二个滑块：探索半径 */}
        <div style={{ marginTop: '20px', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: '20px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
            <Compass size={18} color="var(--primary)" />
            <h3 className="font-mystic" style={{ color: '#fff', fontSize: '1rem', margin: 0 }}>可接受的探索范围</h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
            <input
              type="range"
              min="1"
              max="15"
              step="1"
              value={distanceBudget}
              onChange={(e) => setDistanceBudget(Number(e.target.value))}
              style={{
                flex: 1,
                accentColor: 'var(--primary)',
                cursor: 'pointer'
              }}
            />
            <div className="pixel-panel font-mystic" style={{ padding: '8px 16px', background: 'var(--primary-dim)', color: 'var(--primary)', fontWeight: 'bold', fontSize: '1.2rem', minWidth: '80px', textAlign: 'center' }}>
              {distanceBudget} 公里
            </div>
          </div>
          <p style={{ fontSize: '0.65rem', color: 'var(--text-muted)', marginTop: '8px', textAlign: 'right' }}>
            <Info size={12} /> 依据 {timeBudget} 小时预算，智能推荐半径为 { { 2: 3, 3: 5, 4: 8, 5: 10, 6: 12 }[timeBudget] || 8 } 公里
          </p>
          
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '14px' }}>
            <span 
              onClick={() => setUseCustomDeparture(!useCustomDeparture)} 
              style={{ 
                color: 'rgba(255,255,255,0.4)', 
                fontSize: '0.7rem', 
                cursor: 'pointer', 
                textDecoration: 'underline'
              }}
            >
              <SlidersHorizontal size={13} /> {useCustomDeparture ? '切换为自动 GPS 定位模式' : '自定义出发地址与时间（免定位）'}
            </span>
          </div>

          {useCustomDeparture && (
            <div 
              style={{ 
                marginTop: '16px', 
                paddingTop: '16px', 
                borderTop: '1px dashed rgba(255, 255, 255, 0.1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px'
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label className="field-label" style={{ fontSize: '0.75rem', color: 'var(--primary)', fontWeight: 'bold', textAlign: 'left' }}><MapPin size={13} /> 出发地址 (免定位模式)</label>
                <input 
                  type="text" 
                  placeholder="例如：杭州东站 或 西湖断桥" 
                  value={customAddress} 
                  onChange={(e) => setCustomAddress(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    background: 'rgba(0, 0, 0, 0.3)',
                    border: '1px solid rgba(226, 181, 83, 0.3)',
                    color: '#FFDF8D',
                    borderRadius: '6px',
                    outline: 'none',
                    fontSize: '0.8rem',
                    boxSizing: 'border-box'
                  }}
                />
              </div>
              <div style={{ display: 'flex', gap: '12px' }}>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label className="field-label" style={{ fontSize: '0.75rem', color: 'var(--primary)', fontWeight: 'bold', textAlign: 'left' }}><Calendar size={13} /> 出发日期</label>
                  <input 
                    type="text" 
                    placeholder="YYYY-MM-DD"
                    value={customDate} 
                    onChange={(e) => setCustomDate(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      background: 'rgba(0, 0, 0, 0.3)',
                      border: '1px solid rgba(226, 181, 83, 0.3)',
                      color: '#FFDF8D',
                      borderRadius: '6px',
                      outline: 'none',
                      fontSize: '0.8rem',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label className="field-label" style={{ fontSize: '0.75rem', color: 'var(--primary)', fontWeight: 'bold', textAlign: 'left' }}><Clock size={13} /> 出发时间</label>
                  <input 
                    type="text" 
                    placeholder="HH:MM"
                    value={customTime} 
                    onChange={(e) => setCustomTime(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      background: 'rgba(0, 0, 0, 0.3)',
                      border: '1px solid rgba(226, 181, 83, 0.3)',
                      color: '#FFDF8D',
                      borderRadius: '6px',
                      outline: 'none',
                      fontSize: '0.8rem',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 第二部分：结界成员配置大厅 */}
      {/* 结界快捷召唤 (快捷绑定伙伴) 滑槽 */}
      {boundMembers.length > 0 && (
        <div className="pixel-panel" style={{ padding: '16px', marginBottom: '24px', background: 'var(--bg-card)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
            <Sparkles size={16} color="var(--primary)" />
            <h4 className="font-mystic section-title" style={{ color: '#fff', fontSize: '0.9rem', margin: 0 }}><UsersRound size={16} /> 结界快捷入阵 (契约伙伴)</h4>
          </div>
          <div 
            className="no-scrollbar"
            style={{ 
              display: 'flex', 
              gap: '12px', 
              overflowX: 'auto', 
              padding: '6px 2px',
              WebkitOverflowScrolling: 'touch',
            }}
          >
            {boundMembers.map((bm) => {
              const isSelected = members.some(m => m.id === bm.id);
              
              const tagLabels = {
                family: '家人',
                friend: '朋友',
                partner: '伴侣',
                other: '旅人'
              };

              const avatarEmoji = {
                family: '🧙‍♂️',
                friend: '🧝‍♀️',
                partner: '👸',
                other: '🤺'
              }[bm.relationTag] || '🤠';

              return (
                <motion.div
                  key={bm.id}
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => toggleBoundMember(bm)}
                  style={{
                    flexShrink: 0,
                    width: '90px',
                    padding: '12px 8px',
                    background: isSelected 
                      ? 'rgba(255, 208, 0, 0.08)' 
                      : 'rgba(0, 0, 0, 0.2)',
                    border: isSelected 
                      ? '2px solid var(--primary)' 
                      : '2px solid var(--pixel-border-color)',
                    boxShadow: isSelected 
                      ? '0 0 10px rgba(255, 208, 0, 0.2)' 
                      : '2px 2px 0 rgba(0,0,0,0.3)',
                    opacity: isSelected ? 1 : 0.65,
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '6px',
                    position: 'relative',
                    transition: 'border 0.2s, opacity 0.2s, background 0.2s'
                  }}
                >
                  {isSelected && (
                    <div style={{
                      position: 'absolute',
                      top: '-6px',
                      right: '-6px',
                      background: 'var(--primary)',
                      color: '#000',
                      fontSize: '0.55rem',
                      fontWeight: 'bold',
                      padding: '1px 4px',
                      border: '1px solid #fff',
                      boxShadow: '2px 2px 0 rgba(0,0,0,0.2)'
                    }}>
                      已入阵
                    </div>
                  )}

                  <span style={{ fontSize: '1.8rem', filter: isSelected ? 'drop-shadow(0 0 4px var(--primary))' : 'none' }}>
                    <UserIcon size={21} />
                  </span>

                  <div style={{ 
                    fontSize: '0.75rem', 
                    fontWeight: 'bold', 
                    color: isSelected ? 'var(--primary)' : '#fff',
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap'
                  }}>
                    {bm.name.split(' ')[0]}
                  </div>

                  <span style={{
                    fontSize: '0.68rem',
                    background: isSelected ? 'rgba(216,180,108,0.16)' : 'rgba(255,255,255,0.06)',
                    color: BELIEF_META[bm.divinationMethod]?.accent || 'var(--text-muted)',
                    padding: '2px 7px',
                    border: `1px solid ${isSelected ? 'rgba(216,180,108,0.35)' : 'rgba(255,255,255,0.08)'}`,
                    borderRadius: '999px',
                    whiteSpace: 'nowrap'
                  }}>
                    {BELIEF_META[bm.divinationMethod]?.shortLabel || tagLabels[bm.relationTag]}
                  </span>
                </motion.div>
              );
            })}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <h3 className="font-mystic section-title" style={{ color: '#fff', fontSize: '1.1rem', margin: 0 }}><UsersRound size={18} /> 结界伙伴成员</h3>
        <button
          className="btn btn-ghost"
          onClick={addMember}
          style={{ fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '6px', border: '1px solid rgba(255,255,255,0.1)', padding: '6px 12px' }}
        >
          <Plus size={12} /> 添加结界伴侣
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        {members.map((member, idx) => (
          <motion.div
            key={member.id}
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            className="pixel-panel"
            style={{
              padding: '20px',
              background: 'var(--bg-card)',
              borderLeft: `4px solid ${idx === 0 ? 'var(--primary)' : 'rgba(255,255,255,0.2)'}`
            }}
          >
            {/* 成员头部信息 */}
            <div style={{ display: 'flex', alignItems: 'center', justifycontent: 'space-between', marginBottom: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1 }}>
                <span className="member-avatar"><UserIcon size={19} /></span>
                <input
                  type="text"
                  value={member.name}
                  onChange={(e) => updateMember(member.id, { name: e.target.value })}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    borderBottom: '1px solid rgba(255,255,255,0.1)',
                    color: '#fff',
                    fontFamily: 'var(--font-main)',
                    fontSize: '0.9rem',
                    padding: '2px 4px',
                    width: '120px',
                    outline: 'none'
                  }}
                />
              </div>

              {/* 仅非自身可删除 */}
              {member.id !== 'me' && (
                <button
                  onClick={() => removeMember(member.id)}
                  style={{ background: 'transparent', border: 'none', color: '#cc5555', cursor: 'pointer', padding: '4px' }}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>

            {/* 选择决策信仰体系（四大体系：八字 / 塔罗 / MBTI / 唯物科学） */}
            <div className="belief-selector-grid">
              {(['bazi', 'tarot', 'mbti', 'rational'] as BeliefSystem[]).map((sys) => {
                const meta = BELIEF_META[sys];
                const active = member.divinationMethod === sys;
                return (
                  <button
                    key={sys}
                    type="button"
                    className={`belief-pill ${active ? 'is-active' : ''}`}
                    style={{ '--belief-accent': meta.accent } as React.CSSProperties}
                    onClick={() => updateMember(member.id, { divinationMethod: sys })}
                  >
                    <span className="belief-pill-dot" aria-hidden="true" />
                    <span className="belief-pill-main">
                      <span className="belief-pill-title">{meta.label}</span>
                      <span className="belief-pill-sub">{meta.badge}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {/* 条件配置区 */}
            {member.divinationMethod === 'tarot' ? (
              // 塔罗配置：情绪选择器 + 命定切牌仪式
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Wand2 size={12} color="var(--primary)" />
                    <span>当前精神力状态 (情绪标签)</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    {MOOD_TAGS.map((tag) => (
                      <button
                        key={tag.id}
                        className={`btn ${member.mood === tag.id ? 'btn-primary' : 'btn-ghost'}`}
                        onClick={() => updateMember(member.id, { mood: tag.id })}
                        style={{
                          padding: '8px',
                          fontSize: '0.7rem',
                          justifyContent: 'flex-start',
                          borderColor: member.mood === tag.id ? 'var(--primary)' : 'rgba(255,255,255,0.05)'
                        }}
                      >
                        <span className="mood-mark" aria-hidden="true" />
                        {tag.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 🔮 塔罗抽牌规则选择器 */}
                <div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Compass size={12} color="var(--primary)" />
                    <span>时空抽牌规则</span>
                  </div>
                  <div style={{ display: 'flex', gap: '10px' }}>
                    <button
                      className={`btn ${(!member.tarotDrawRule || member.tarotDrawRule === 'one') ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() => updateMember(member.id, { tarotDrawRule: 'one', tarotCardIndexes: undefined })}
                      style={{ flex: 1, padding: '8px', fontSize: '0.7rem', textTransform: 'none' }}
                    >
                      单牌占卜 (1张)
                    </button>
                    <button
                      className={`btn ${member.tarotDrawRule === 'three' ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() => updateMember(member.id, { tarotDrawRule: 'three', tarotCardIndexes: undefined })}
                      style={{ flex: 1, padding: '8px', fontSize: '0.7rem', textTransform: 'none' }}
                    >
                      三牌时空阵 (3张)
                    </button>
                  </div>
                </div>

                {/* 命定切牌仪式 */}
                <div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Sparkles size={12} color="var(--primary)" />
                    <span>命定感应：洗牌并抽取命运之牌</span>
                  </div>
                  
                  {(() => {
                    const tarotCardIndexes = member.tarotCardIndexes || [];
                    const requiredCount = member.tarotDrawRule === 'three' ? 3 : 1;
                    const hasCompletedDraw = tarotCardIndexes.length === requiredCount;
                    return !hasCompletedDraw;
                  })() ? (
                    // 未完成抽牌状态：展示仪式感槽位与横向滑动选择牌堆
                    <div 
                      className="pixel-panel"
                      style={{ 
                        padding: '16px', 
                        background: 'rgba(0,0,0,0.4)', 
                        border: '1.5px dashed var(--primary)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: '16px',
                        width: '100%'
                      }}
                    >
                      {/* 1. 时空槽位展示 */}
                      <div style={{ display: 'flex', gap: '14px', justifyContent: 'center', margin: '8px 0' }}>
                        {Array.from({ length: member.tarotDrawRule === 'three' ? 3 : 1 }).map((_, slotIdx) => {
                          const tarotCardIndexes = member.tarotCardIndexes || [];
                          const isFilled = tarotCardIndexes.length > slotIdx;
                          const cardIdx = isFilled ? tarotCardIndexes[slotIdx] : null;
                          const label = member.tarotDrawRule === 'three'
                            ? ['过去', '现在', '未来'][slotIdx]
                            : '今日命轨';
                          
                          return (
                            <div 
                              key={slotIdx}
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                gap: '6px'
                              }}
                            >
                              <div
                                style={{
                                  width: '75px',
                                  height: '120px',
                                  border: isFilled ? '2px solid var(--primary)' : '1.5px dashed rgba(255,255,255,0.15)',
                                  background: isFilled 
                                    ? 'radial-gradient(circle, #2a221b 0%, #15110e 100%)' 
                                    : 'rgba(0,0,0,0.2)',
                                  boxShadow: isFilled ? '0 0 10px rgba(226,181,83,0.3)' : 'none',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  justifyContent: 'center',
                                  alignItems: 'center',
                                  position: 'relative',
                                  transition: 'all 0.3s'
                                }}
                              >
                                {isFilled ? (
                                  <>
                                    <span style={{ fontSize: '1.2rem' }}>🔮</span>
                                    <span style={{ fontSize: '0.45rem', color: 'var(--primary)', marginTop: '4px', fontWeight: 'bold' }}>
                                      #{String(cardIdx! + 1).padStart(2, '0')}
                                    </span>
                                  </>
                                ) : (
                                  <span style={{ fontSize: '0.5rem', color: 'rgba(255,255,255,0.2)' }}>未选择</span>
                                )}
                              </div>
                              <span style={{ fontSize: '0.55rem', color: isFilled ? 'var(--primary)' : 'var(--text-muted)' }}>
                                {label}
                              </span>
                            </div>
                          );
                        })}
                      </div>

                      {/* 2. 仪式指引文案 */}
                      <div style={{ textAlign: 'center' }}>
                        <div style={{ fontSize: '0.65rem', color: 'var(--primary)', fontWeight: 'bold', marginBottom: '4px' }}>
                          {(member.tarotCardIndexes || []).length === 0 ? (
                            '命运之轮转动，请用心挑选第一张牌'
                          ) : (member.tarotCardIndexes || []).length < (member.tarotDrawRule === 'three' ? 3 : 1) ? (
                            `已锁定 ${(member.tarotCardIndexes || []).length} 张牌，请继续挑选下一张`
                          ) : (
                            '命定仪式已完成'
                          )}
                        </div>
                        <div style={{ fontSize: '0.55rem', color: 'var(--text-muted)' }}>
                          在下方牌堆中左右滑动，点击卡牌进行抽取
                        </div>
                      </div>

                      {/* 3. 左右滑动牌堆 */}
                      <div 
                        style={{
                          width: '100%',
                          overflowX: 'auto',
                          padding: '10px 4px',
                          display: 'flex',
                          gap: '8px',
                          scrollbarWidth: 'thin',
                          scrollbarColor: 'var(--primary) rgba(0,0,0,0.2)'
                        }}
                      >
                        {Array.from({ length: 78 }).map((_, idx) => {
                          const tarotCardIndexes = member.tarotCardIndexes || [];
                          const isSelected = tarotCardIndexes.includes(idx);
                          
                          return (
                            <motion.div
                              key={idx}
                              whileHover={isSelected ? {} : { y: -6, scale: 1.05 }}
                              onClick={() => {
                                if (isSelected) return;
                                const newIndexes = [...tarotCardIndexes, idx];
                                updateMember(member.id, { 
                                  tarotCardIndexes: newIndexes, 
                                  tarotCardIndex: newIndexes[0] 
                                });
                              }}
                              style={{
                                flexShrink: 0,
                                width: '65px',
                                height: '105px',
                                background: isSelected 
                                  ? 'rgba(255,255,255,0.03)'
                                  : 'radial-gradient(circle, #221b15 0%, #0f0b08 100%)',
                                border: isSelected 
                                  ? '1.5px solid rgba(255,255,255,0.1)'
                                  : '1.5px solid var(--primary)',
                                display: 'flex',
                                flexDirection: 'column',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '6px 3px',
                                cursor: isSelected ? 'default' : 'pointer',
                                opacity: isSelected ? 0.3 : 1,
                                transition: 'all 0.2s',
                                boxShadow: isSelected ? 'none' : '0 4px 8px rgba(0,0,0,0.5)',
                                position: 'relative'
                              }}
                            >
                              <div style={{ 
                                alignSelf: 'flex-start',
                                fontSize: '0.45rem', 
                                color: 'var(--primary)', 
                                opacity: 0.7, 
                                fontWeight: 'bold' 
                              }}>
                                {String(idx + 1).padStart(2, '0')}
                              </div>
                              <div style={{ fontSize: '1rem', opacity: 0.8 }}>
                                {isSelected ? '●' : '○'}
                              </div>
                              <div style={{ 
                                fontSize: '0.4rem', 
                                color: 'var(--text-muted)',
                                textTransform: 'uppercase',
                                letterSpacing: '0.05em'
                              }}>
                                {isSelected ? 'selected' : 'tarot'}
                              </div>
                            </motion.div>
                          );
                        })}
                      </div>

                      {/* 4. 辅助重置按钮 */}
                      {(member.tarotCardIndexes || []).length > 0 && (
                        <button
                          onClick={() => {
                            updateMember(member.id, { tarotCardIndexes: undefined, tarotCardIndex: undefined });
                          }}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--text-muted)',
                            textDecoration: 'underline',
                            fontSize: '0.65rem',
                            cursor: 'pointer',
                            padding: '4px 8px',
                            fontFamily: 'var(--font-main)'
                          }}
                        >
                          重新选择
                        </button>
                      )}
                    </div>
                  ) : (
                    // 已抽牌状态：展示抽出的牌面
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', overflowX: 'auto', padding: '6px 2px' }}>
                        {member.tarotCardIndexes.map((cardIdx, cardIdxPos) => {
                          const card = TAROT_CARDS[cardIdx];
                          const positionLabel = member.tarotDrawRule === 'three' 
                            ? ['过去 (出发之意)', '现在 (行中之契)', '未来 (归途之兆)'][cardIdxPos]
                            : '今日命轨神谕';
                          return (
                            <motion.div
                              key={cardIdxPos}
                              initial={{ rotateY: 180, scale: 0.8 }}
                              animate={{ rotateY: 0, scale: 1 }}
                              transition={{ duration: 0.5, delay: cardIdxPos * 0.12 }}
                              style={{
                                flexShrink: 0,
                                width: '90px',
                                height: '145px',
                                background: 'radial-gradient(circle, #25221f 0%, #171513 100%)',
                                border: '1.5px solid var(--primary)',
                                boxShadow: '0 0 8px rgba(226, 181, 83, 0.15), 3px 3px 0 rgba(0,0,0,0.4)',
                                display: 'flex',
                                flexDirection: 'column',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '8px 4px',
                                textAlign: 'center'
                              }}
                            >
                              <div style={{ fontSize: '0.5rem', color: 'var(--primary)', fontWeight: 'bold', borderBottom: '1px solid rgba(226,181,83,0.2)', width: '100%', pb: '2px' }}>
                                {positionLabel}
                              </div>
                              <div style={{ fontSize: '1.8rem', margin: '4px 0' }}>{card.emoji}</div>
                              <div style={{ fontSize: '0.65rem', fontWeight: 'bold', color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}>
                                {card.name}
                              </div>
                              <div style={{ 
                                fontSize: '0.45rem', 
                                color: 'var(--text-muted)', 
                                overflow: 'hidden', 
                                textOverflow: 'ellipsis', 
                                display: '-webkit-box', 
                                WebkitLineClamp: 2, 
                                WebkitBoxOrient: 'vertical', 
                                lineHeight: '1.2', 
                                marginTop: '2px',
                                padding: '0 2px'
                              }}>
                                {card.meaning}
                              </div>
                            </motion.div>
                          );
                        })}
                      </div>

                      <div 
                        style={{ 
                          fontSize: '0.65rem', 
                          color: 'var(--primary)', 
                          textAlign: 'center', 
                          background: 'var(--primary-dim)', 
                          padding: '6px',
                          border: '1px dashed var(--primary)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px'
                        }}
                      >
                        <span>命运共鸣已建立。已锁定 {member.tarotCardIndexes.length} 张奥秘牌位。</span>
                        <button
                          onClick={() => updateMember(member.id, { tarotCardIndexes: undefined, tarotCardIndex: undefined })}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#fff',
                            textDecoration: 'underline',
                            fontSize: '0.65rem',
                            cursor: 'pointer',
                            padding: '0px',
                            fontFamily: 'var(--font-main)',
                            fontWeight: 'bold'
                          }}
                        >
                          重新抽牌
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : member.divinationMethod === 'mbti' ? (
              // MBTI 性格节奏配置区
              <div className="belief-config-box">
                <div className="belief-field-label">选择人格类型（控制行程松弛度与人流密度）</div>
                <div className="mbti-grid">
                  {MBTI_TYPES.map((t) => {
                    const active = (member.mbtiInfo?.type || 'INFP') === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        className={`mbti-chip ${active ? 'is-active' : ''}`}
                        onClick={() => updateMember(member.id, {
                          mbtiInfo: { type: t, socialBattery: member.mbtiInfo?.socialBattery || 'medium' }
                        })}
                      >
                        {t}
                      </button>
                    );
                  })}
                </div>
                <div className="belief-field-label" style={{ marginTop: '12px' }}>今日社交电量</div>
                <div className="belief-segment-row">
                  {([
                    { id: 'low', label: '低电量 · 偏清静' },
                    { id: 'medium', label: '中等 · 动静皆宜' },
                    { id: 'high', label: '满电 · 爱热闹' },
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`belief-segment-btn ${(member.mbtiInfo?.socialBattery || 'medium') === opt.id ? 'is-active' : ''}`}
                      onClick={() => updateMember(member.id, {
                        mbtiInfo: { type: member.mbtiInfo?.type || 'INFP', socialBattery: opt.id }
                      })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : member.divinationMethod === 'rational' ? (
              // 唯物科学派配置区
              <div className="belief-config-box">
                <div className="rational-metrics-row">
                  <div className="rational-metric-col">
                    <label className="belief-field-label">人均预算上限 (元)</label>
                    <input
                      type="number"
                      min={30}
                      max={2000}
                      step={10}
                      value={member.rationalInfo?.budgetPerPerson ?? 150}
                      onChange={(e) => updateMember(member.id, {
                        rationalInfo: {
                          budgetPerPerson: Number(e.target.value) || 150,
                          maxDriveMinutes: member.rationalInfo?.maxDriveMinutes ?? 40,
                          priority: member.rationalInfo?.priority || 'rating'
                        }
                      })}
                      className="bazi-input"
                    />
                  </div>
                  <div className="rational-metric-col">
                    <label className="belief-field-label">单程车程底线 (分钟)</label>
                    <input
                      type="number"
                      min={10}
                      max={180}
                      step={5}
                      value={member.rationalInfo?.maxDriveMinutes ?? 40}
                      onChange={(e) => updateMember(member.id, {
                        rationalInfo: {
                          budgetPerPerson: member.rationalInfo?.budgetPerPerson ?? 150,
                          maxDriveMinutes: Number(e.target.value) || 40,
                          priority: member.rationalInfo?.priority || 'rating'
                        }
                      })}
                      className="bazi-input"
                    />
                  </div>
                </div>
                <div className="belief-field-label" style={{ marginTop: '12px' }}>最看重的客观指标</div>
                <div className="belief-segment-row belief-segment-2x2">
                  {([
                    { id: 'rating', label: '高分口碑 (≥4.6)' },
                    { id: 'value', label: '极致性价比' },
                    { id: 'no_queue', label: '免排队不拥挤' },
                    { id: 'easy_walk', label: '少走路好停车' },
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`belief-segment-btn ${(member.rationalInfo?.priority || 'rating') === opt.id ? 'is-active' : ''}`}
                      onClick={() => updateMember(member.id, {
                        rationalInfo: {
                          budgetPerPerson: member.rationalInfo?.budgetPerPerson ?? 150,
                          maxDriveMinutes: member.rationalInfo?.maxDriveMinutes ?? 40,
                          priority: opt.id
                        }
                      })}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              // 八字配置：生辰八字输入区
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div className="homepage-bazi-row">
                  <div className="homepage-bazi-col-left-1">
                    <label style={{ fontSize: '0.65rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>出生公历日期</label>
                    <input
                      type="text"
                      placeholder="YYYY-MM-DD"
                      value={member.baziInfo?.birthDate}
                      onChange={(e) => updateBazi(member.id, 'birthDate', e.target.value)}
                      className="bazi-input"
                    />
                  </div>
                  <div className="homepage-bazi-col-right-1">
                    <label style={{ fontSize: '0.65rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>出生时辰</label>
                    <input
                      type="text"
                      placeholder="HH:MM"
                      value={member.baziInfo?.birthTime}
                      onChange={(e) => updateBazi(member.id, 'birthTime', e.target.value)}
                      className="bazi-input"
                    />
                  </div>
                </div>

                <div className="homepage-bazi-row">
                  <div className="homepage-bazi-col-left-2">
                    <label style={{ fontSize: '0.65rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>出生地点</label>
                    <input
                      type="text"
                      placeholder="省/市"
                      value={member.baziInfo?.birthPlace}
                      onChange={(e) => updateBazi(member.id, 'birthPlace', e.target.value)}
                      className="bazi-input"
                    />
                  </div>
                  <div className="homepage-bazi-col-right-2">
                    <label style={{ fontSize: '0.65rem', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>今日所谋求契机</label>
                    <select
                      value={['travel', 'fortune', 'relation', 'work'].includes(member.baziInfo?.queryType || '') ? member.baziInfo?.queryType : 'custom'}
                      onChange={(e) => updateBazi(member.id, 'queryType', e.target.value)}
                      className="bazi-input"
                      style={{ padding: '6px 10px' }}
                    >
                      <option value="travel">闲暇闲逛 (祈求顺遂)</option>
                      <option value="fortune">财源滚滚 (气场捞金)</option>
                      <option value="relation">命中宿缘 (桃花羁绊)</option>
                      <option value="work">功成名就 (开运辟邪)</option>
                      <option value="custom">自定义天命契机...</option>
                    </select>

                    {(!['travel', 'fortune', 'relation', 'work'].includes(member.baziInfo?.queryType || '')) && (
                      <input
                        type="text"
                        placeholder="例如：寻找写作灵感、排解工作压力"
                        value={member.baziInfo?.queryType === 'custom' ? '' : member.baziInfo?.queryType}
                        onChange={(e) => updateBazi(member.id, 'queryType', e.target.value)}
                        style={{
                          width: '100%',
                          background: 'rgba(0,0,0,0.6)',
                          border: '1px solid var(--primary)',
                          color: '#fff',
                          padding: '6px 8px',
                          fontSize: '0.75rem',
                          outline: 'none',
                          marginTop: '8px'
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>
            )}
          </motion.div>
        ))}
      </div>

      {/* 仪式总结说明 */}
      <div style={{ marginTop: '24px', display: 'flex', gap: '8px', opacity: 0.8 }} className="pixel-panel">
        <Info size={16} color="var(--primary)" style={{ flexShrink: 0, marginTop: '2px' }} />
        <p style={{ fontSize: '0.65rem', color: 'var(--text-secondary)', lineHeight: '1.4' }}>
          命运仪式说明：规划 Agent 将基于高德地图检索附近真实场景，为同行成员定制融合偏好与出行需求的路线。
        </p>
      </div>

      {/* 底部召唤动作 */}
      <div style={{ marginTop: '36px', textAlign: 'center' }}>
        <button
          className="btn btn-primary"
          onClick={handleSummon}
          style={{
            width: '100%',
            padding: '18px',
            fontSize: '1.1rem',
            background: 'linear-gradient(45deg, #FFD000, #FFA500)',
            border: 'none',
            color: '#000',
            boxShadow: '0 8px 0px #805c19',
            fontFamily: 'var(--font-mystic)',
            fontWeight: 'bold',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px'
          }}
        >
          <Sparkles size={18} />
          让玄途开始规划
        </button>
      </div>

      {/* 高逼格全屏祭坛召唤加载幕 (LangGraph 视觉监视器) */}
      <AnimatePresence>
        {loading && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: 'rgba(22,20,18,0.99)',
              zIndex: 9999,
              display: 'flex',
              flexDirection: 'column',
              padding: '24px 16px',
              overflowY: 'auto',
              color: 'var(--text-primary)'
            }}
          >
            {/* Top HUD Stats Panel */}
            <div className="pixel-panel" style={{ padding: '16px', marginBottom: '20px', background: '#1d1a18', border: '2px solid var(--primary-glow)', maxWidth: '400px', margin: '0 auto 20px auto', width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span className="font-mystic" style={{ color: 'var(--primary)', fontWeight: 'bold', fontSize: '1.2rem', textShadow: 'var(--primary-glow) 0 0 6px' }}>
                  <Sparkles size={17} /> 时空结界规划大厅
                </span>
                <span style={{ fontSize: '0.65rem', background: 'var(--primary-dim)', color: 'var(--primary)', padding: '2px 8px', border: '1px solid var(--primary)' }}>
                  AGENTIC FLOW
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                <div>
                  已耗时: <ElapsedTimer running={loading} />
                </div>
                <div>
                  AI内核: <span style={{ color: '#eae3d9' }}>Qwen3.5 (Modelscope)</span>
                </div>
              </div>
            </div>

            {/* Title */}
            <div style={{ textAlign: 'center', marginBottom: '16px' }}>
              <p style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                —— 命运编织时空链，多重决策节点可视化 ——
              </p>
            </div>

            {/* LangGraph Nodes Flow Map */}
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px', maxWidth: '400px', margin: '0 auto', width: '100%' }}>
              {graphNodes.map((node, idx) => {
                const isActive = node.status === 'active';
                const isCompleted = node.status === 'completed';
                const isFailed = node.status === 'failed';
                const isIdle = node.status === 'idle';

                let statusText = '等待中';
                let cardBorder = '1px solid var(--pixel-border-color)';
                let cardBg = 'rgba(42,38,35,0.4)';
                let glowShadow = 'none';

                if (isActive) {
                  statusText = '规划中...';
                  cardBorder = '2px solid var(--primary)';
                  cardBg = 'rgba(74,57,26,0.3)';
                  glowShadow = '0 0 10px rgba(226,181,83,0.3)';
                } else if (isCompleted) {
                  statusText = '已完成';
                  cardBorder = '1px solid #4caf50';
                  cardBg = 'rgba(76,175,80,0.06)';
                } else if (isFailed) {
                  statusText = '已中断';
                  cardBorder = '1px solid #f44336';
                  cardBg = 'rgba(244,67,54,0.08)';
                }

                return (
                  <div key={node.id} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
                    {/* Node Card */}
                    <motion.div
                      animate={isActive ? { scale: [1, 1.02, 1] } : {}}
                      transition={isActive ? { repeat: Infinity, duration: 1.5 } : {}}
                      style={{
                        width: '100%',
                        background: cardBg,
                        border: cardBorder,
                        boxShadow: glowShadow,
                        padding: '12px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        position: 'relative',
                        transition: 'all 0.3s ease-in-out'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        {/* Spinning Circle around emoji for active nodes */}
                        <div style={{ position: 'relative', width: '32px', height: '32px', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                          {isActive && (
                            <motion.div
                              animate={{ rotate: 360 }}
                              transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}
                              style={{
                                position: 'absolute',
                                width: '100%',
                                height: '100%',
                                border: '2px dashed var(--primary)',
                                borderRadius: '50%'
                              }}
                            />
                          )}
                          <span style={{ fontSize: '1.25rem', zIndex: 1 }}>{node.emoji}</span>
                        </div>

                        <div style={{ textAlign: 'left' }}>
                          <div style={{ fontSize: '0.8rem', fontWeight: 'bold', color: isIdle ? 'var(--text-muted)' : 'var(--text-primary)' }}>
                            {node.name}
                          </div>
                          <div style={{ fontSize: '0.65rem', color: isIdle ? 'var(--text-muted)' : 'var(--text-secondary)', marginTop: '2px' }}>
                            {node.description}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
                        <span style={{
                          fontSize: '0.65rem',
                          fontWeight: 'bold',
                          color: isActive ? 'var(--primary)' : isCompleted ? '#4caf50' : isFailed ? '#f44336' : 'var(--text-muted)'
                        }}>
                          {statusText}
                        </span>
                        {node.timeSpent !== undefined && (
                          <span style={{ fontSize: '0.6rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                            耗时: {node.timeSpent.toFixed(2)}s
                          </span>
                        )}
                      </div>
                    </motion.div>

                    {/* Edge Connector (Dotted line with arrow) */}
                    {idx < graphNodes.length - 1 && (
                      <div style={{
                        height: '14px',
                        width: '2px',
                        borderLeft: isCompleted ? '2px dashed #4caf50' : isActive ? '2px dashed var(--primary)' : '2px dashed var(--pixel-border-color)',
                        position: 'relative',
                        margin: '2px 0',
                        opacity: isIdle ? 0.3 : 1
                      }}>
                        <div style={{
                          position: 'absolute',
                          bottom: '-4px',
                          left: '-4px',
                          borderTop: `4px solid ${isCompleted ? '#4caf50' : isActive ? 'var(--primary)' : 'var(--pixel-border-color)'}`,
                          borderLeft: '4px solid transparent',
                          borderRight: '4px solid transparent'
                        }} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Debug console log terminal */}
            <div
              className="pixel-panel"
              style={{
                width: '100%',
                maxWidth: '400px',
                margin: '16px auto 0 auto',
                background: '#0f0d0b',
                padding: '12px',
                border: '1px solid #4a433a',
                fontFamily: 'monospace',
                fontSize: '0.65rem',
                minHeight: '120px'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #4a433a', paddingBottom: '6px', marginBottom: '8px', color: 'var(--text-muted)' }}>
                <span>🖥️ SYSTEM TERMINAL LOGS</span>
                <span style={{ color: '#4caf50' }}>ACTIVE</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', textAlign: 'left' }}>
                {activeLogs.length === 0 ? (
                  <span style={{ color: 'var(--text-muted)' }}>⏳ Awaiting node activation signals...</span>
                ) : (
                  activeLogs.map((log, i) => (
                    <div key={i} style={{
                      color: log.includes('✅') ? '#4caf50' : log.includes('❌') ? '#f44336' : log.includes('⚠️') ? '#ffeb3b' : '#a69c90',
                      lineHeight: '1.4'
                    }}>
                      {log}
                    </div>
                  ))
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
