// Built-in Rail 2.0 icon kit (30 workspace badges + 30 workstream line icons).
// Generated from the TASK-112 icon-kit manifest and SVGs; no runtime dependency on the source files.
export type IconKitKind = 'workspace' | 'workstream'
export interface IconColorDef { id: string; label: string; labelEn: string; hex: string; dark: string }
export interface IconKitItem { id: string; kind: IconKitKind; label: string; labelEn: string; group: string; keywords: string[]; background?: string; light?: string; dark?: string; svg: string }
export interface IconGroupDef { id: string; label: string; labelEn: string; kind: IconKitKind; items: string[] }
export const ICON_KIT_COLORS: readonly IconColorDef[] = [
  { id: "graphite", label: "石墨灰", labelEn: "Graphite", hex: "#585C66", dark: "#AEB2BD" },
  { id: "forest", label: "森林绿", labelEn: "Forest Green", hex: "#3F6B52", dark: "#84C29F" },
  { id: "teal", label: "青碧", labelEn: "Teal", hex: "#3D6A6E", dark: "#7CC0C4" },
  { id: "slate", label: "岩蓝", labelEn: "Slate Blue", hex: "#4B6380", dark: "#93B2D6" },
  { id: "lavender", label: "雾紫", labelEn: "Lavender", hex: "#6B6387", dark: "#B3A8D6" },
  { id: "rose", label: "玫粉", labelEn: "Rose Pink", hex: "#7C5A6E", dark: "#D2A3BC" },
  { id: "terracotta", label: "陶橙", labelEn: "Terracotta", hex: "#8C6049", dark: "#D6A283" },
  { id: "amber", label: "琥珀金", labelEn: "Amber Gold", hex: "#8A7248", dark: "#D6BD80" },
  { id: "coral", label: "珊瑚红", labelEn: "Coral Red", hex: "#945451", dark: "#DD9693" },
]
export const WORKSPACE_ICON_GROUPS: readonly IconGroupDef[] = [
  { id: "engineering", label: "工程开发", labelEn: "Engineering", kind: 'workspace', items: ["terminal","api","database","circuit","chip","blocks"] },
  { id: "intelligence", label: "云端与智能", labelEn: "Cloud & AI", kind: 'workspace', items: ["cloud","ai","robot","robot-arm","automation","lab"] },
  { id: "product", label: "产品与终端", labelEn: "Product & Devices", kind: 'workspace', items: ["desktop","mobile","camera","waveform","pen","cube"] },
  { id: "growth", label: "增长与业务", labelEn: "Growth & Business", kind: 'workspace', items: ["rocket","compass","satellite","radar","growth","globe"] },
  { id: "personal", label: "组织与个人", labelEn: "Org & Personal", kind: 'workspace', items: ["book","briefcase","shield","home","star","diamond"] },
]
export const WORKSTREAM_ICON_GROUPS: readonly IconGroupDef[] = [
  { id: "delivery", label: "项目推进", labelEn: "Delivery", kind: 'workstream', items: ["project","sprint","milestone","layers","release","roadmap"] },
  { id: "quality", label: "质量运维", labelEn: "Quality & Ops", kind: 'workstream', items: ["bug","test-shield","performance","monitor","security","cleanup"] },
  { id: "research", label: "调研决策", labelEn: "Research & Decisions", kind: 'workstream', items: ["research","target","idea","telescope","filter","merge"] },
  { id: "collaboration", label: "文档协作", labelEn: "Docs & Collaboration", kind: 'workstream', items: ["document","notebook","discussion","inbox","presentation","translate"] },
  { id: "focus", label: "重点专题", labelEn: "Focus Tracks", kind: 'workstream', items: ["priority","hourglass","anchor","plugin","bookmark","crown"] },
]
export const ICON_GROUPS: readonly IconGroupDef[] = [...WORKSPACE_ICON_GROUPS, ...WORKSTREAM_ICON_GROUPS]
export const workspaceIcons: readonly IconKitItem[] = [
  { id: "terminal", kind: 'workspace', label: "代码终端", labelEn: "Terminal", group: "engineering", background: "#40444F", keywords: ["代码","终端","命令行","开发","shell","code","cli","dev"], svg: "<rect x=\"2\" y=\"4\" width=\"20\" height=\"16\" rx=\"2\"/><path d=\"M6 9l4 3-4 3M13 15h5\"/>" },
  { id: "cloud", kind: 'workspace', label: "云端架构", labelEn: "Cloud", group: "intelligence", background: "#476279", keywords: ["云","云端","架构","cloud","infra","server"], svg: "<path d=\"M7 18a5 5 0 0 1-.8-9.9A6 6 0 0 1 17.8 7a5.5 5.5 0 0 1-.3 11H7Z\"/>" },
  { id: "desktop", kind: 'workspace', label: "桌面应用", labelEn: "Desktop App", group: "product", background: "#555965", keywords: ["桌面","应用","窗口","desktop","app","window"], svg: "<rect x=\"2.5\" y=\"4\" width=\"19\" height=\"16\" rx=\"2\"/><path d=\"M3 8.5h18M6.5 6.3h.1\"/>" },
  { id: "mobile", kind: 'workspace', label: "移动设备", labelEn: "Mobile", group: "product", background: "#536879", keywords: ["移动","手机","app","mobile","ios","android"], svg: "<rect x=\"6.5\" y=\"2\" width=\"11\" height=\"20\" rx=\"2.5\"/><path d=\"M10 18.5h4\"/>" },
  { id: "database", kind: 'workspace', label: "数据库", labelEn: "Database", group: "engineering", background: "#466E6C", keywords: ["数据库","存储","db","database","sql","data"], svg: "<ellipse cx=\"12\" cy=\"5.5\" rx=\"8\" ry=\"3.5\"/><path d=\"M4 5.5v13C4 20.4 7.6 22 12 22s8-1.6 8-3.5v-13M4 12c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5\"/>" },
  { id: "api", kind: 'workspace', label: "API 接口", labelEn: "API", group: "engineering", background: "#6A5B78", keywords: ["接口","api","http","服务","service"], svg: "<path d=\"M10 5 4 12l6 7M14 5l6 7-6 7\"/>" },
  { id: "ai", kind: 'workspace', label: "AI 神经网络", labelEn: "AI Neural Network", group: "intelligence", background: "#6B6585", keywords: ["人工智能","ai","神经网络","模型","model","ml","neural"], svg: "<path d=\"M12 2.5 14.7 8.8 21.5 12l-6.8 3.2-2.7 6.3-2.7-6.3L2.5 12l6.8-3.2Z\"/><path fill=\"currentColor\" stroke=\"none\" d=\"M18 3h3v3h-3z\"/>" },
  { id: "robot", kind: 'workspace', label: "机器人", labelEn: "Robot", group: "intelligence", background: "#6A6B81", keywords: ["机器人","robot","bot"], svg: "<rect x=\"3\" y=\"7\" width=\"18\" height=\"13\" rx=\"3\"/><path d=\"M12 3v4M1.5 11v5M22.5 11v5\"/><path fill=\"currentColor\" stroke=\"none\" d=\"M7 11h3v3H7zM14 11h3v3h-3z\"/>" },
  { id: "chip", kind: 'workspace', label: "智能芯片", labelEn: "Smart Chip", group: "engineering", background: "#546F68", keywords: ["芯片","硬件","chip","hardware","cpu","gpu"], svg: "<rect x=\"5\" y=\"5\" width=\"14\" height=\"14\" rx=\"2\"/><rect x=\"9\" y=\"9\" width=\"6\" height=\"6\" rx=\"1\"/><path d=\"M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3\"/>" },
  { id: "automation", kind: 'workspace', label: "自动化", labelEn: "Automation", group: "intelligence", background: "#8C7056", keywords: ["自动化","流程","automation","workflow","pipeline"], svg: "<path d=\"M6 7A8 8 0 0 1 20 12M20 7v5h-5M18 17A8 8 0 0 1 4 12m0 5v-5h5\"/>" },
  { id: "lab", kind: 'workspace', label: "实验室", labelEn: "Laboratory", group: "intelligence", background: "#657B72", keywords: ["实验室","实验","lab","science","experiment"], svg: "<path d=\"M9 3h6M10 3v7l-6 9a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3l-6-9V3M7.5 15h9\"/>" },
  { id: "rocket", kind: 'workspace', label: "火箭", labelEn: "Rocket", group: "growth", background: "#985E54", keywords: ["火箭","发布","启动","rocket","launch","ship"], svg: "<path d=\"M9 15 5 11l3-5c3-3 8-3 12-3 0 4 0 9-3 12l-5 3-3-3ZM8 7l-4 2-1 5 5-1M17 15l-2 5-5 1 1-5M4 20l3-3\"/><circle cx=\"15\" cy=\"8\" r=\"2\"/>" },
  { id: "robot-arm", kind: 'workspace', label: "机械臂", labelEn: "Robot Arm", group: "intelligence", background: "#6F6B62", keywords: ["机械臂","机器人","制造","robot arm","robotic","arm","manufacture"], svg: "<path d=\"M4 21h16M8 21v-5l4-5M12 11l-2-3 3-3 5 4-3 6M16 4l3 1 1 4-2 1\"/><circle cx=\"11\" cy=\"9\" r=\"1.5\"/>" },
  { id: "circuit", kind: 'workspace', label: "电路板", labelEn: "Circuit Board", group: "engineering", background: "#536C61", keywords: ["电路","硬件","板","circuit","board","electronics"], svg: "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\"/><rect x=\"9\" y=\"9\" width=\"6\" height=\"6\" rx=\"1\"/><path d=\"M7 3v5l2 1M21 7h-5l-1 2M3 17h5l1-2M17 21v-5l-2-1\"/>" },
  { id: "cube", kind: 'workspace', label: "3D 模型", labelEn: "3D Cube", group: "product", background: "#55677B", keywords: ["立方体","3d","模型","cube","model","box"], svg: "<path d=\"M12 2.5 21 7.5v9L12 21.5l-9-5v-9l9-5Zm0 10L3 7.5m9 5 9-5m-9 5v9\"/>" },
  { id: "compass", kind: 'workspace', label: "精密指南针", labelEn: "Compass", group: "growth", background: "#89795D", keywords: ["指南针","方向","探索","compass","navigation","explore"], svg: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8Z\"/>" },
  { id: "satellite", kind: 'workspace', label: "卫星信号", labelEn: "Satellite", group: "growth", background: "#6E7188", keywords: ["卫星","信号","通信","satellite","signal","space","network"], svg: "<path d=\"m7 17 4-4m-4-8 11 11M5 6a8 8 0 0 0 10 10M15 3a6 6 0 0 1 6 6\"/>" },
  { id: "radar", kind: 'workspace', label: "雷达扫描", labelEn: "Radar", group: "growth", background: "#5D7469", keywords: ["雷达","扫描","监控","radar","scan","monitor"], svg: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7a5 5 0 1 0 5 5M12 12l6-6\"/><path fill=\"currentColor\" stroke=\"none\" d=\"M10.5 10.5h3v3h-3z\"/>" },
  { id: "pen", kind: 'workspace', label: "设计画板", labelEn: "Design Pen", group: "product", background: "#8B687D", keywords: ["画笔","设计","画板","pen","design","draw","canvas"], svg: "<path d=\"m12 2.5 8 8-2 7-6 4-6-4-2-7 8-8Zm0 19v-8\"/><circle cx=\"12\" cy=\"11\" r=\"2\"/>" },
  { id: "blocks", kind: 'workspace', label: "积木模块", labelEn: "Blocks", group: "engineering", background: "#6B7182", keywords: ["积木","模块","组件","blocks","module","component"], svg: "<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/>" },
  { id: "diamond", kind: 'workspace', label: "品牌钻石", labelEn: "Diamond", group: "personal", background: "#8D675A", keywords: ["钻石","品牌","精品","diamond","brand","premium"], svg: "<path d=\"M3 8 7 3h10l4 5-9 13L3 8Zm0 0h18M8 8l4 13 4-13\"/>" },
  { id: "camera", kind: 'workspace', label: "相机影像", labelEn: "Camera", group: "product", background: "#596D76", keywords: ["相机","影像","摄影","camera","photo","video"], svg: "<path d=\"M4 6h4l1.5-3h5L16 6h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z\"/><circle cx=\"12\" cy=\"13\" r=\"4\"/>" },
  { id: "waveform", kind: 'workspace', label: "音频波形", labelEn: "Audio Waveform", group: "product", background: "#746584", keywords: ["音频","波形","声音","audio","waveform","sound","music"], svg: "<path d=\"M3 10v4M7.5 6v12M12 3v18M16.5 6v12M21 10v4\"/>" },
  { id: "book", kind: 'workspace', label: "书本知识库", labelEn: "Book Library", group: "personal", background: "#717C58", keywords: ["书本","知识库","文档","book","knowledge","library","docs"], svg: "<path d=\"M12 6C9 3 5 3 2.5 4v15c4-1 7-.5 9.5 2 2.5-2.5 5.5-3 9.5-2V4C19 3 15 3 12 6v15\"/>" },
  { id: "growth", kind: 'workspace', label: "增长趋势", labelEn: "Growth Chart", group: "growth", background: "#607A65", keywords: ["增长","趋势","数据","growth","chart","analytics","trend"], svg: "<path d=\"M3 3v18h18M6 15l5-5 4 3 6-7m-5 0h5v5\"/>" },
  { id: "globe", kind: 'workspace', label: "全球业务", labelEn: "Globe", group: "growth", background: "#506F81", keywords: ["全球","世界","国际化","globe","global","world","i18n"], svg: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M3 12h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z\"/>" },
  { id: "briefcase", kind: 'workspace', label: "商业", labelEn: "Business Briefcase", group: "personal", background: "#92745D", keywords: ["商业","工作","业务","briefcase","business","work"], svg: "<rect x=\"2.5\" y=\"7\" width=\"19\" height=\"14\" rx=\"2\"/><path d=\"M8 7V4h8v3M3 12h18M10 12v2h4v-2\"/>" },
  { id: "shield", kind: 'workspace', label: "安全", labelEn: "Security Shield", group: "personal", background: "#636C74", keywords: ["安全","防护","shield","security","safe"], svg: "<path d=\"M12 2.5 21 6v7c0 4.4-4.4 6.8-9 9.5C7.4 19.8 3 17.4 3 13V6l9-3.5Zm-4 10 2.5 2.5 5.5-5.5\"/>" },
  { id: "home", kind: 'workspace', label: "个人主页", labelEn: "Personal Home", group: "personal", background: "#857C69", keywords: ["主页","个人","家","home","personal","house"], svg: "<path d=\"m2.5 11 9.5-8 9.5 8M5 9v12h14V9M10 21v-7h4v7\"/>" },
  { id: "star", kind: 'workspace', label: "收藏星标", labelEn: "Star Favorite", group: "personal", background: "#8A7652", keywords: ["星标","收藏","star","favorite","bookmark"], svg: "<path fill=\"currentColor\" stroke=\"none\" d=\"M12 2.2 15 8.6 22 9.4 16.8 14.4 18.2 21.4 12 18 5.8 21.4 7.2 14.4 2 9.4 9 8.6Z\"/>" },
]
export const workstreamIcons: readonly IconKitItem[] = [
  { id: "project", kind: 'workstream', label: "立方体项目", labelEn: "Project Cube", group: "delivery", light: "#4B627C", dark: "#9AB6D4", keywords: ["项目","立方体","project","cube","workspace"], svg: "<path d=\"m12 2.5 9 5v9l-9 5-9-5v-9l9-5Zm0 10-9-5m9 5 9-5m-9 5v9\"/>" },
  { id: "merge", kind: 'workstream', label: "Git 分支合并", labelEn: "Git Merge Branch", group: "research", light: "#4B627C", dark: "#9AB6D4", keywords: ["合并","分支","git","merge","branch","pr"], svg: "<circle cx=\"6\" cy=\"5\" r=\"2\"/><circle cx=\"6\" cy=\"19\" r=\"2\"/><circle cx=\"18\" cy=\"7\" r=\"2\"/><path d=\"M6 7v10m12-8c0 5-4 6-12 6\"/>" },
  { id: "sprint", kind: 'workstream', label: "冲刺闪电", labelEn: "Sprint Lightning", group: "delivery", light: "#4B627C", dark: "#9AB6D4", keywords: ["冲刺","迭代","闪电","sprint","iteration","lightning","agile"], svg: "<path d=\"m13 2-9 12h7l-1 8 10-13h-7l1-7Z\"/>" },
  { id: "milestone", kind: 'workstream', label: "里程碑旗帜", labelEn: "Milestone Flag", group: "delivery", light: "#4B627C", dark: "#9AB6D4", keywords: ["里程碑","阶段","旗帜","milestone","flag","phase"], svg: "<path d=\"M5 22V3m0 1c4-3 7 3 11 0l3-1v12l-3 1c-4 3-7-3-11 0\"/>" },
  { id: "layers", kind: 'workstream', label: "架构图层", labelEn: "Architecture Layers", group: "delivery", light: "#4B627C", dark: "#9AB6D4", keywords: ["图层","架构","层级","layers","architecture","stack"], svg: "<path d=\"m12 3 9.5 5-9.5 5-9.5-5L12 3ZM3 12l9 5 9-5M3 16l9 5 9-5\"/>" },
  { id: "release", kind: 'workstream', label: "发版包裹", labelEn: "Release Package", group: "delivery", light: "#4B627C", dark: "#9AB6D4", keywords: ["发布","发版","包裹","release","package","deploy","ship"], svg: "<path d=\"M3 7h18v14H3Zm-1-5h20v5H2ZM9 11h6\"/>" },
  { id: "bug", kind: 'workstream', label: "缺陷修复", labelEn: "Bug Fix", group: "quality", light: "#A45950", dark: "#DC8A83", keywords: ["缺陷","修复","漏洞","bug","fix","issue","error"], svg: "<path d=\"M8 7 5 3m11 4 3-4M9 7a3 3 0 0 1 6 0M3 11h4m10 0h4M3 16h4m10 0h4M4 21l4-4m12 4-4-4M12 8v13\"/><rect x=\"7\" y=\"7\" width=\"10\" height=\"14\" rx=\"5\"/>" },
  { id: "test-shield", kind: 'workstream', label: "测试验证", labelEn: "Test Shield", group: "quality", light: "#A45950", dark: "#DC8A83", keywords: ["测试","验证","质量","test","qa","verify","shield"], svg: "<path d=\"M12 3 20 6v6c0 5-4 7-8 9-4-2-8-4-8-9V6l8-3ZM8.5 12.5l2.3 2.3 4.7-5\"/>" },
  { id: "performance", kind: 'workstream', label: "性能优化", labelEn: "Performance Gauge", group: "quality", light: "#A45950", dark: "#DC8A83", keywords: ["性能","优化","速度","performance","speed","opt","gauge"], svg: "<path d=\"M4 18a9 9 0 1 1 16 0ZM12 15l4-5M5 13h2M17 13h2M12 6v2\"/><circle cx=\"12\" cy=\"15\" r=\"1\"/>" },
  { id: "monitor", kind: 'workstream', label: "监控心跳", labelEn: "Monitor Heartbeat", group: "quality", light: "#A45950", dark: "#DC8A83", keywords: ["监控","心跳","运维","monitor","heartbeat","ops","observability"], svg: "<path d=\"M2 12h5l3-7 4 14 3-7h5\"/>" },
  { id: "security", kind: 'workstream', label: "安全加固", labelEn: "Security Lock", group: "quality", light: "#A45950", dark: "#DC8A83", keywords: ["安全","加固","锁","security","lock","secure"], svg: "<rect x=\"4\" y=\"10\" width=\"16\" height=\"11\" rx=\"2\"/><path d=\"M8 10V7a4 4 0 0 1 8 0v3M12 14v3\"/>" },
  { id: "cleanup", kind: 'workstream', label: "重构清理", labelEn: "Refactor Cleanup", group: "quality", light: "#A45950", dark: "#DC8A83", keywords: ["重构","清理","整理","cleanup","refactor","clean","tidy"], svg: "<path d=\"M9 10l8-8 3 3-8 8M5 10l9 9M3 12l5-5 8 8-5 7-8-3v-7Zm3 3 4 4\"/>" },
  { id: "research", kind: 'workstream', label: "深度调研", labelEn: "Deep Research", group: "research", light: "#92703B", dark: "#D8B571", keywords: ["调研","搜索","深度","research","search","investigate","analysis"], svg: "<circle cx=\"10.5\" cy=\"10.5\" r=\"6.5\"/><path d=\"m15.3 15.3 5.7 5.7\"/>" },
  { id: "roadmap", kind: 'workstream', label: "路线图", labelEn: "Roadmap", group: "delivery", light: "#92703B", dark: "#D8B571", keywords: ["路线图","规划","roadmap","plan","strategy"], svg: "<circle cx=\"5\" cy=\"5\" r=\"2\"/><circle cx=\"19\" cy=\"19\" r=\"2\"/><path d=\"M7 5h8a4 4 0 0 1 0 8H9a3 3 0 0 0 0 6h8\"/>" },
  { id: "target", kind: 'workstream', label: "靶心目标", labelEn: "Target Bullseye", group: "research", light: "#92703B", dark: "#D8B571", keywords: ["目标","靶心","聚焦","target","goal","focus","bullseye"], svg: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"5\"/><circle cx=\"12\" cy=\"12\" r=\"1\"/>" },
  { id: "idea", kind: 'workstream', label: "创意探索", labelEn: "Idea Explorer", group: "research", light: "#92703B", dark: "#D8B571", keywords: ["创意","探索","灵感","idea","explore","creative","lightbulb"], svg: "<path d=\"M8 17c0-3-3-4.5-3-8a7 7 0 0 1 14 0c0 3.5-3 5-3 8ZM9 21h6\"/>" },
  { id: "telescope", kind: 'workstream', label: "前瞻研究", labelEn: "Telescope Vision", group: "research", light: "#92703B", dark: "#D8B571", keywords: ["前瞻","望远镜","研究","telescope","vision","future","look"], svg: "<path d=\"m3 13 14-9 4 6-15 7-3-4Zm9 2v2m0 0-5 5m5-5 5 5m-5-5v5\"/>" },
  { id: "filter", kind: 'workstream', label: "筛选梳理", labelEn: "Filter Triage", group: "research", light: "#92703B", dark: "#D8B571", keywords: ["筛选","梳理","过滤","filter","triage","funnel"], svg: "<path d=\"M3 4h18l-7 8v7l-4 2v-9L3 4Z\"/>" },
  { id: "document", kind: 'workstream', label: "文档规范", labelEn: "Document Spec", group: "collaboration", light: "#3D7168", dark: "#85C2B3", keywords: ["文档","规范","文件","document","doc","spec","file"], svg: "<path d=\"M5 2h9l5 5v15H5ZM14 2v5h5M8 12h8M8 16h8\"/>" },
  { id: "notebook", kind: 'workstream', label: "笔记大纲", labelEn: "Notebook Outline", group: "collaboration", light: "#3D7168", dark: "#85C2B3", keywords: ["笔记","大纲","记录","notebook","notes","outline","journal"], svg: "<rect x=\"5\" y=\"3\" width=\"15\" height=\"18\" rx=\"2\"/><path d=\"M3 7h4M3 12h4M3 17h4M10 8h6M10 12h6M10 16h4\"/>" },
  { id: "discussion", kind: 'workstream', label: "讨论", labelEn: "Discussion Chat", group: "collaboration", light: "#3D7168", dark: "#85C2B3", keywords: ["讨论","聊天","对话","discussion","chat","talk","comment"], svg: "<path d=\"M20 11.5a8 8 0 0 1-8 8H4l1.8-4A8 8 0 1 1 20 11.5Z\"/><path d=\"M8 10.5h7M8 14.5h4.5\"/>" },
  { id: "inbox", kind: 'workstream', label: "收件箱跟进", labelEn: "Inbox Follow-up", group: "collaboration", light: "#3D7168", dark: "#85C2B3", keywords: ["收件箱","跟进","消息","inbox","mail","followup"], svg: "<path d=\"M3 13 6 4h12l3 9v7H3v-7Zm0 0h5l2 3h4l2-3h5\"/>" },
  { id: "presentation", kind: 'workstream', label: "演讲演示", labelEn: "Presentation Deck", group: "collaboration", light: "#3D7168", dark: "#85C2B3", keywords: ["演讲","演示","汇报","presentation","slides","deck","demo"], svg: "<path d=\"M2 4h20M4 4v12h16V4M12 16v3m0 0-4 3m4-3 4 3M8 12l3-4 4 2 2-3\"/>" },
  { id: "translate", kind: 'workstream', label: "翻译国际化", labelEn: "Translation i18n", group: "collaboration", light: "#3D7168", dark: "#85C2B3", keywords: ["翻译","国际化","语言","translate","i18n","language","localization"], svg: "<path d=\"M2 5h12M8 2v3M5 8c2 4 5 6 8 7M11 5c-1 5-4 8-8 10M13 22l4.5-10L22 22m-7.5-3h6\"/>" },
  { id: "priority", kind: 'workstream', label: "高优攻坚", labelEn: "Priority Fire", group: "focus", light: "#72658E", dark: "#B5A6DD", keywords: ["高优","攻坚","重点","priority","fire","urgent","focus"], svg: "<path d=\"M12 2c3 5 6 7 6 12a6 6 0 1 1-12 0c0-3 1.5-5 3.5-7 .5 2 1 3 2.5 4 1.5-3 1.5-6 0-9Z\"/>" },
  { id: "hourglass", kind: 'workstream', label: "倒计时", labelEn: "Hourglass Countdown", group: "focus", light: "#72658E", dark: "#B5A6DD", keywords: ["倒计时","时间","等待","hourglass","time","countdown","wait"], svg: "<path d=\"M5 3h14M5 21h14M7 3v3c0 3 10 9 10 12v3M17 3v3c0 3-10 9-10 12v3\"/>" },
  { id: "anchor", kind: 'workstream', label: "长期维护", labelEn: "Anchor Maintenance", group: "focus", light: "#72658E", dark: "#B5A6DD", keywords: ["长期","维护","稳定","锚","anchor","maintenance","stable"], svg: "<circle cx=\"12\" cy=\"5\" r=\"2\"/><path d=\"M12 7v14M7 11h10M3 14v2c0 3 4 5 9 5s9-2 9-5v-2M3 14l3 3M21 14l-3 3\"/>" },
  { id: "plugin", kind: 'workstream', label: "插件集成", labelEn: "Plugin Integration", group: "focus", light: "#72658E", dark: "#B5A6DD", keywords: ["插件","集成","扩展","plugin","integration","extension"], svg: "<path d=\"M4 4h5a3 3 0 1 1 6 0h5v5a3 3 0 1 0 0 6v5h-5a3 3 0 1 1-6 0H4v-5a3 3 0 1 0 0-6V4Z\"/>" },
  { id: "bookmark", kind: 'workstream', label: "专题归档", labelEn: "Bookmark Archive", group: "focus", light: "#72658E", dark: "#B5A6DD", keywords: ["专题","归档","书签","bookmark","archive","topic"], svg: "<path d=\"M6 3h12v18l-6-4-6 4V3Z\"/>" },
  { id: "crown", kind: 'workstream', label: "核心主线", labelEn: "Crown Core Track", group: "focus", light: "#72658E", dark: "#B5A6DD", keywords: ["核心","主线","皇冠","crown","core","mainline","king"], svg: "<path d=\"m3 6 5 5 4-7 4 7 5-5-2 12H5L3 6Zm2 15h14\"/>" },
]

