import { saveCurrentUser, saveJointPlan, type JointPlanResult } from '../store';

const DEMO_PLAN: JointPlanResult = {
  id: 'plan_demo_harmonizer',
  timeBudget: 4,
  divinationSynthesis:
    '今日结界内东方水木气场与西方星币能量交汇，同时兼顾唯物派的通勤与性价比红线。最终锁定西溪湿地一带，既有临水缓行的安稳吉势，又有高口碑茶舍的松弛出片氛围。',
  harmonyScore: 94,
  weatherInfo: {
    source: 'open-meteo',
    city: '杭州',
    summary: '杭州今日晴 8~21°C，降水概率 0%',
    isRainy: false,
    advice: '出行日天气舒适，已自然衔接户外临水缓行与室内茶社点位。',
  },
  conflictResolutions: [
    {
      conflictPair: '大雷 (八字黄历) × 小花 (塔罗星象)',
      conflictDetail: '长辈忌讳午时奔波想早起出发，伴侣周末想睡到自然醒',
      compromisePlan: '锁定 10:15 巳时出发，避开早高峰与正午燥热，兼顾多睡 2 小时与吉时出游',
    },
    {
      conflictPair: '小花 (塔罗星象) × 阿强 (唯物科学)',
      conflictDetail: '伴侣想要临湖高颜值下午茶，死党坚持人均不过百且不排队',
      compromisePlan: '精选湿地外围 4.8 分临湖茶舍，人均 ¥92 且提前预约免排队',
    },
  ],
  compromiseAward: {
    memberName: '阿强 (死党)',
    reason: '为配合拍照和慢节奏主动放弃了特种兵打卡计划',
    rewardTitle: '今日下午茶点单绝对决定权 + 下次权重 ×2',
  },
  persuasionCards: [
    {
      memberId: 'bound_family_1',
      memberName: '大雷 (爸爸)',
      beliefSystem: 'bazi',
      headline: '巳时水木吉行帖',
      persuasionCopy:
        '周六 10:15 往西偏北水木之地缓行，正合您命局喜水木之气。午间临湖清淡用膳避开燥火，全程平路不爬坡，利家宅和气。',
      wechatShareText:
        '爸，这周六10点多去西溪湿地转转，临水空气好还不用爬山，中午在边上吃清淡私房菜，时间正合适不折腾！',
      keyHook: '吉时缓行 · 避开奔波冲克',
    },
    {
      memberId: 'bound_partner_1',
      memberName: '小花 (伴侣)',
      beliefSystem: 'tarot',
      headline: '星币九 · 湖畔疗愈指引',
      persuasionCopy:
        '牌面能量指向被绿意与水面包裹的静谧角落。午后湖风刚好吹散这周的水逆疲惫，临窗光影极柔，随手拍都很有电影感。',
      wechatShareText:
        '宝，周末带你去西溪一家超美的临湖茶舍放空！不用早起，10点多出发，光影超好拍还能顺便把这周疲惫卸掉~',
      keyHook: '情绪补能 · 治愈出片率拉满',
    },
    {
      memberId: 'bound_friend_1',
      memberName: '阿强 (死党)',
      beliefSystem: 'rational',
      headline: '路线效率与性价比核验单',
      persuasionCopy:
        '高德实测单程 31 分钟，地面停车场充裕；所选两处均为 4.8 分以上口碑店，综合人均 ¥92，10:30 前入园避开 80% 排队人流。',
      wechatShareText:
        '强哥，路线算过账了：开车31分钟好停车，4.8分口碑店人均92，不用排队不绕路，性价比拉满。',
      keyHook: '车程 31min · 4.8分 · 人均 ¥92',
    },
  ],
  members: [
    {
      id: 'bound_family_1',
      name: '大雷 (爸爸)',
      divinationMethod: 'bazi',
      baziInfo: {
        birthDate: '1970-05-10',
        birthTime: '08:30',
        birthPlace: '杭州',
        queryType: 'fortune',
      },
    },
    {
      id: 'bound_partner_1',
      name: '小花 (伴侣)',
      divinationMethod: 'tarot',
      mood: 'tired',
    },
    {
      id: 'bound_friend_1',
      name: '阿强 (死党)',
      divinationMethod: 'rational',
      rationalInfo: {
        budgetPerPerson: 150,
        maxDriveMinutes: 40,
        priority: 'no_queue',
      },
    },
  ],
  itinerary: [
    {
      id: 'ev1',
      timeSlot: '10:15 - 12:00',
      activityName: '西溪临水缓行',
      mysticReasoning: '临水木气充盈，平路缓行兼顾长辈体能与伴侣松弛感，上午入园避开人流高峰。',
      poi: {
        id: 'p1',
        name: '西溪国家湿地公园·周家村',
        type: '公园湿地',
        rating: 4.8,
        reviews: 3200,
        tags: ['临水', '平路'],
        distance: 6800,
        direction: '西北',
        location: [120.066, 30.271],
        openHours: '08:30-17:30',
        address: '天目山路518号',
      },
    },
    {
      id: 'ev2',
      timeSlot: '12:15 - 14:00',
      activityName: '湖畔私房清膳',
      mysticReasoning: '高口碑临湖餐厅，菜品清淡不燥火且人均 ¥92 严守唯物预算底线。',
      poi: {
        id: 'p2',
        name: '栖溪临湖茶社',
        type: '茶社/私房菜',
        rating: 4.8,
        reviews: 860,
        tags: ['临湖', '免排队'],
        distance: 7100,
        direction: '西北',
        location: [120.071, 30.274],
        openHours: '10:00-21:00',
        address: '西溪湿地福堤入口',
      },
    },
  ],
  individualReadings: [],
  createdAt: new Date().toISOString(),
};

export function maybeSeedDevDemo(): void {
  if (!import.meta.env.DEV) return;
  const params = new URLSearchParams(window.location.search);
  if (params.get('demo') !== 'harmonizer') return;

  saveCurrentUser({
    id: 'demo_u1',
    username: '星途体验官',
    email: 'demo@xuantu.local',
    level: 2,
    exp: 120,
    divinationPreference: 'tarot',
  });
  localStorage.removeItem('plc_bound_members');
  saveJointPlan(DEMO_PLAN);
}
