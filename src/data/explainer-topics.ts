/** Темы разборов. Каждый разбор живёт ровно в одной теме, это проверяет scripts/check.ts. */
export const EXPLAINER_TOPICS: { id: string; title: string; ids: string[] }[] = [
  { id: 'polite', title: 'Вежливость', ids: ['nihao', 'zaijian', 'xiexie', 'duibuqi', 'meiguanxi', 'buhaoyisi', 'qing', 'meiwenti', 'suibian', 'jiayou', 'lihai'] },
  { id: 'feel', title: 'Чувства', ids: ['xihuan', 'xihuan-extra', 'gaoxing', 'nanguo', 'shengqi', 'haipa', 'ganga', 'lei', 'mang', 'haokan'] },
  { id: 'want', title: 'Хочу и могу', ids: ['xiang', 'keyi', 'keyima', 'hui', 'yinggai', 'xiwang', 'buyao', 'rang', 'bang', 'gei'] },
  { id: 'think', title: 'Мнение', ids: ['juede', 'zhidao', 'tingdong', 'zhende', 'qishi', 'bushi', 'keneng', 'gaosu'] },
  { id: 'ask', title: 'Вопросы', ids: ['wen', 'shenme', 'nali', 'zenme', 'duoshao', 'weishenme', 'haishi'] },
  { id: 'time', title: 'Время', ids: ['mashang', 'yijing', 'zhengzai', 'changchang', 'deng', 'chidao', 'kuai', 'man', 'ranhou'] },
  { id: 'home', title: 'Еда и отдых', ids: ['chifan', 'haochi', 'haohe', 'xiuxi', 'shuijiao', 'dianying', 'yinyue', 'shouji'] },
  { id: 'city', title: 'Дела и город', ids: ['pengyou', 'yiqi', 'ziji', 'gongzuo', 'xuexi', 'kaoshi', 'mai', 'gui', 'pianyi', 'zhao', 'yuan', 'lvyou', 'paizhao'] },
  { id: 'weather', title: 'Погода и тело', ids: ['tianqi', 're', 'leng', 'xiayu', 'teng', 'yundong'] },
  { id: 'small', title: 'Маленькие слова', ids: ['ba', 'bei', 'taile', 'youdian', 'feichang', 'hai', 'zai', 'you', 'cai', 'jiu', 'dou', 'ye'] },
  { id: 'link', title: 'Связки', ids: ['suoyi', 'buguo', 'ruguo', 'suiran', 'yibian', 'bijiao', 'yuelaiyue'] },
]