export const DEFAULT_WORKSPACE_ICON = 'cube'
export const DEFAULT_WORKSTREAM_ICON = 'project'
export const DEFAULT_ICON_COLOR = 'slate'

const ALL_ICONS: readonly IconKitItem[] = [...workspaceIcons, ...workstreamIcons]

export function listIcons(kind: IconKitKind): readonly IconKitItem[] {
  return kind === 'workspace' ? workspaceIcons : workstreamIcons
}

export function listIconGroups(kind: IconKitKind): readonly IconGroupDef[] {
  return kind === 'workspace' ? WORKSPACE_ICON_GROUPS : WORKSTREAM_ICON_GROUPS
}

export function getIcon(kind: IconKitKind, id: string | null | undefined): IconKitItem | undefined {
  return listIcons(kind).find((item) => item.id === id)
}

export function isIconId(kind: IconKitKind, id: unknown): id is string {
  return typeof id === 'string' && listIcons(kind).some((item) => item.id === id)
}

export function normalizeIconId(kind: IconKitKind, id: unknown): string {
  return isIconId(kind, id) ? id : kind === 'workspace' ? DEFAULT_WORKSPACE_ICON : DEFAULT_WORKSTREAM_ICON
}

export function isIconColor(id: unknown): id is string {
  return typeof id === 'string' && ICON_KIT_COLORS.some((color) => color.id === id)
}

export function normalizeIconColor(id: unknown): string {
  return isIconColor(id) ? id : DEFAULT_ICON_COLOR
}

export function getIconColor(id: string | null | undefined): IconColorDef | undefined {
  return ICON_KIT_COLORS.find((color) => color.id === id)
}

export function resolveWorkspaceBadgeBackground(iconId: string, colorId?: string | null): string {
  const color = getIconColor(colorId)
  if (color) return color.hex
  return getIcon('workspace', normalizeIconId('workspace', iconId))?.background ?? '#585C66'
}

export function resolveWorkstreamIconColor(
  iconId: string,
  colorId: string | null | undefined,
  theme: 'light' | 'dark'
): string {
  const color = getIconColor(colorId)
  if (color) return theme === 'dark' ? color.dark : color.hex
  const item = getIcon('workstream', normalizeIconId('workstream', iconId))
  return (theme === 'dark' ? item?.dark : item?.light) ?? (theme === 'dark' ? '#93B2D6' : '#4B6380')
}

export function iconSearchText(item: IconKitItem): string {
  return [item.id, item.label, item.labelEn, ...item.keywords].join(' ').toLowerCase()
}

export function searchIconKit(kind: IconKitKind, query: string, _lang?: string): IconKitItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const items = listIcons(kind)
  if (tokens.length === 0) {
    return listIconGroups(kind).flatMap((group) =>
      group.items.map((id) => items.find((item) => item.id === id)).filter((item): item is IconKitItem => Boolean(item))
    )
  }
  return items
    .map((item, index) => {
      const hay = iconSearchText(item)
      if (!tokens.every((token) => hay.includes(token))) return null
      let score = 0
      if (item.id.toLowerCase() === tokens[0]) score += 100
      if (item.label === query.trim() || item.labelEn.toLowerCase() === tokens[0]) score += 60
      if (item.label.toLowerCase().includes(tokens[0]) || item.labelEn.toLowerCase().includes(tokens[0])) score += 30
      if (item.id.toLowerCase().includes(tokens[0])) score += 15
      return { item, score, index }
    })
    .filter((entry): entry is { item: IconKitItem; score: number; index: number } => Boolean(entry))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item)
}

export function groupedIcons(kind: IconKitKind, query = ''): Array<{ group: IconGroupDef; items: IconKitItem[] }> {
  const matches = searchIconKit(kind, query)
  const byId = new Map(matches.map((item) => [item.id, item]))
  return listIconGroups(kind).map((group) => ({
    group,
    items: group.items.map((id) => byId.get(id)).filter((item): item is IconKitItem => Boolean(item))
  })).filter((section) => section.items.length > 0)
}

export function allIconIds(): string[] {
  return ALL_ICONS.map((item) => item.id)
}
